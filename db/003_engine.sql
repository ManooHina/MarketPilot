BEGIN;
ALTER TABLE pilot.agent_settings ADD COLUMN knowledge_access boolean NOT NULL DEFAULT false;
ALTER TABLE pilot.agent_runs ADD COLUMN finished_at timestamptz, ADD COLUMN model text, ADD COLUMN error text;
GRANT UPDATE(knowledge_access) ON pilot.agent_settings TO marketpilot_app;
GRANT UPDATE(finished_at,model,error) ON pilot.agent_runs TO marketpilot_app;
CREATE TABLE pilot.knowledge_sources (
 company_id uuid NOT NULL REFERENCES pilot.companies, id uuid NOT NULL DEFAULT gen_random_uuid(),
 title text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(company_id,id)
);
CREATE TABLE pilot.knowledge_chunks (
 company_id uuid NOT NULL, source_id uuid NOT NULL, position integer NOT NULL,
 body text NOT NULL, model text NOT NULL, embedding real[] NOT NULL CHECK(cardinality(embedding)=256),
 PRIMARY KEY(company_id,source_id,position),
 FOREIGN KEY(company_id,source_id) REFERENCES pilot.knowledge_sources(company_id,id) ON DELETE CASCADE
);
CREATE TABLE pilot.supervisor_runs (
 company_id uuid NOT NULL REFERENCES pilot.companies, id uuid NOT NULL, actor uuid NOT NULL REFERENCES pilot.users,
 task text NOT NULL, action text NOT NULL CHECK(action IN ('draft','publish','launch_ads','ad_budget','product_price','refund','sensitive_message','destructive','financial')),
 status text NOT NULL DEFAULT 'planning' CHECK(status IN ('planning','executing','synthesizing','completed','failed','approval_required')),
 output text, error text, suggested_action text CHECK(suggested_action IN ('publish','launch_ads','ad_budget','product_price','refund','sensitive_message','destructive','financial')),
 tokens integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(company_id,id)
);
CREATE INDEX ON pilot.supervisor_runs(company_id,created_at DESC);
CREATE TABLE pilot.supervisor_steps (
 company_id uuid NOT NULL, run_id uuid NOT NULL, position integer NOT NULL,
 agent text NOT NULL, task text NOT NULL, dependencies integer[] NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','completed','failed')),
 output text, error text, tokens integer NOT NULL DEFAULT 0, context_access integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz, PRIMARY KEY(company_id,run_id,position),
 FOREIGN KEY(company_id,run_id) REFERENCES pilot.supervisor_runs(company_id,id)
);
CREATE TABLE pilot.approval_requests (
 company_id uuid NOT NULL, run_id uuid NOT NULL, action text NOT NULL CHECK(action IN ('publish','launch_ads','ad_budget','product_price','refund','sensitive_message','destructive','financial')),
 proposal text NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','changes_requested')),
 decided_by uuid REFERENCES pilot.users, decided_at timestamptz, reason text, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,run_id), FOREIGN KEY(company_id,run_id) REFERENCES pilot.supervisor_runs(company_id,id)
);
CREATE FUNCTION pilot.can_approve(target uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog
 AS $$ SELECT pilot.is_super() OR EXISTS(SELECT FROM pilot.memberships WHERE company_id=target AND user_id=pilot.actor_id() AND role='company_admin') $$;
DO $$
DECLARE entry text;
BEGIN
 FOREACH entry IN ARRAY ARRAY['knowledge_sources','knowledge_chunks','supervisor_runs','supervisor_steps','approval_requests'] LOOP
  EXECUTE format('ALTER TABLE pilot.%I ENABLE ROW LEVEL SECURITY',entry);
  EXECUTE format('CREATE POLICY scoped_read ON pilot.%I FOR SELECT TO marketpilot_app USING (pilot.can_edit(company_id))',entry);
 END LOOP;
END $$;
CREATE POLICY source_insert ON pilot.knowledge_sources FOR INSERT TO marketpilot_app WITH CHECK(pilot.can_edit(company_id));
CREATE POLICY chunk_insert ON pilot.knowledge_chunks FOR INSERT TO marketpilot_app WITH CHECK(pilot.can_edit(company_id));
CREATE POLICY run_insert ON pilot.supervisor_runs FOR INSERT TO marketpilot_app WITH CHECK(pilot.can_edit(company_id) AND actor=pilot.actor_id());
CREATE POLICY run_update ON pilot.supervisor_runs FOR UPDATE TO marketpilot_app USING(pilot.can_edit(company_id) AND actor=pilot.actor_id());
CREATE POLICY step_insert ON pilot.supervisor_steps FOR INSERT TO marketpilot_app WITH CHECK(EXISTS(SELECT FROM pilot.supervisor_runs r WHERE r.company_id=supervisor_steps.company_id AND r.id=run_id AND r.actor=pilot.actor_id()));
CREATE POLICY step_update ON pilot.supervisor_steps FOR UPDATE TO marketpilot_app USING(EXISTS(SELECT FROM pilot.supervisor_runs r WHERE r.company_id=supervisor_steps.company_id AND r.id=run_id AND r.actor=pilot.actor_id()));
CREATE POLICY approval_insert ON pilot.approval_requests FOR INSERT TO marketpilot_app WITH CHECK(EXISTS(SELECT FROM pilot.supervisor_runs r WHERE r.company_id=approval_requests.company_id AND r.id=run_id AND r.actor=pilot.actor_id()));
CREATE POLICY approval_update ON pilot.approval_requests FOR UPDATE TO marketpilot_app USING(pilot.can_approve(company_id) AND status='pending')
 WITH CHECK(pilot.can_approve(company_id) AND status<>'pending' AND decided_by=pilot.actor_id() AND decided_at IS NOT NULL);
GRANT SELECT, INSERT ON pilot.knowledge_sources,pilot.knowledge_chunks,pilot.supervisor_runs,pilot.supervisor_steps,pilot.approval_requests TO marketpilot_app;
GRANT UPDATE(status,output,error,tokens,updated_at,suggested_action) ON pilot.supervisor_runs TO marketpilot_app;
GRANT UPDATE(status,output,error,tokens,finished_at,context_access) ON pilot.supervisor_steps TO marketpilot_app;
GRANT UPDATE(status,decided_by,decided_at,reason) ON pilot.approval_requests TO marketpilot_app;
COMMIT;
