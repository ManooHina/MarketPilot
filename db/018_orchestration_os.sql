BEGIN;
-- Persistent multi-goal objectives, task graph, policy evaluations, learning records,
-- expanded business events, knowledge source versioning, and agent capability flags.

ALTER TABLE pilot.business_autonomy
 ADD COLUMN IF NOT EXISTS inactive_lead_days integer NOT NULL DEFAULT 7 CHECK(inactive_lead_days BETWEEN 1 AND 90),
 ADD COLUMN IF NOT EXISTS max_open_tasks integer NOT NULL DEFAULT 20 CHECK(max_open_tasks BETWEEN 1 AND 100),
 ADD COLUMN IF NOT EXISTS cycle_token_budget integer NOT NULL DEFAULT 0 CHECK(cycle_token_budget BETWEEN 0 AND 100000),
 ADD COLUMN IF NOT EXISTS pause_reason text CHECK(pause_reason IS NULL OR length(pause_reason) BETWEEN 1 AND 500);

ALTER TABLE pilot.business_events DROP CONSTRAINT IF EXISTS business_events_kind_check;
ALTER TABLE pilot.business_events ADD CONSTRAINT business_events_kind_check CHECK(kind IN (
 'customer_created','lead_created','incoming_message','low_stock','daily_review',
 'lead_inactive','purchase_recorded','campaign_metric','social_engagement',
 'payment_status','order_status','supplier_overdue','manual_signal'
));

CREATE TABLE IF NOT EXISTS pilot.business_objectives (
 company_id uuid NOT NULL REFERENCES pilot.business_autonomy ON DELETE CASCADE,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
 metric_key text NOT NULL CHECK(metric_key IN (
  'open_leads','won_leads','inventory_alerts','open_conversations','pending_approvals','customers','custom'
 )),
 target_value numeric(18,2) NOT NULL CHECK(target_value>=0),
 current_value numeric(18,2) NOT NULL DEFAULT 0 CHECK(current_value>=0),
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','completed','cancelled')),
 priority smallint NOT NULL DEFAULT 3 CHECK(priority BETWEEN 1 AND 5),
 notes text NOT NULL DEFAULT '' CHECK(length(notes)<=1000),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,id)
);
CREATE INDEX IF NOT EXISTS business_objectives_active ON pilot.business_objectives(company_id,status,priority);

CREATE TABLE IF NOT EXISTS pilot.orchestration_cycles (
 company_id uuid NOT NULL REFERENCES pilot.business_autonomy ON DELETE CASCADE,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 event_id uuid,
 objective_id uuid,
 stage text NOT NULL CHECK(stage IN ('observe','analyze','plan','authorize','execute','verify','learn')),
 status text NOT NULL DEFAULT 'completed' CHECK(status IN ('pending','running','completed','failed','skipped')),
 detail jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz,
 PRIMARY KEY(company_id,id),
 FOREIGN KEY(company_id,event_id) REFERENCES pilot.business_events(company_id,id),
 FOREIGN KEY(company_id,objective_id) REFERENCES pilot.business_objectives(company_id,id)
);
CREATE INDEX IF NOT EXISTS orchestration_cycles_recent ON pilot.orchestration_cycles(company_id,created_at DESC);

CREATE TABLE IF NOT EXISTS pilot.business_tasks (
 company_id uuid NOT NULL REFERENCES pilot.business_autonomy ON DELETE CASCADE,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 cycle_id uuid,
 event_id uuid,
 objective_id uuid,
 agent text NOT NULL,
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 300),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN (
  'pending','ready','running','completed','failed','cancelled','awaiting_approval','paused'
 )),
 priority smallint NOT NULL DEFAULT 3 CHECK(priority BETWEEN 1 AND 5),
 depends_on uuid[] NOT NULL DEFAULT '{}',
 idempotency_key text NOT NULL,
 budget_tokens integer NOT NULL DEFAULT 0 CHECK(budget_tokens BETWEEN 0 AND 50000),
 tokens_used integer NOT NULL DEFAULT 0 CHECK(tokens_used>=0),
 result jsonb,
 error text,
 created_at timestamptz NOT NULL DEFAULT now(),
 started_at timestamptz,
 finished_at timestamptz,
 PRIMARY KEY(company_id,id),
 UNIQUE(company_id,idempotency_key),
 FOREIGN KEY(company_id,cycle_id) REFERENCES pilot.orchestration_cycles(company_id,id),
 FOREIGN KEY(company_id,event_id) REFERENCES pilot.business_events(company_id,id),
 FOREIGN KEY(company_id,objective_id) REFERENCES pilot.business_objectives(company_id,id)
);
CREATE INDEX IF NOT EXISTS business_tasks_queue ON pilot.business_tasks(status,priority DESC,created_at) WHERE status IN ('pending','ready');

CREATE TABLE IF NOT EXISTS pilot.policy_evaluations (
 company_id uuid NOT NULL REFERENCES pilot.companies,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 actor uuid REFERENCES pilot.users,
 agent text,
 action_class text NOT NULL,
 proposed_action text NOT NULL CHECK(length(proposed_action) BETWEEN 1 AND 300),
 verdict text NOT NULL CHECK(verdict IN ('automatic','limited','approval_required','forbidden')),
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 1000),
 event_id uuid,
 task_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,id),
 FOREIGN KEY(company_id,event_id) REFERENCES pilot.business_events(company_id,id),
 FOREIGN KEY(company_id,task_id) REFERENCES pilot.business_tasks(company_id,id)
);
CREATE INDEX IF NOT EXISTS policy_evaluations_recent ON pilot.policy_evaluations(company_id,created_at DESC);

CREATE TABLE IF NOT EXISTS pilot.learning_records (
 company_id uuid NOT NULL REFERENCES pilot.business_autonomy ON DELETE CASCADE,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 objective_id uuid,
 event_id uuid,
 before_metrics jsonb NOT NULL,
 after_metrics jsonb NOT NULL,
 adjustment text NOT NULL CHECK(length(adjustment) BETWEEN 1 AND 1000),
 effective boolean,
 notes text NOT NULL DEFAULT '' CHECK(length(notes)<=1000),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,id),
 FOREIGN KEY(company_id,objective_id) REFERENCES pilot.business_objectives(company_id,id),
 FOREIGN KEY(company_id,event_id) REFERENCES pilot.business_events(company_id,id)
);
CREATE INDEX IF NOT EXISTS learning_records_recent ON pilot.learning_records(company_id,created_at DESC);

ALTER TABLE pilot.knowledge_sources
 ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK(version>=1),
 ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','superseded','deleted')),
 ADD COLUMN IF NOT EXISTS superseded_by uuid,
 ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
DO $$ BEGIN
 ALTER TABLE pilot.knowledge_sources
  ADD CONSTRAINT knowledge_sources_superseded_fk
  FOREIGN KEY(company_id,superseded_by) REFERENCES pilot.knowledge_sources(company_id,id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE pilot.agent_settings
 ADD COLUMN IF NOT EXISTS crm_access boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS finance_access boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS tools text[] NOT NULL DEFAULT '{}';

ALTER TABLE pilot.business_objectives ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot.orchestration_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot.business_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot.policy_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot.learning_records ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS objectives_read ON pilot.business_objectives;
CREATE POLICY objectives_read ON pilot.business_objectives FOR SELECT TO marketpilot_app
 USING(EXISTS(SELECT FROM pilot.business_autonomy a WHERE a.company_id=business_objectives.company_id));
DROP POLICY IF EXISTS objectives_write ON pilot.business_objectives;
CREATE POLICY objectives_write ON pilot.business_objectives FOR ALL TO marketpilot_app
 USING(pilot.can_approve(company_id)) WITH CHECK(pilot.can_approve(company_id));

DROP POLICY IF EXISTS cycles_read ON pilot.orchestration_cycles;
CREATE POLICY cycles_read ON pilot.orchestration_cycles FOR SELECT TO marketpilot_app
 USING(EXISTS(SELECT FROM pilot.business_autonomy a WHERE a.company_id=orchestration_cycles.company_id));
DROP POLICY IF EXISTS tasks_read ON pilot.business_tasks;
CREATE POLICY tasks_read ON pilot.business_tasks FOR SELECT TO marketpilot_app
 USING(EXISTS(SELECT FROM pilot.business_autonomy a WHERE a.company_id=business_tasks.company_id));
DROP POLICY IF EXISTS tasks_manage ON pilot.business_tasks;
CREATE POLICY tasks_manage ON pilot.business_tasks FOR UPDATE TO marketpilot_app
 USING(pilot.can_approve(company_id)) WITH CHECK(pilot.can_approve(company_id));
DROP POLICY IF EXISTS policy_read ON pilot.policy_evaluations;
CREATE POLICY policy_read ON pilot.policy_evaluations FOR SELECT TO marketpilot_app
 USING(pilot.can_edit(company_id));
DROP POLICY IF EXISTS policy_insert ON pilot.policy_evaluations;
CREATE POLICY policy_insert ON pilot.policy_evaluations FOR INSERT TO marketpilot_app
 WITH CHECK(pilot.can_edit(company_id));
DROP POLICY IF EXISTS learning_read ON pilot.learning_records;
CREATE POLICY learning_read ON pilot.learning_records FOR SELECT TO marketpilot_app
 USING(EXISTS(SELECT FROM pilot.business_autonomy a WHERE a.company_id=learning_records.company_id));

GRANT SELECT ON pilot.business_objectives,pilot.orchestration_cycles,pilot.business_tasks,pilot.policy_evaluations,pilot.learning_records TO marketpilot_app;
GRANT INSERT ON pilot.policy_evaluations TO marketpilot_app;
GRANT INSERT,UPDATE,DELETE ON pilot.business_objectives TO marketpilot_app;
GRANT UPDATE(status,finished_at,error) ON pilot.business_tasks TO marketpilot_app;
GRANT UPDATE(crm_access,finance_access,tools) ON pilot.agent_settings TO marketpilot_app;
GRANT UPDATE(status,superseded_by,deleted_at,version) ON pilot.knowledge_sources TO marketpilot_app;
GRANT UPDATE(actor,enabled,objective,daily_limit,stock_target,model_reviews,auto_followups,updated_at,inactive_lead_days,max_open_tasks,cycle_token_budget,pause_reason) ON pilot.business_autonomy TO marketpilot_app;

CREATE OR REPLACE FUNCTION pilot.emit_business_event(
 target uuid, event_kind text, subject uuid, event_key text, importance smallint
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE created uuid;
BEGIN
 IF NOT EXISTS(SELECT FROM pilot.business_autonomy WHERE company_id=target) THEN RETURN NULL; END IF;
 IF event_kind NOT IN (
  'customer_created','lead_created','incoming_message','low_stock','daily_review',
  'lead_inactive','purchase_recorded','campaign_metric','social_engagement',
  'payment_status','order_status','supplier_overdue','manual_signal'
 ) THEN RAISE EXCEPTION 'Unsupported business event kind' USING ERRCODE='22023'; END IF;
 IF importance < 1 OR importance > 5 THEN RAISE EXCEPTION 'Invalid event priority' USING ERRCODE='22023'; END IF;
 INSERT INTO pilot.business_events(company_id,kind,subject,event_key,priority)
 VALUES(target,event_kind,subject,event_key,importance)
 ON CONFLICT DO NOTHING
 RETURNING id INTO created;
 RETURN created;
END $$;

CREATE OR REPLACE FUNCTION pilot.classify_business_action(proposed text) RETURNS text
 LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE
  WHEN proposed IN ('inventory_check','customer_review','inbox_triage','lead_triage','daily_review',
   'analytics_report','seo_analysis','content_draft','research_summary','campaign_analyze') THEN 'automatic'
  WHEN proposed IN ('internal_followup','model_daily_review','schedule_draft','template_reply_prep') THEN 'limited'
  WHEN proposed IN ('publish','launch_ads','ad_budget','product_price','refund','sensitive_message',
   'destructive','financial','purchase_commit','price_change','data_deletion') THEN 'approval_required'
  WHEN proposed IN ('bypass_policy','unauthorized_access','unapproved_spend') THEN 'forbidden'
  ELSE 'approval_required'
 END
 $$;

CREATE OR REPLACE FUNCTION pilot.cancel_business_task(target uuid, task uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT pilot.can_approve(target) OR NOT EXISTS(SELECT FROM pilot.memberships WHERE company_id=target AND user_id=pilot.actor_id()) THEN
  RETURN false;
 END IF;
 UPDATE pilot.business_tasks SET status='cancelled',finished_at=now(),error='Cancelled by administrator'
  WHERE company_id=target AND id=task AND status IN ('pending','ready','paused');
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(target,pilot.actor_id(),'autonomy.task_cancelled',task);
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION pilot.claim_business_task() RETURNS TABLE(tenant uuid, task uuid, agent text, title text)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item record;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('pilot:business-tasks',0)) THEN RETURN; END IF;
 SELECT t.*,a.enabled,a.actor INTO item FROM pilot.business_tasks t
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
 tenant:=item.company_id; task:=item.id; agent:=item.agent; title:=item.title;
 RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION pilot.run_business_cycle(allow_model boolean) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item record; summary jsonb; recommendation text; rationale text; verdict text:='automatic';
 job uuid; followup uuid; cycle uuid; analyze_id uuid; task_id uuid; assigned_agent text; open_tasks integer;
 after_metrics jsonb; metric_row record;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('pilot:business-cycle',0)) THEN RETURN false; END IF;

 -- Schedule UTC daily reviews.
 INSERT INTO pilot.business_events(company_id,kind,event_key,priority)
 SELECT a.company_id,'daily_review','daily:'||(now() AT TIME ZONE 'UTC')::date,2 FROM pilot.business_autonomy a
 JOIN pilot.memberships m ON (m.company_id,m.user_id)=(a.company_id,a.actor)
 JOIN pilot.subscriptions s ON s.company_id=a.company_id AND s.status='active'
 WHERE a.enabled AND m.role IN ('company_owner','company_admin')
 AND NOT EXISTS(SELECT FROM pilot.business_events e WHERE e.company_id=a.company_id AND e.event_key='daily:'||(now() AT TIME ZONE 'UTC')::date)
 ORDER BY a.updated_at LIMIT 100 ON CONFLICT DO NOTHING;

 -- Detect inactive leads (bounded per company).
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
 VALUES(item.company_id,item.actor,assigned_agent,recommendation,recommendation,verdict,rationale,item.id);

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

CREATE OR REPLACE FUNCTION pilot.capture_business_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE event_kind text; event_key text; importance smallint;
BEGIN
 IF NOT EXISTS(SELECT FROM pilot.business_autonomy WHERE company_id=NEW.company_id) THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='products' THEN
  IF NEW.quantity>NEW.low_stock THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND ((OLD.quantity=0 AND NEW.quantity=0) OR (OLD.quantity>0 AND OLD.quantity<=OLD.low_stock AND NEW.quantity>0)) THEN RETURN NEW; END IF;
  event_kind:='low_stock'; importance:=CASE WHEN NEW.quantity=0 THEN 5 ELSE 4 END;
  event_key:='stock:'||NEW.id||':'||gen_random_uuid();
 ELSIF TG_TABLE_NAME='customers' THEN event_kind:='customer_created'; importance:=1;
 ELSIF TG_TABLE_NAME='leads' THEN event_kind:='lead_created'; importance:=2;
 ELSIF TG_TABLE_NAME='purchases' THEN event_kind:='purchase_recorded'; importance:=2;
 ELSIF TG_TABLE_NAME='ad_metrics' THEN event_kind:='campaign_metric'; importance:=2;
 ELSE event_kind:='incoming_message'; importance:=3;
 END IF;
 INSERT INTO pilot.business_events(company_id,kind,subject,event_key,priority)
 VALUES(NEW.company_id,event_kind,NEW.id,coalesce(event_key,event_kind||':'||NEW.id),importance) ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS events_purchases ON pilot.purchases;
CREATE TRIGGER events_purchases AFTER INSERT ON pilot.purchases FOR EACH ROW EXECUTE FUNCTION pilot.capture_business_event();
DROP TRIGGER IF EXISTS events_ad_metrics ON pilot.ad_metrics;
CREATE TRIGGER events_ad_metrics AFTER INSERT ON pilot.ad_metrics FOR EACH ROW EXECUTE FUNCTION pilot.capture_business_event();

REVOKE ALL ON FUNCTION pilot.emit_business_event(uuid,text,uuid,text,smallint) FROM PUBLIC;
REVOKE ALL ON FUNCTION pilot.cancel_business_task(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION pilot.claim_business_task() FROM PUBLIC;
REVOKE ALL ON FUNCTION pilot.classify_business_action(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.emit_business_event(uuid,text,uuid,text,smallint),
 pilot.cancel_business_task(uuid,uuid),pilot.claim_business_task(),pilot.classify_business_action(text),
 pilot.run_business_cycle(boolean),pilot.cancel_business_event(uuid,uuid),pilot.autonomy_job_allowed(uuid,uuid,boolean)
 TO marketpilot_app;
COMMIT;
