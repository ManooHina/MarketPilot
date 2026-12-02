BEGIN;
CREATE TABLE pilot.agent_settings (
 company_id uuid REFERENCES pilot.companies, agent text,
 enabled boolean NOT NULL, instructions text NOT NULL CHECK(length(instructions)<=2000),
 catalog_access boolean NOT NULL, PRIMARY KEY(company_id,agent)
);
CREATE TABLE pilot.agent_runs (
 company_id uuid REFERENCES pilot.companies, id uuid, agent text NOT NULL,
 actor uuid NOT NULL REFERENCES pilot.users, prompt text NOT NULL,
 provider text NOT NULL CHECK(provider IN ('local','openai')),
 status text NOT NULL CHECK(status IN ('running','completed','failed')),
 output text, elapsed_ms integer, tokens integer,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,id)
);
CREATE INDEX ON pilot.agent_runs(company_id,created_at DESC,id);
ALTER TABLE pilot.agent_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot.agent_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY manage_agent_settings ON pilot.agent_settings TO marketpilot_app
 USING(pilot.can_edit(company_id)) WITH CHECK(pilot.can_edit(company_id));
CREATE POLICY read_agent_runs ON pilot.agent_runs FOR SELECT TO marketpilot_app USING(pilot.can_edit(company_id));
CREATE POLICY create_agent_runs ON pilot.agent_runs FOR INSERT TO marketpilot_app
 WITH CHECK(pilot.can_edit(company_id) AND actor=(SELECT pilot.actor_id()));
CREATE POLICY update_agent_runs ON pilot.agent_runs FOR UPDATE TO marketpilot_app
 USING(pilot.can_edit(company_id) AND actor=(SELECT pilot.actor_id()))
 WITH CHECK(pilot.can_edit(company_id) AND actor=(SELECT pilot.actor_id()));
GRANT SELECT, INSERT ON pilot.agent_settings, pilot.agent_runs TO marketpilot_app;
GRANT UPDATE(enabled,instructions,catalog_access) ON pilot.agent_settings TO marketpilot_app;
GRANT UPDATE(status,output,elapsed_ms,tokens) ON pilot.agent_runs TO marketpilot_app;
COMMIT;
