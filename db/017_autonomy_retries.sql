BEGIN;
ALTER TABLE pilot.business_events
 ADD COLUMN attempts integer NOT NULL DEFAULT 0,
 ADD COLUMN next_attempt timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN error text;
ALTER TABLE pilot.business_events DROP CONSTRAINT business_events_status_check;
ALTER TABLE pilot.business_events ADD CHECK(status IN ('queued','completed','cancelled','failed'));
CREATE INDEX business_events_retry ON pilot.business_events(next_attempt,priority DESC,created_at) WHERE status='queued';
CREATE OR REPLACE FUNCTION pilot.run_business_cycle(allow_model boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item record; summary jsonb; recommendation text; rationale text; verdict text:='automatic'; job uuid; followup uuid;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('pilot:business-cycle',0)) THEN RETURN false; END IF;
 INSERT INTO pilot.business_events(company_id,kind,event_key,priority)
 SELECT a.company_id,'daily_review','daily:'||(now() AT TIME ZONE 'UTC')::date,2 FROM pilot.business_autonomy a
 JOIN pilot.memberships m ON (m.company_id,m.user_id)=(a.company_id,a.actor)
 JOIN pilot.subscriptions s ON s.company_id=a.company_id AND s.status='active'
 WHERE a.enabled AND m.role IN ('company_owner','company_admin')
 AND NOT EXISTS(SELECT FROM pilot.business_events e WHERE e.company_id=a.company_id AND e.event_key='daily:'||(now() AT TIME ZONE 'UTC')::date)
 ORDER BY a.updated_at LIMIT 100 ON CONFLICT DO NOTHING;
 SELECT e.*,a.actor,a.objective,a.stock_target,a.model_reviews,a.auto_followups INTO item FROM pilot.business_events e
 JOIN pilot.business_autonomy a ON a.company_id=e.company_id
 JOIN pilot.memberships m ON (m.company_id,m.user_id)=(a.company_id,a.actor)
 JOIN pilot.subscriptions s ON s.company_id=a.company_id AND s.status='active'
 WHERE e.status='queued' AND e.next_attempt<=now() AND a.enabled AND m.role IN ('company_owner','company_admin')
 AND (SELECT count(*) FROM pilot.business_decisions d WHERE d.company_id=e.company_id AND d.created_at>=date_trunc('day',now(),'UTC'))<a.daily_limit
 ORDER BY e.priority DESC,e.created_at,e.id LIMIT 1 FOR UPDATE OF e,a SKIP LOCKED;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE pilot.business_events SET attempts=attempts+1 WHERE (company_id,id)=(item.company_id,item.id);
 BEGIN
 IF item.kind='low_stock' THEN
  SELECT jsonb_build_object('sku',sku,'quantity',quantity,'threshold',low_stock,'recommended_reorder',
   CASE WHEN quantity<=low_stock THEN greatest(0,greatest(low_stock,item.stock_target)-quantity) ELSE 0 END)
  INTO summary FROM pilot.products WHERE (company_id,id)=(item.company_id,item.subject);
  recommendation:='inventory_check'; rationale:='Rechecked persisted stock and evaluated the company target.';
 ELSIF item.kind='lead_created' THEN
  SELECT jsonb_build_object('stage',stage,'assigned',assignee IS NOT NULL) INTO summary
   FROM pilot.leads WHERE (company_id,id)=(item.company_id,item.subject);
  recommendation:='lead_triage'; rationale:='Evaluated the current lead stage and assignment for internal follow-up.';
  IF item.auto_followups AND summary->>'stage'='new' AND (summary->>'assigned')::boolean THEN
   INSERT INTO pilot.followups(company_id,lead_id,title,due_at)
   SELECT item.company_id,item.subject,'Review new lead',now()+interval '1 day'
   WHERE NOT EXISTS(SELECT FROM pilot.followups WHERE company_id=item.company_id AND lead_id=item.subject AND completed_at IS NULL)
   RETURNING id INTO followup;
   IF followup IS NOT NULL THEN
    summary:=summary||jsonb_build_object('followup_id',followup);
    rationale:='Created an internal task for the assigned lead under the company follow-up policy.';
    verdict:='limited';
   END IF;
  END IF;
 ELSIF item.kind='incoming_message' THEN
  SELECT jsonb_build_object('conversation_status',c.status,'priority',c.priority,'assigned',c.assignee IS NOT NULL) INTO summary
   FROM pilot.messages m JOIN pilot.conversations c ON (c.company_id,c.id)=(m.company_id,m.conversation_id)
   WHERE (m.company_id,m.id)=(item.company_id,item.subject);
  recommendation:='inbox_triage'; rationale:='Checked conversation priority and assignment without sending a reply.';
 ELSIF item.kind='customer_created' THEN
  SELECT jsonb_build_object('profile_present',true,'segment',segment) INTO summary FROM pilot.customers
   WHERE (company_id,id)=(item.company_id,item.subject);
  recommendation:='customer_review'; rationale:='Reviewed the stored customer profile and segment.';
 ELSE
  SELECT jsonb_build_object(
   'customers',(SELECT count(*) FROM pilot.customers WHERE company_id=item.company_id),
   'open_leads',(SELECT count(*) FROM pilot.leads WHERE company_id=item.company_id AND stage NOT IN ('won','lost')),
   'won_leads',(SELECT count(*) FROM pilot.leads WHERE company_id=item.company_id AND stage='won'),
   'inventory_alerts',(SELECT count(*) FROM pilot.products WHERE company_id=item.company_id AND quantity<=low_stock),
   'open_conversations',(SELECT count(*) FROM pilot.conversations WHERE company_id=item.company_id AND status<>'resolved'),
   'pending_approvals',(SELECT count(*) FROM pilot.approval_requests WHERE company_id=item.company_id AND status='pending')) INTO summary;
  recommendation:='daily_review'; rationale:='Verified business counts from current PostgreSQL records.';
  IF item.model_reviews AND allow_model AND EXISTS(SELECT FROM pilot.agent_settings
   WHERE company_id=item.company_id AND agent='supervisor' AND enabled)
   AND EXISTS(SELECT FROM pilot.agent_settings WHERE company_id=item.company_id AND agent<>'supervisor' AND enabled) THEN
   BEGIN
    INSERT INTO pilot.supervisor_runs(company_id,id,actor,task,action) VALUES(item.company_id,gen_random_uuid(),item.actor,
     'Internal daily business review. Recommend draft-only next steps. Objective: '||item.objective||'. Verified counts: '||summary::text,'draft')
     RETURNING id INTO job;
    verdict:='limited';
   EXCEPTION WHEN SQLSTATE 'P0001' THEN rationale:=rationale||' Model delegation was skipped due to subscription policy.';
   END;
  END IF;
 END IF;
 INSERT INTO pilot.business_decisions(company_id,event_id,actor,objective,action,policy,reason,result,supervisor_id)
 VALUES(item.company_id,item.id,item.actor,item.objective,recommendation,verdict,rationale,coalesce(summary,'{"source_available":false}'),job);
 INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(item.company_id,item.actor,'autonomy.'||recommendation,item.id);
 UPDATE pilot.business_events SET status='completed',finished_at=now(),error=NULL WHERE (company_id,id)=(item.company_id,item.id);
 EXCEPTION WHEN OTHERS THEN
  UPDATE pilot.business_events SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,
   next_attempt=now()+make_interval(secs=>30*attempts),error='Business cycle failed ('||SQLSTATE||')',
   finished_at=CASE WHEN attempts>=3 THEN now() END WHERE (company_id,id)=(item.company_id,item.id);
  IF item.attempts>=2 THEN
   INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(item.company_id,item.actor,'autonomy.event_failed',item.id);
  END IF;
 END;
 RETURN true;
END $$;
COMMIT;
