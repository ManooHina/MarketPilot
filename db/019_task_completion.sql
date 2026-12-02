BEGIN;
-- Return autonomy actor with claims so workers can set RLS context without reading protected rows first.
DROP FUNCTION IF EXISTS pilot.claim_business_task();
CREATE FUNCTION pilot.claim_business_task() RETURNS TABLE(tenant uuid, task uuid, agent text, title text, actor uuid)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item record;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('pilot:business-tasks',0)) THEN RETURN; END IF;
 SELECT t.*,a.enabled,a.actor AS autonomy_actor INTO item FROM pilot.business_tasks t
  JOIN pilot.business_autonomy a ON a.company_id=t.company_id
  JOIN pilot.memberships m ON (m.company_id,m.user_id)=(a.company_id,a.actor)
  JOIN pilot.subscriptions s ON s.company_id=a.company_id AND s.status='active'
  WHERE t.status='ready' AND a.enabled AND m.role IN ('company_owner','company_admin')
   AND NOT EXISTS(
    SELECT 1 FROM unnest(t.depends_on) dep
    WHERE NOT EXISTS(
     SELECT 1 FROM pilot.business_tasks d WHERE d.company_id=t.company_id AND d.id=dep AND d.status='completed'
    )
   )
  ORDER BY t.priority DESC,t.created_at,t.id
  LIMIT 1 FOR UPDATE OF t SKIP LOCKED;
 IF NOT FOUND THEN RETURN; END IF;
 UPDATE pilot.business_tasks SET status='running',started_at=now() WHERE (company_id,id)=(item.company_id,item.id);
 tenant:=item.company_id; task:=item.id; agent:=item.agent; title:=item.title; actor:=item.autonomy_actor;
 RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION pilot.claim_business_task() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.claim_business_task() TO marketpilot_app;

-- Finish orchestration tasks without relying on RLS visibility of intermediate running rows.
CREATE OR REPLACE FUNCTION pilot.complete_business_task(
 target uuid, task uuid, run uuid, output text, tokens integer, result jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 UPDATE pilot.agent_runs SET status='completed',output=complete_business_task.output,
  elapsed_ms=GREATEST(0, EXTRACT(MILLISECONDS FROM now()-created_at)::int),tokens=complete_business_task.tokens,finished_at=now()
  WHERE company_id=target AND id=run;
 UPDATE pilot.business_tasks SET status='completed',finished_at=now(),tokens_used=complete_business_task.tokens,
  result=coalesce(pilot.business_tasks.result,'{}'::jsonb)||coalesce(complete_business_task.result,'{}'::jsonb),error=NULL
  WHERE company_id=target AND id=task AND status='running';
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO pilot.audit(company_id,actor,action,subject)
 SELECT company_id,actor,'autonomy.task_completed',task FROM pilot.business_autonomy WHERE company_id=target;
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION pilot.fail_business_task(target uuid, task uuid, message text) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 UPDATE pilot.business_tasks SET status='failed',finished_at=now(),error=left(message,500)
  WHERE company_id=target AND id=task AND status IN ('running','ready');
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO pilot.audit(company_id,actor,action,subject)
 SELECT company_id,actor,'autonomy.task_failed',task FROM pilot.business_autonomy WHERE company_id=target;
 RETURN true;
END $$;

DROP FUNCTION IF EXISTS pilot.start_business_agent_run(uuid,uuid,text,uuid,text);
CREATE FUNCTION pilot.start_business_agent_run(
 target uuid, task uuid, specialist text, run uuid, prompt text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE owner uuid;
BEGIN
 SELECT a.actor INTO owner FROM pilot.business_autonomy a WHERE a.company_id=target;
 IF owner IS NULL THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM pilot.business_tasks t WHERE t.company_id=target AND t.id=task AND t.status='running') THEN
  RETURN false;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pilot.agent_settings s WHERE s.company_id=target AND s.agent=specialist AND s.enabled) THEN
  PERFORM pilot.fail_business_task(target,task,'Assigned specialist is disabled; enable the agent before autonomous execution.');
  RETURN false;
 END IF;
 INSERT INTO pilot.agent_runs(company_id,id,agent,actor,prompt,provider,status)
 VALUES(target,run,specialist,owner,prompt,'local','running');
 RETURN true;
END $$;

REVOKE ALL ON FUNCTION pilot.complete_business_task(uuid,uuid,uuid,text,integer,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION pilot.fail_business_task(uuid,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pilot.start_business_agent_run(uuid,uuid,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.complete_business_task(uuid,uuid,uuid,text,integer,jsonb),
 pilot.fail_business_task(uuid,uuid,text),pilot.start_business_agent_run(uuid,uuid,text,uuid,text)
 TO marketpilot_app;
COMMIT;
