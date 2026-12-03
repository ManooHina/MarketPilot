BEGIN;
-- Central workflow catalog, company bindings, execution ledger extensions, and callback nonces.
-- Existing workflow rows and the manual draft queue remain valid.

CREATE TABLE pilot.workflow_definitions (
 slug text NOT NULL CHECK(slug ~ '^[a-z0-9_]{1,80}$'),
 version integer NOT NULL CHECK(version BETWEEN 1 AND 1000),
 category text NOT NULL CHECK(category IN (
  'customer_management','crm_lead_followups','inventory_alerts','customer_support',
  'marketing_social','business_reporting','operational_notifications'
 )),
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('draft','active','deprecated')),
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
 description text NOT NULL CHECK(length(description) BETWEEN 1 AND 1000),
 default_path text NOT NULL CHECK(default_path ~ '^[A-Za-z0-9_-]{1,120}$'),
 event_kinds text[] NOT NULL,
 action_key text NOT NULL CHECK(action_key ~ '^[a-z0-9_]{1,80}$'),
 min_verdict text NOT NULL CHECK(min_verdict IN ('automatic','limited','approval_required')),
 template_path text NOT NULL CHECK(length(template_path) BETWEEN 1 AND 200),
 template_sha256 text NOT NULL CHECK(template_sha256 ~ '^[a-f0-9]{64}$'),
 payload_schema_version integer NOT NULL DEFAULT 1 CHECK(payload_schema_version BETWEEN 1 AND 20),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(slug, version)
);
ALTER TABLE pilot.workflow_definitions ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflow_definitions_read ON pilot.workflow_definitions FOR SELECT TO marketpilot_app USING(true);
GRANT SELECT ON pilot.workflow_definitions TO marketpilot_app;

INSERT INTO pilot.workflow_definitions(
 slug,version,category,title,description,default_path,event_kinds,action_key,min_verdict,template_path,template_sha256
) VALUES
 ('customer_onboarding_notify',1,'customer_management','Customer onboarding notify',
  'Notify operators when a customer profile is created. Inactive until imported and enabled.',
  'customer-onboarding-notify',ARRAY['customer_created'],'customer_onboarding_notify','automatic',
  'n8n/templates/customer_onboarding_notify.v1.json','f3df1fac7942d4bc98e2d8b698bf6c900b1bd023516a6a98c4ed316ccf2c50b9'),
 ('crm_lead_followup',1,'crm_lead_followups','CRM lead follow-up',
  'Prepare an internal lead follow-up from a new or inactive lead. Does not message the lead.',
  'crm-lead-followup',ARRAY['lead_created','lead_inactive'],'lead_triage','automatic',
  'n8n/templates/crm_lead_followup.v1.json','94f68be1d4f0598f7b0af6a7638171f5399ed4cab1eb38d34d96c41bd173252c'),
 ('inventory_low_stock_alert',1,'inventory_alerts','Inventory low-stock alert',
  'Alert operators about a low-stock or purchase observation. Does not place a purchase order.',
  'inventory-low-stock-alert',ARRAY['low_stock','purchase_recorded'],'low_stock_notify','automatic',
  'n8n/templates/inventory_low_stock_alert.v1.json','0874f0cc30765b40d9e71b63fff389276f31f5bbc049a60c70844203233bb18a'),
 ('support_inbox_triage_assist',1,'customer_support','Support inbox triage assist',
  'Assist inbox triage from an incoming message. Does not send a customer reply.',
  'support-inbox-triage-assist',ARRAY['incoming_message'],'inbox_triage','automatic',
  'n8n/templates/support_inbox_triage_assist.v1.json','d49d91c2bdccee4191353fd76ccea5fe4a5af4ebcacf52d74569b727087ae0fd'),
 ('marketing_campaign_report',1,'marketing_social','Marketing campaign report',
  'Report on persisted campaign or social signals. Does not publish or spend.',
  'marketing-campaign-report',ARRAY['campaign_metric','social_engagement'],'campaign_analyze','automatic',
  'n8n/templates/marketing_campaign_report.v1.json','8ae01b48aff29ddc71252f2441456388c07e913d48fc778e634928afe1492f3a'),
 ('business_daily_report',1,'business_reporting','Business daily report',
  'Export the verified daily review for operator notification.',
  'business-daily-report',ARRAY['daily_review'],'daily_review','automatic',
  'n8n/templates/business_daily_report.v1.json','eadfba509ea127a4c318f1c223140bdbbc584df1adb6d273cb3375d9a8d3521d'),
 ('ops_signal_alert',1,'operational_notifications','Operational signal alert',
  'Notify operators about payment, order, supplier, or manual signals.',
  'ops-signal-alert',ARRAY['payment_status','order_status','supplier_overdue','manual_signal'],'ops_alert_notify','automatic',
  'n8n/templates/ops_signal_alert.v1.json','c181725d7357b8ac89ebaa6cd0fce720413f422f8d831ea82d7b056b4aa7ca5d');

ALTER TABLE pilot.workflows
 ADD COLUMN definition_slug text,
 ADD COLUMN definition_version integer,
 ADD COLUMN n8n_workflow_ref text,
 ADD COLUMN config jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE pilot.workflows
 ADD CONSTRAINT workflows_definition_pair CHECK((definition_slug IS NULL)=(definition_version IS NULL)),
 ADD CONSTRAINT workflows_n8n_ref CHECK(n8n_workflow_ref IS NULL OR n8n_workflow_ref ~ '^[A-Za-z0-9_.:-]{1,120}$'),
 ADD CONSTRAINT workflows_definition_fk FOREIGN KEY(definition_slug,definition_version)
  REFERENCES pilot.workflow_definitions(slug,version);
GRANT UPDATE(definition_slug,definition_version,n8n_workflow_ref,config) ON pilot.workflows TO marketpilot_app;

CREATE TABLE pilot.workflow_action_bindings (
 company_id uuid NOT NULL,
 action_key text NOT NULL CHECK(action_key ~ '^[a-z0-9_]{1,80}$'),
 workflow_id uuid NOT NULL,
 enabled boolean NOT NULL DEFAULT false,
 max_attempts smallint NOT NULL DEFAULT 3 CHECK(max_attempts BETWEEN 1 AND 5),
 timeout_seconds integer NOT NULL DEFAULT 300 CHECK(timeout_seconds BETWEEN 30 AND 3600),
 payload_schema_version integer NOT NULL DEFAULT 1 CHECK(payload_schema_version BETWEEN 1 AND 20),
 PRIMARY KEY(company_id,action_key),
 FOREIGN KEY(company_id,workflow_id) REFERENCES pilot.workflows(company_id,id)
);
ALTER TABLE pilot.workflow_action_bindings ENABLE ROW LEVEL SECURITY;
CREATE POLICY binding_read ON pilot.workflow_action_bindings FOR SELECT TO marketpilot_app USING(pilot.can_edit(company_id));
CREATE POLICY binding_insert ON pilot.workflow_action_bindings FOR INSERT TO marketpilot_app WITH CHECK(pilot.can_approve(company_id));
CREATE POLICY binding_update ON pilot.workflow_action_bindings FOR UPDATE TO marketpilot_app USING(pilot.can_approve(company_id))
 WITH CHECK(pilot.can_approve(company_id));
GRANT SELECT,INSERT ON pilot.workflow_action_bindings TO marketpilot_app;
GRANT UPDATE(workflow_id,enabled,max_attempts,timeout_seconds,payload_schema_version) ON pilot.workflow_action_bindings TO marketpilot_app;

ALTER TABLE pilot.workflow_executions DROP CONSTRAINT workflow_executions_status_check;
ALTER TABLE pilot.workflow_executions ADD CONSTRAINT workflow_executions_status_check
 CHECK(status IN ('queued','dispatching','accepted','completed','failed','uncertain','dead_letter'));
ALTER TABLE pilot.workflow_executions
 ADD COLUMN event_id uuid,
 ADD COLUMN task_id uuid,
 ADD COLUMN policy_evaluation_id uuid,
 ADD COLUMN approval_run_id uuid,
 ADD COLUMN action_key text,
 ADD COLUMN definition_slug text,
 ADD COLUMN definition_version integer,
 ADD COLUMN idempotency_key text,
 ADD COLUMN attempt smallint NOT NULL DEFAULT 0 CHECK(attempt BETWEEN 0 AND 10),
 ADD COLUMN max_attempts smallint NOT NULL DEFAULT 3 CHECK(max_attempts BETWEEN 1 AND 5),
 ADD COLUMN timeout_seconds integer NOT NULL DEFAULT 300 CHECK(timeout_seconds BETWEEN 30 AND 3600),
 ADD COLUMN next_attempt_at timestamptz,
 ADD COLUMN dispatch_timeout_at timestamptz,
 ADD COLUMN authorization_verdict text,
 ADD COLUMN result_json jsonb,
 ADD COLUMN external_ref text,
 ADD COLUMN context_json jsonb NOT NULL DEFAULT '{}'::jsonb;
UPDATE pilot.workflow_executions SET idempotency_key=id::text WHERE idempotency_key IS NULL;
ALTER TABLE pilot.workflow_executions ALTER COLUMN idempotency_key SET NOT NULL;
ALTER TABLE pilot.workflow_executions
 ADD CONSTRAINT workflow_executions_idempotency UNIQUE(company_id,idempotency_key),
 ADD CONSTRAINT workflow_executions_action_key CHECK(action_key IS NULL OR action_key ~ '^[a-z0-9_]{1,80}$'),
 ADD CONSTRAINT workflow_executions_verdict CHECK(authorization_verdict IS NULL OR authorization_verdict IN ('automatic','limited','approval_required','approved')),
 ADD CONSTRAINT workflow_executions_external_ref CHECK(external_ref IS NULL OR length(external_ref) BETWEEN 1 AND 120),
 ADD CONSTRAINT workflow_executions_source CHECK(run_id IS NOT NULL OR event_id IS NOT NULL OR approval_run_id IS NOT NULL),
 ADD CONSTRAINT workflow_executions_event_fk FOREIGN KEY(company_id,event_id) REFERENCES pilot.business_events(company_id,id),
 ADD CONSTRAINT workflow_executions_task_fk FOREIGN KEY(company_id,task_id) REFERENCES pilot.business_tasks(company_id,id),
 ADD CONSTRAINT workflow_executions_policy_fk FOREIGN KEY(company_id,policy_evaluation_id) REFERENCES pilot.policy_evaluations(company_id,id),
 ADD CONSTRAINT workflow_executions_approval_fk FOREIGN KEY(company_id,approval_run_id) REFERENCES pilot.approval_requests(company_id,run_id);
CREATE INDEX workflow_executions_queue ON pilot.workflow_executions(status,next_attempt_at,created_at)
 WHERE status IN ('queued','dispatching','accepted','uncertain');

DROP POLICY IF EXISTS execution_queue ON pilot.workflow_executions;
REVOKE INSERT ON pilot.workflow_executions FROM marketpilot_app;

CREATE TABLE pilot.workflow_callback_nonces (
 company_id uuid NOT NULL,
 execution_id uuid NOT NULL,
 nonce text NOT NULL CHECK(nonce ~ '^[A-Za-z0-9_-]{16,128}$'),
 received_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,execution_id,nonce),
 FOREIGN KEY(company_id,execution_id) REFERENCES pilot.workflow_executions(company_id,id)
);
CREATE INDEX workflow_callback_nonces_received ON pilot.workflow_callback_nonces(received_at);
ALTER TABLE pilot.workflow_callback_nonces ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION pilot.classify_business_action(proposed text) RETURNS text
 LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE
  WHEN proposed IN ('inventory_check','customer_review','inbox_triage','lead_triage','daily_review',
   'analytics_report','seo_analysis','content_draft','research_summary','campaign_analyze',
   'customer_onboarding_notify','low_stock_notify','ops_alert_notify') THEN 'automatic'
  WHEN proposed IN ('internal_followup','model_daily_review','schedule_draft','template_reply_prep') THEN 'limited'
  WHEN proposed IN ('publish','launch_ads','ad_budget','product_price','refund','sensitive_message',
   'destructive','financial','purchase_commit','price_change','data_deletion') THEN 'approval_required'
  WHEN proposed IN ('bypass_policy','unauthorized_access','unapproved_spend') THEN 'forbidden'
  ELSE 'approval_required'
 END
 $$;

CREATE FUNCTION pilot.enqueue_workflow_execution(
 p_tenant uuid, p_execution uuid, p_action text, p_workflow uuid, p_run uuid, p_event uuid, p_task uuid,
 p_approval uuid, p_evaluation uuid, p_key text, p_mode text, p_snapshot jsonb
) RETURNS TABLE(out_id uuid, out_workflow uuid, out_run uuid, out_status text)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 existing record;
 verdict text;
 def_slug text;
 def_version integer;
 attempts smallint := 3;
 timeout_s integer := 300;
 actor uuid;
 snapshot jsonb;
BEGIN
 IF p_mode NOT IN ('manual_draft','automation','approved') OR p_execution IS NULL OR p_workflow IS NULL
  OR p_key IS NULL OR length(p_key)<8 OR length(p_key)>200 THEN RETURN; END IF;
 IF p_mode='manual_draft' AND p_run IS NULL THEN RETURN; END IF;
 IF p_mode='automation' AND p_event IS NULL THEN RETURN; END IF;
 IF p_mode='approved' AND p_approval IS NULL THEN RETURN; END IF;

 SELECT e.id,e.workflow_id,e.run_id,e.status,e.event_id,e.approval_run_id,e.idempotency_key
  INTO existing FROM pilot.workflow_executions e
  WHERE e.company_id=p_tenant AND e.idempotency_key=p_key;
 IF FOUND THEN
  IF existing.workflow_id IS DISTINCT FROM p_workflow
   OR existing.event_id IS DISTINCT FROM p_event
   OR existing.approval_run_id IS DISTINCT FROM p_approval
   OR existing.run_id IS DISTINCT FROM p_run
   OR (p_mode='manual_draft' AND existing.id<>p_execution) THEN
   RAISE EXCEPTION 'Execution identifier already used' USING ERRCODE='P0001';
  END IF;
  out_id:=existing.id; out_workflow:=existing.workflow_id; out_run:=existing.run_id; out_status:=existing.status;
  RETURN NEXT; RETURN;
 END IF;
 IF EXISTS(SELECT 1 FROM pilot.workflow_executions e WHERE e.company_id=p_tenant AND e.id=p_execution) THEN
  RAISE EXCEPTION 'Execution identifier already used' USING ERRCODE='P0001';
 END IF;

 IF p_mode='manual_draft' THEN
  IF NOT pilot.can_approve(p_tenant) THEN RETURN; END IF;
  IF NOT EXISTS(SELECT 1 FROM pilot.workflows w WHERE w.company_id=p_tenant AND w.id=p_workflow AND w.enabled) THEN RETURN; END IF;
  IF NOT EXISTS(SELECT 1 FROM pilot.supervisor_runs r JOIN pilot.supervisor_jobs j ON (j.company_id,j.run_id)=(r.company_id,r.id)
   WHERE r.company_id=p_tenant AND r.id=p_run AND r.action='draft' AND r.suggested_action IS NULL AND j.status='completed') THEN
   RETURN;
  END IF;
  verdict:='limited';
  actor:=pilot.actor_id();
  SELECT w.definition_slug,w.definition_version INTO def_slug,def_version FROM pilot.workflows w WHERE w.company_id=p_tenant AND w.id=p_workflow;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM pilot.business_autonomy a JOIN pilot.memberships m ON (m.company_id,m.user_id)=(a.company_id,a.actor)
   JOIN pilot.subscriptions s ON s.company_id=a.company_id AND s.status='active'
   WHERE a.company_id=p_tenant AND a.enabled AND m.role IN ('company_owner','company_admin')) THEN RETURN; END IF;
  SELECT b.max_attempts,b.timeout_seconds,w.definition_slug,w.definition_version,a.actor
   INTO attempts,timeout_s,def_slug,def_version,actor
   FROM pilot.workflow_action_bindings b
   JOIN pilot.workflows w ON (w.company_id,w.id)=(b.company_id,b.workflow_id)
   JOIN pilot.business_autonomy a ON a.company_id=b.company_id
   WHERE b.company_id=p_tenant AND b.action_key=p_action AND b.workflow_id=p_workflow AND b.enabled AND w.enabled AND a.enabled;
  IF NOT FOUND THEN RETURN; END IF;
  verdict:=pilot.classify_business_action(p_action);
  IF p_mode='automation' AND verdict NOT IN ('automatic','limited') THEN RETURN; END IF;
  IF p_mode='approved' THEN
   IF verdict<>'approval_required' THEN RETURN; END IF;
   IF NOT EXISTS(SELECT 1 FROM pilot.approval_requests r
    WHERE r.company_id=p_tenant AND r.run_id=p_approval AND r.status='approved' AND r.action=p_action) THEN RETURN; END IF;
  END IF;
 END IF;

 snapshot:=coalesce(p_snapshot,'{}'::jsonb);
 IF p_mode='approved' THEN
  snapshot:=snapshot||jsonb_build_object('proposal',(
   SELECT left(r.proposal,2000) FROM pilot.approval_requests r WHERE r.company_id=p_tenant AND r.run_id=p_approval));
  verdict:='approved';
 END IF;

 INSERT INTO pilot.workflow_executions(
  company_id,id,workflow_id,run_id,event_id,task_id,policy_evaluation_id,approval_run_id,action_key,
  definition_slug,definition_version,idempotency_key,attempt,max_attempts,timeout_seconds,
  authorization_verdict,context_json)
 VALUES(p_tenant,p_execution,p_workflow,p_run,p_event,p_task,p_evaluation,p_approval,p_action,
  def_slug,def_version,p_key,0,attempts,timeout_s,verdict,snapshot)
 RETURNING id,workflow_id,run_id,status INTO out_id,out_workflow,out_run,out_status;
 IF actor IS NOT NULL THEN
  INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(p_tenant,actor,'workflow.enqueued',p_execution);
 END IF;
 RETURN NEXT;
EXCEPTION WHEN unique_violation THEN
 RAISE EXCEPTION 'Execution identifier already used' USING ERRCODE='P0001';
END $$;

DROP FUNCTION IF EXISTS pilot.claim_workflow();
CREATE FUNCTION pilot.claim_workflow() RETURNS TABLE(
 company uuid, execution uuid, path text, supervisor uuid, action_key text, definition_slug text,
 definition_version integer, verdict text, policy_evaluation uuid, approval_run uuid, event_id uuid,
 task_id uuid, snapshot jsonb)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE job record; active bigint;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('pilot:workflow-dispatch',0)) THEN RETURN; END IF;
 UPDATE pilot.workflow_executions SET status='uncertain',error='Dispatch acknowledgement was not recorded',updated_at=now()
  WHERE status='dispatching' AND updated_at<now()-interval '45 seconds';
 UPDATE pilot.workflow_executions e SET status='failed',error='Workflow disabled before dispatch',updated_at=now()
  FROM pilot.workflows w WHERE (e.company_id,e.workflow_id)=(w.company_id,w.id) AND e.status='queued' AND NOT w.enabled;
 UPDATE pilot.workflow_executions SET status='dead_letter',error='Retry budget exhausted before dispatch',updated_at=now()
  WHERE status='queued' AND attempt>=max_attempts;
 SELECT count(*) INTO active FROM pilot.workflow_executions WHERE status='dispatching';
 IF active>=3 THEN RETURN; END IF;
 SELECT e.company_id,e.id AS execution_id,w.path,e.run_id,e.action_key,e.definition_slug,e.definition_version,
  e.authorization_verdict,e.policy_evaluation_id,e.approval_run_id,e.event_id,e.task_id,e.context_json
  INTO job FROM pilot.workflow_executions e
  JOIN pilot.workflows w ON (e.company_id,e.workflow_id)=(w.company_id,w.id)
  WHERE e.status='queued' AND w.enabled AND e.attempt<e.max_attempts
   AND (e.next_attempt_at IS NULL OR e.next_attempt_at<=now())
  ORDER BY e.created_at LIMIT 1 FOR UPDATE OF e SKIP LOCKED;
 IF NOT FOUND THEN RETURN; END IF;
 UPDATE pilot.workflow_executions SET status='dispatching',attempt=attempt+1,updated_at=now()
  WHERE (company_id,id)=(job.company_id,job.execution_id);
 RETURN QUERY SELECT job.company_id,job.execution_id,job.path,job.run_id,job.action_key,job.definition_slug,
  job.definition_version,job.authorization_verdict,job.policy_evaluation_id,job.approval_run_id,job.event_id,
  job.task_id,job.context_json;
END $$;

DROP FUNCTION IF EXISTS pilot.finish_workflow(uuid,uuid,text,text);
CREATE FUNCTION pilot.finish_workflow(
 tenant uuid, execution uuid, state text, problem text, result jsonb DEFAULT NULL,
 external_ref text DEFAULT NULL, requeue boolean DEFAULT false, nonce text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE row record; actor uuid; nonce_rows integer;
BEGIN
 IF state IS NULL OR state NOT IN ('accepted','completed','failed','uncertain') THEN RETURN false; END IF;
 SELECT * INTO row FROM pilot.workflow_executions e WHERE e.company_id=tenant AND e.id=execution FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF external_ref IS NOT NULL AND (length(external_ref)<1 OR length(external_ref)>120) THEN RETURN false; END IF;

 IF row.status IN ('accepted','uncertain') AND state IN ('completed','failed') THEN
  IF nonce IS NULL OR nonce !~ '^[A-Za-z0-9_-]{16,128}$' THEN RETURN false; END IF;
  INSERT INTO pilot.workflow_callback_nonces(company_id,execution_id,nonce) VALUES(tenant,execution,nonce)
   ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS nonce_rows=ROW_COUNT;
  IF nonce_rows<>1 THEN RETURN false; END IF;
 ELSIF NOT (row.status='dispatching' AND state IN ('accepted','failed','uncertain')) THEN
  RETURN false;
 END IF;

 IF requeue AND state='failed' AND row.status='dispatching' AND row.attempt<row.max_attempts THEN
  UPDATE pilot.workflow_executions SET status='queued',error=left(problem,300),updated_at=now(),
   next_attempt_at=now()+make_interval(secs=>30*row.attempt)
   WHERE (company_id,id)=(tenant,execution);
  RETURN true;
 END IF;

 UPDATE pilot.workflow_executions SET status=state,error=left(problem,300),updated_at=now(),
  result_json=coalesce(finish_workflow.result,result_json),
  external_ref=coalesce(finish_workflow.external_ref,pilot.workflow_executions.external_ref),
  dispatch_timeout_at=CASE WHEN state='accepted' THEN now()+make_interval(secs=>timeout_seconds) ELSE dispatch_timeout_at END
  WHERE (company_id,id)=(tenant,execution);
 SELECT coalesce(pilot.actor_id(),a.actor,r.actor) INTO actor
  FROM pilot.workflow_executions e
  LEFT JOIN pilot.business_autonomy a ON a.company_id=e.company_id
  LEFT JOIN pilot.supervisor_runs r ON (r.company_id,r.id)=(e.company_id,e.run_id)
  WHERE (e.company_id,e.id)=(tenant,execution);
 IF actor IS NOT NULL THEN
  INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(tenant,actor,
   CASE state WHEN 'accepted' THEN 'workflow.dispatched' WHEN 'uncertain' THEN 'workflow.uncertain' ELSE 'workflow.callback' END,
   execution);
 END IF;
 RETURN true;
END $$;

CREATE FUNCTION pilot.reap_workflow_executions() RETURNS integer
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE changed integer := 0; step integer := 0;
BEGIN
 UPDATE pilot.workflow_executions SET status='uncertain',error='Dispatch acknowledgement was not recorded',updated_at=now()
  WHERE status='dispatching' AND updated_at<now()-interval '45 seconds';
 GET DIAGNOSTICS step=ROW_COUNT; changed:=changed+step;
 UPDATE pilot.workflow_executions SET status='uncertain',error='Callback was not recorded before the timeout',updated_at=now()
  WHERE status='accepted' AND dispatch_timeout_at IS NOT NULL AND dispatch_timeout_at<now();
 GET DIAGNOSTICS step=ROW_COUNT; changed:=changed+step;
 UPDATE pilot.workflow_executions SET status='dead_letter',error='Uncertain execution exceeded the review grace',updated_at=now()
  WHERE status='uncertain' AND updated_at<now()-interval '15 minutes';
 GET DIAGNOSTICS step=ROW_COUNT; changed:=changed+step;
 UPDATE pilot.workflow_executions SET status='dead_letter',error='Retry budget exhausted before dispatch',updated_at=now()
  WHERE status='queued' AND attempt>=max_attempts;
 GET DIAGNOSTICS step=ROW_COUNT; changed:=changed+step;
 DELETE FROM pilot.workflow_callback_nonces WHERE received_at<now()-interval '2 days';
 RETURN changed;
END $$;

REVOKE ALL ON FUNCTION pilot.enqueue_workflow_execution(uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION pilot.claim_workflow() FROM PUBLIC;
REVOKE ALL ON FUNCTION pilot.finish_workflow(uuid,uuid,text,text,jsonb,text,boolean,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION pilot.reap_workflow_executions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.enqueue_workflow_execution(uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,uuid,text,text,jsonb),
 pilot.claim_workflow(),pilot.finish_workflow(uuid,uuid,text,text,jsonb,text,boolean,text),
 pilot.reap_workflow_executions(),pilot.classify_business_action(text) TO marketpilot_app;
COMMIT;
