BEGIN;
-- Event and approval routing into the workflow registry. Local specialist tasks stay in place.

CREATE FUNCTION pilot.route_event_workflows(
 tenant uuid, event uuid, event_kind text, task uuid, evaluation uuid, recommendation text, verdict text, snapshot jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE rec record; new_id uuid; key text; workflow uuid;
BEGIN
 IF verdict NOT IN ('automatic','limited') THEN RETURN; END IF;
 IF recommendation IS NULL OR event IS NULL THEN RETURN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pilot.business_autonomy WHERE company_id=tenant AND enabled) THEN RETURN; END IF;

 SELECT b.workflow_id INTO workflow FROM pilot.workflow_action_bindings b
  JOIN pilot.workflows w ON (w.company_id,w.id)=(b.company_id,b.workflow_id)
  WHERE b.company_id=tenant AND b.action_key=recommendation AND b.enabled AND w.enabled;
 IF FOUND THEN
  new_id:=gen_random_uuid();
  key:='wf:'||tenant::text||':'||recommendation||':'||event::text;
  PERFORM 1 FROM pilot.enqueue_workflow_execution(
   tenant,new_id,recommendation,workflow,NULL,event,task,NULL,evaluation,key,'automation',coalesce(snapshot,'{}'::jsonb)) q LIMIT 1;
 END IF;

 FOR rec IN
  SELECT b.action_key,b.workflow_id FROM pilot.workflow_action_bindings b
  JOIN pilot.workflows w ON (w.company_id,w.id)=(b.company_id,b.workflow_id)
  JOIN pilot.workflow_definitions d ON (d.slug,d.version)=(w.definition_slug,w.definition_version)
  WHERE b.company_id=tenant AND b.enabled AND w.enabled AND b.action_key<>recommendation AND event_kind=ANY(d.event_kinds)
 LOOP
  new_id:=gen_random_uuid();
  key:='wf:'||tenant::text||':'||rec.action_key||':'||event::text;
  PERFORM 1 FROM pilot.enqueue_workflow_execution(
   tenant,new_id,rec.action_key,rec.workflow_id,NULL,event,task,NULL,evaluation,key,'automation',coalesce(snapshot,'{}'::jsonb)) q LIMIT 1;
 END LOOP;
END $$;

CREATE FUNCTION pilot.enqueue_approved_workflows() RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE rec record; progressed boolean:=false; new_id uuid; key text;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('pilot:workflow-approval',0)) THEN RETURN false; END IF;
 FOR rec IN
  SELECT a.company_id,a.run_id,a.action,b.workflow_id
  FROM pilot.approval_requests a
  JOIN pilot.business_autonomy au ON au.company_id=a.company_id AND au.enabled
  JOIN pilot.workflow_action_bindings b ON (b.company_id,b.action_key)=(a.company_id,a.action) AND b.enabled
  JOIN pilot.workflows w ON (w.company_id,w.id)=(b.company_id,b.workflow_id) AND w.enabled
  JOIN pilot.subscriptions s ON s.company_id=a.company_id AND s.status='active'
  WHERE a.status='approved'
   AND NOT EXISTS(SELECT 1 FROM pilot.workflow_executions e
    WHERE e.company_id=a.company_id AND e.idempotency_key='wf:'||a.company_id::text||':'||a.action||':'||a.run_id::text)
  ORDER BY a.decided_at NULLS LAST,a.created_at
  LIMIT 5
 LOOP
  new_id:=gen_random_uuid();
  key:='wf:'||rec.company_id::text||':'||rec.action||':'||rec.run_id::text;
  PERFORM 1 FROM pilot.enqueue_workflow_execution(
   rec.company_id,new_id,rec.action,rec.workflow_id,rec.run_id,NULL,NULL,rec.run_id,NULL,key,'approved','{}'::jsonb) q LIMIT 1;
  IF FOUND THEN progressed:=true; END IF;
 END LOOP;
 RETURN progressed;
END $$;

CREATE FUNCTION pilot.cancel_rejected_workflow_executions() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 UPDATE pilot.workflow_executions SET status='failed',error='Approval rejected before dispatch',updated_at=now()
  WHERE company_id=NEW.company_id AND approval_run_id=NEW.run_id AND status='queued';
 IF FOUND THEN
  SELECT coalesce(pilot.actor_id(),a.actor) INTO actor FROM pilot.business_autonomy a WHERE a.company_id=NEW.company_id;
  IF actor IS NOT NULL THEN
   INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(NEW.company_id,actor,'workflow.cancelled',NEW.run_id);
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cancel_rejected_workflow_executions AFTER UPDATE OF status ON pilot.approval_requests
 FOR EACH ROW WHEN (OLD.status='pending' AND NEW.status IN ('rejected','changes_requested'))
 EXECUTE FUNCTION pilot.cancel_rejected_workflow_executions();

CREATE OR REPLACE FUNCTION pilot.cancel_business_event(target uuid,event uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;
BEGIN
 IF NOT EXISTS(SELECT FROM pilot.memberships WHERE company_id=target AND user_id=pilot.actor_id() AND role IN ('company_owner','company_admin')) THEN
  RETURN false;
 END IF;
 UPDATE pilot.business_events SET status='cancelled',finished_at=now() WHERE company_id=target AND id=event AND status='queued';
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE pilot.workflow_executions SET status='failed',error='Business event cancelled before dispatch',updated_at=now()
  WHERE company_id=target AND event_id=event AND status='queued';
 actor:=pilot.actor_id();
 INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(target,actor,'autonomy.event_cancelled',event);
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION pilot.run_business_cycle(allow_model boolean) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item record; summary jsonb; recommendation text; rationale text; verdict text:='automatic';
 job uuid; followup uuid; cycle uuid; analyze_id uuid; task_id uuid; assigned_agent text; open_tasks integer;
 after_metrics jsonb; metric_row record; policy_id uuid;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('pilot:business-cycle',0)) THEN RETURN false; END IF;

 INSERT INTO pilot.business_events(company_id,kind,event_key,priority)
 SELECT a.company_id,'daily_review','daily:'||(now() AT TIME ZONE 'UTC')::date,2 FROM pilot.business_autonomy a
 JOIN pilot.memberships m ON (m.company_id,m.user_id)=(a.company_id,a.actor)
 JOIN pilot.subscriptions s ON s.company_id=a.company_id AND s.status='active'
 WHERE a.enabled AND m.role IN ('company_owner','company_admin')
 AND NOT EXISTS(SELECT FROM pilot.business_events e WHERE e.company_id=a.company_id AND e.event_key='daily:'||(now() AT TIME ZONE 'UTC')::date)
 ORDER BY a.updated_at LIMIT 100 ON CONFLICT DO NOTHING;

 INSERT INTO pilot.business_events(company_id,kind,subject,event_key,priority)
 SELECT a.company_id,'lead_inactive',l.id,'lead_inactive:'||l.id||':'||(now() AT TIME ZONE 'UTC')::date,3
 FROM pilot.business_autonomy a
 JOIN pilot.leads l ON l.company_id=a.company_id
 WHERE a.enabled AND l.stage NOT IN ('won','lost')
  AND l.created_at < now() - make_interval(days => a.inactive_lead_days)
  AND NOT EXISTS(SELECT FROM pilot.followups f WHERE f.company_id=l.company_id AND f.lead_id=l.id AND f.completed_at IS NULL)
 ON CONFLICT DO NOTHING;

 SELECT e.*,a.actor,a.objective,a.stock_target,a.model_reviews,a.auto_followups,a.max_open_tasks,a.inactive_lead_days
 INTO item FROM pilot.business_events e
 JOIN pilot.business_autonomy a ON a.company_id=e.company_id
 JOIN pilot.memberships m ON (m.company_id,m.user_id)=(a.company_id,a.actor)
 JOIN pilot.subscriptions s ON s.company_id=a.company_id AND s.status='active'
 WHERE e.status='queued' AND e.next_attempt<=now() AND a.enabled AND m.role IN ('company_owner','company_admin')
 AND (SELECT count(*) FROM pilot.business_decisions d WHERE d.company_id=e.company_id AND d.created_at>=date_trunc('day',now(),'UTC'))<a.daily_limit
 ORDER BY e.priority DESC,e.created_at,e.id LIMIT 1 FOR UPDATE OF e,a SKIP LOCKED;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE pilot.business_events SET attempts=attempts+1 WHERE (company_id,id)=(item.company_id,item.id);

 BEGIN
 INSERT INTO pilot.orchestration_cycles(company_id,event_id,stage,status,detail,finished_at)
 VALUES(item.company_id,item.id,'observe','completed',jsonb_build_object('kind',item.kind,'subject',item.subject),now())
 RETURNING id INTO cycle;
 INSERT INTO pilot.orchestration_cycles(company_id,event_id,stage,status,detail,finished_at)
 VALUES(item.company_id,item.id,'analyze','running',jsonb_build_object('cycle',cycle),NULL)
 RETURNING id INTO analyze_id;

 IF item.kind='low_stock' THEN
  SELECT jsonb_build_object('sku',sku,'quantity',quantity,'threshold',low_stock,'recommended_reorder',
   CASE WHEN quantity<=low_stock THEN greatest(0,greatest(low_stock,item.stock_target)-quantity) ELSE 0 END)
  INTO summary FROM pilot.products WHERE (company_id,id)=(item.company_id,item.subject);
  recommendation:='inventory_check'; rationale:='Rechecked persisted stock and evaluated the company target.';
  assigned_agent:='inventory';
 ELSIF item.kind='lead_created' THEN
  SELECT jsonb_build_object('stage',stage,'assigned',assignee IS NOT NULL) INTO summary
   FROM pilot.leads WHERE (company_id,id)=(item.company_id,item.subject);
  recommendation:='lead_triage'; rationale:='Evaluated the current lead stage and assignment for internal follow-up.';
  assigned_agent:='sales';
  IF item.auto_followups AND summary->>'stage'='new' AND (summary->>'assigned')::boolean THEN
   INSERT INTO pilot.followups(company_id,lead_id,title,due_at)
   SELECT item.company_id,item.subject,'Review new lead',now()+interval '1 day'
   WHERE NOT EXISTS(SELECT FROM pilot.followups WHERE company_id=item.company_id AND lead_id=item.subject AND completed_at IS NULL)
   RETURNING id INTO followup;
   IF followup IS NOT NULL THEN
    summary:=summary||jsonb_build_object('followup_id',followup);
    rationale:='Created an internal task for the assigned lead under the company follow-up policy.';
    verdict:='limited';
    recommendation:='internal_followup';
   END IF;
  END IF;
 ELSIF item.kind='lead_inactive' THEN
  SELECT jsonb_build_object('stage',stage,'age_days',
   EXTRACT(DAY FROM now()-created_at)::int,'assigned',assignee IS NOT NULL)
  INTO summary FROM pilot.leads WHERE (company_id,id)=(item.company_id,item.subject);
  recommendation:='lead_triage'; rationale:='Flagged an inactive open lead for internal review.';
  assigned_agent:='retention';
 ELSIF item.kind='incoming_message' THEN
  SELECT jsonb_build_object('conversation_status',c.status,'priority',c.priority,'assigned',c.assignee IS NOT NULL) INTO summary
   FROM pilot.messages m JOIN pilot.conversations c ON (c.company_id,c.id)=(m.company_id,m.conversation_id)
   WHERE (m.company_id,m.id)=(item.company_id,item.subject);
  recommendation:='inbox_triage'; rationale:='Checked conversation priority and assignment without sending a reply.';
  assigned_agent:='support';
 ELSIF item.kind='customer_created' THEN
  SELECT jsonb_build_object('profile_present',true,'segment',segment) INTO summary FROM pilot.customers
   WHERE (company_id,id)=(item.company_id,item.subject);
  recommendation:='customer_review'; rationale:='Reviewed the stored customer profile and segment.';
  assigned_agent:='crm';
 ELSIF item.kind='purchase_recorded' THEN
  SELECT jsonb_build_object('quantity',quantity,'cost_minor',cost_minor,'product_id',product_id,'supplier_id',supplier_id)
  INTO summary FROM pilot.purchases WHERE (company_id,id)=(item.company_id,item.subject);
  recommendation:='inventory_check'; rationale:='Recorded purchase observed; no fund commitment was created.';
  assigned_agent:='orders';
 ELSIF item.kind='campaign_metric' THEN
  SELECT jsonb_build_object('impressions',impressions,'clicks',clicks,'spend_minor',spend_minor,'conversions',conversions,'source',source)
  INTO summary FROM pilot.ad_metrics WHERE (company_id,id)=(item.company_id,item.subject);
  recommendation:='campaign_analyze'; rationale:='Analyzed persisted campaign metrics without changing budgets.';
  assigned_agent:='advertising';
 ELSIF item.kind IN ('payment_status','order_status','supplier_overdue','social_engagement','manual_signal') THEN
  summary:=jsonb_build_object('kind',item.kind,'subject',item.subject,'source_available',item.subject IS NOT NULL);
  recommendation:='analytics_report'; rationale:='Observed an ingested business signal and prepared an internal report.';
  assigned_agent:='analytics';
 ELSE
  SELECT jsonb_build_object(
   'customers',(SELECT count(*) FROM pilot.customers WHERE company_id=item.company_id),
   'open_leads',(SELECT count(*) FROM pilot.leads WHERE company_id=item.company_id AND stage NOT IN ('won','lost')),
   'won_leads',(SELECT count(*) FROM pilot.leads WHERE company_id=item.company_id AND stage='won'),
   'inventory_alerts',(SELECT count(*) FROM pilot.products WHERE company_id=item.company_id AND quantity<=low_stock),
   'open_conversations',(SELECT count(*) FROM pilot.conversations WHERE company_id=item.company_id AND status<>'resolved'),
   'pending_approvals',(SELECT count(*) FROM pilot.approval_requests WHERE company_id=item.company_id AND status='pending')) INTO summary;
  recommendation:='daily_review'; rationale:='Verified business counts from current PostgreSQL records.';
  assigned_agent:='bi';
  IF item.model_reviews AND allow_model AND EXISTS(SELECT FROM pilot.agent_settings
   WHERE company_id=item.company_id AND agent='supervisor' AND enabled)
   AND EXISTS(SELECT FROM pilot.agent_settings WHERE company_id=item.company_id AND agent<>'supervisor' AND enabled) THEN
   BEGIN
    INSERT INTO pilot.supervisor_runs(company_id,id,actor,task,action) VALUES(item.company_id,gen_random_uuid(),item.actor,
     'Internal daily business review. Recommend draft-only next steps. Objective: '||item.objective||'. Verified counts: '||summary::text,'draft')
     RETURNING id INTO job;
    verdict:='limited';
    summary:=summary||jsonb_build_object('model_review_queued',true);
   EXCEPTION WHEN SQLSTATE 'P0001' THEN rationale:=rationale||' Model delegation was skipped due to subscription policy.';
   END;
  END IF;
 END IF;

 IF recommendation <> 'internal_followup' AND job IS NULL THEN
  verdict:=pilot.classify_business_action(recommendation);
 ELSIF recommendation='internal_followup' THEN
  verdict:='limited';
 ELSIF job IS NOT NULL THEN
  verdict:='limited';
 END IF;

 UPDATE pilot.orchestration_cycles SET status='completed',finished_at=now(),
  detail=jsonb_build_object('recommendation',recommendation,'summary',coalesce(summary,'{}'::jsonb))
  WHERE (company_id,id)=(item.company_id,analyze_id);
 INSERT INTO pilot.orchestration_cycles(company_id,event_id,stage,status,detail,finished_at)
 VALUES(item.company_id,item.id,'plan','completed',jsonb_build_object('agent',assigned_agent,'action',recommendation),now());
 INSERT INTO pilot.orchestration_cycles(company_id,event_id,stage,status,detail,finished_at)
 VALUES(item.company_id,item.id,'authorize','completed',jsonb_build_object('policy',verdict),now());

 INSERT INTO pilot.policy_evaluations(company_id,actor,agent,action_class,proposed_action,verdict,reason,event_id)
 VALUES(item.company_id,item.actor,assigned_agent,recommendation,recommendation,verdict,rationale,item.id)
 RETURNING id INTO policy_id;

 IF verdict='forbidden' THEN
  INSERT INTO pilot.orchestration_cycles(company_id,event_id,stage,status,detail,finished_at)
  VALUES(item.company_id,item.id,'execute','skipped',jsonb_build_object('reason','forbidden'),now());
 ELSE
  INSERT INTO pilot.orchestration_cycles(company_id,event_id,stage,status,detail,finished_at)
  VALUES(item.company_id,item.id,'execute','completed',jsonb_build_object('writes',followup IS NOT NULL OR job IS NOT NULL),now());
  SELECT count(*) INTO open_tasks FROM pilot.business_tasks
   WHERE company_id=item.company_id AND status IN ('pending','ready','running','awaiting_approval','paused');
  IF assigned_agent IS NOT NULL AND open_tasks < item.max_open_tasks AND verdict IN ('automatic','limited') THEN
   INSERT INTO pilot.business_tasks(company_id,cycle_id,event_id,agent,title,status,priority,idempotency_key,result)
   VALUES(item.company_id,cycle,item.id,assigned_agent,
    left('Follow-up: '||recommendation||' for '||item.kind,300),
    'ready',item.priority,'task:'||item.id::text,
    jsonb_build_object('recommendation',recommendation,'summary',coalesce(summary,'{}'::jsonb)))
   ON CONFLICT DO NOTHING
   RETURNING id INTO task_id;
  END IF;
 END IF;

 PERFORM pilot.route_event_workflows(item.company_id,item.id,item.kind,task_id,policy_id,recommendation,verdict,coalesce(summary,'{}'::jsonb));

 INSERT INTO pilot.orchestration_cycles(company_id,event_id,stage,status,detail,finished_at)
 VALUES(item.company_id,item.id,'verify','completed',jsonb_build_object('task_id',task_id,'supervisor_id',job),now());

 IF item.kind='daily_review' AND summary IS NOT NULL THEN
  FOR metric_row IN SELECT id,metric_key,target_value,current_value FROM pilot.business_objectives
   WHERE company_id=item.company_id AND status='active' AND metric_key <> 'custom'
  LOOP
   after_metrics:=jsonb_build_object('value',coalesce((summary->>metric_row.metric_key)::numeric,0));
   UPDATE pilot.business_objectives SET current_value=coalesce((summary->>metric_row.metric_key)::numeric,0),updated_at=now()
    WHERE (company_id,id)=(item.company_id,metric_row.id);
   INSERT INTO pilot.learning_records(company_id,objective_id,event_id,before_metrics,after_metrics,adjustment,effective,notes)
   VALUES(item.company_id,metric_row.id,item.id,
    jsonb_build_object('value',metric_row.current_value,'target',metric_row.target_value),
    after_metrics||jsonb_build_object('target',metric_row.target_value),
    'Synced objective current value from verified daily review counts.',
    CASE WHEN metric_row.target_value=0 THEN NULL
     ELSE abs(coalesce((summary->>metric_row.metric_key)::numeric,0)-metric_row.target_value)
      <= abs(metric_row.current_value-metric_row.target_value) END,
    'AI cannot change autonomy permissions or financial limits.');
  END LOOP;
  INSERT INTO pilot.orchestration_cycles(company_id,event_id,stage,status,detail,finished_at)
  VALUES(item.company_id,item.id,'learn','completed',jsonb_build_object('objectives_updated',true),now());
 ELSE
  INSERT INTO pilot.orchestration_cycles(company_id,event_id,stage,status,detail,finished_at)
  VALUES(item.company_id,item.id,'learn','skipped',jsonb_build_object('reason','no_metric_sync'),now());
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

REVOKE ALL ON FUNCTION pilot.route_event_workflows(uuid,uuid,text,uuid,uuid,text,text,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION pilot.enqueue_approved_workflows() FROM PUBLIC;
REVOKE ALL ON FUNCTION pilot.cancel_rejected_workflow_executions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.route_event_workflows(uuid,uuid,text,uuid,uuid,text,text,jsonb),
 pilot.enqueue_approved_workflows() TO marketpilot_app;
COMMIT;
