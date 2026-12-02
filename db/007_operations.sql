BEGIN;
CREATE TABLE pilot.customers (
 company_id uuid REFERENCES pilot.companies,id uuid DEFAULT gen_random_uuid(),name text NOT NULL,
 email text,phone text,segment text NOT NULL,tags text[] NOT NULL,notes text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(company_id,id)
);
CREATE TABLE pilot.pipelines (
 company_id uuid REFERENCES pilot.companies,id uuid DEFAULT gen_random_uuid(),name text NOT NULL,
 PRIMARY KEY(company_id,id),UNIQUE(company_id,name)
);
CREATE TABLE pilot.leads (
 company_id uuid,id uuid DEFAULT gen_random_uuid(),customer_id uuid NOT NULL,pipeline_id uuid NOT NULL,title text NOT NULL,
 assignee uuid,stage text NOT NULL DEFAULT 'new' CHECK(stage IN ('new','qualified','proposal','won','lost')),
 value_minor integer NOT NULL CHECK(value_minor>=0),currency text NOT NULL,closed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(company_id,id),
 FOREIGN KEY(company_id,customer_id) REFERENCES pilot.customers(company_id,id),
 FOREIGN KEY(company_id,pipeline_id) REFERENCES pilot.pipelines(company_id,id),
 FOREIGN KEY(company_id,assignee) REFERENCES pilot.memberships(company_id,user_id) ON DELETE SET NULL (assignee)
);
CREATE TABLE pilot.followups (
 company_id uuid,id uuid DEFAULT gen_random_uuid(),lead_id uuid NOT NULL,title text NOT NULL,due_at timestamptz NOT NULL,
 completed_at timestamptz,PRIMARY KEY(company_id,id),
 FOREIGN KEY(company_id,lead_id) REFERENCES pilot.leads(company_id,id)
);
CREATE TABLE pilot.interactions (
 company_id uuid,id uuid DEFAULT gen_random_uuid(),customer_id uuid NOT NULL,body text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(company_id,id),
 FOREIGN KEY(company_id,customer_id) REFERENCES pilot.customers(company_id,id)
);
CREATE TABLE pilot.conversations (
 company_id uuid,id uuid DEFAULT gen_random_uuid(),customer_id uuid NOT NULL,subject text NOT NULL,assignee uuid,
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','pending','resolved')),
 priority text NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','high','urgent')),
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(company_id,id),
 FOREIGN KEY(company_id,customer_id) REFERENCES pilot.customers(company_id,id),
 FOREIGN KEY(company_id,assignee) REFERENCES pilot.memberships(company_id,user_id) ON DELETE SET NULL (assignee)
);
CREATE TABLE pilot.messages (
 company_id uuid,id uuid DEFAULT gen_random_uuid(),conversation_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('incoming','internal','draft')),body text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(company_id,id),
 FOREIGN KEY(company_id,conversation_id) REFERENCES pilot.conversations(company_id,id)
);
CREATE TABLE pilot.channel_accounts (
 company_id uuid REFERENCES pilot.companies,id uuid DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('social','advertising')),platform text NOT NULL,label text NOT NULL,external_id text NOT NULL,
 PRIMARY KEY(company_id,id),UNIQUE(company_id,kind,platform,external_id),UNIQUE(company_id,id,kind)
);
CREATE TABLE pilot.social_posts (
 company_id uuid,id uuid DEFAULT gen_random_uuid(),account_id uuid NOT NULL,kind text NOT NULL DEFAULT 'social' CHECK(kind='social'),
 caption text NOT NULL, media jsonb NOT NULL, scheduled_at timestamptz,
 status text NOT NULL DEFAULT 'draft' CHECK(status='draft'), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,id),FOREIGN KEY(company_id,account_id,kind) REFERENCES pilot.channel_accounts(company_id,id,kind)
);
CREATE TABLE pilot.ad_campaigns (
 company_id uuid,id uuid DEFAULT gen_random_uuid(),account_id uuid NOT NULL,kind text NOT NULL DEFAULT 'advertising' CHECK(kind='advertising'),
 title text NOT NULL,objective text NOT NULL,targeting text NOT NULL,budget_minor integer NOT NULL CHECK(budget_minor>=0),currency text NOT NULL,
 status text NOT NULL DEFAULT 'draft' CHECK(status='draft'),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,id),FOREIGN KEY(company_id,account_id,kind) REFERENCES pilot.channel_accounts(company_id,id,kind)
);
CREATE TABLE pilot.ad_metrics (
 company_id uuid,id uuid DEFAULT gen_random_uuid(),campaign_id uuid NOT NULL,observed_on date NOT NULL,
 impressions integer NOT NULL CHECK(impressions>=0),clicks integer NOT NULL CHECK(clicks>=0),
 spend_minor integer NOT NULL CHECK(spend_minor>=0),conversions integer NOT NULL CHECK(conversions>=0),source text NOT NULL,
 PRIMARY KEY(company_id,id),UNIQUE(company_id,campaign_id,observed_on,source),
 FOREIGN KEY(company_id,campaign_id) REFERENCES pilot.ad_campaigns(company_id,id)
);
DO $$
DECLARE tab text;
BEGIN
 FOREACH tab IN ARRAY ARRAY['customers','pipelines','leads','followups','interactions','conversations','messages','channel_accounts','social_posts','ad_campaigns','ad_metrics'] LOOP
  EXECUTE format('ALTER TABLE pilot.%I ENABLE ROW LEVEL SECURITY',tab);
  EXECUTE format('CREATE POLICY scoped_select ON pilot.%I FOR SELECT TO marketpilot_app USING (pilot.can_edit(company_id))',tab);
  EXECUTE format('CREATE POLICY scoped_insert ON pilot.%I FOR INSERT TO marketpilot_app WITH CHECK (pilot.can_edit(company_id))',tab);
  EXECUTE format('CREATE POLICY scoped_update ON pilot.%I FOR UPDATE TO marketpilot_app USING (pilot.can_edit(company_id)) WITH CHECK (pilot.can_edit(company_id))',tab);
  EXECUTE format('GRANT SELECT, INSERT ON pilot.%I TO marketpilot_app',tab);
 END LOOP;
END $$;
GRANT UPDATE(name,email,phone,segment,tags,notes) ON pilot.customers TO marketpilot_app;
GRANT UPDATE(stage,assignee,closed_at) ON pilot.leads TO marketpilot_app;
GRANT UPDATE(completed_at) ON pilot.followups TO marketpilot_app;
GRANT UPDATE(status,priority,assignee) ON pilot.conversations TO marketpilot_app;
GRANT UPDATE(caption,media,scheduled_at) ON pilot.social_posts TO marketpilot_app;
GRANT UPDATE(title,objective,targeting,budget_minor,currency) ON pilot.ad_campaigns TO marketpilot_app;
CREATE FUNCTION pilot.assignees(target uuid) RETURNS TABLE(user_id uuid,email text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT m.user_id,u.email FROM pilot.memberships m JOIN pilot.users u ON u.id=m.user_id
 WHERE m.company_id=target AND pilot.can_edit(target) ORDER BY u.email
 $$;
REVOKE ALL ON FUNCTION pilot.assignees(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.assignees(uuid) TO marketpilot_app;
CREATE OR REPLACE FUNCTION pilot.enqueue_supervisor() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO pilot.supervisor_jobs(company_id,run_id,status) VALUES(NEW.company_id,NEW.id,
  CASE WHEN NEW.status='approval_required' THEN 'awaiting_approval' ELSE 'queued' END);
 RETURN NEW;
END $$;
COMMIT;
