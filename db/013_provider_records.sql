BEGIN;
CREATE TABLE pilot.provider_snapshots (
 company_id uuid,account_id uuid,id uuid DEFAULT gen_random_uuid(),data jsonb NOT NULL,recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,id),FOREIGN KEY(company_id,account_id) REFERENCES pilot.channel_accounts(company_id,id)
);
CREATE INDEX ON pilot.provider_snapshots(company_id,account_id,recorded_at DESC);
ALTER TABLE pilot.provider_snapshots ENABLE ROW LEVEL SECURITY;
CREATE POLICY snapshot_read ON pilot.provider_snapshots FOR SELECT TO marketpilot_app USING(pilot.can_approve(company_id));
CREATE POLICY snapshot_create ON pilot.provider_snapshots FOR INSERT TO marketpilot_app WITH CHECK(pilot.can_approve(company_id));
GRANT SELECT,INSERT ON pilot.provider_snapshots TO marketpilot_app;
CREATE TABLE pilot.billing_links (
 company_id uuid REFERENCES pilot.subscriptions,provider text,customer_id text NOT NULL,subscription_id text NOT NULL,
 live boolean NOT NULL DEFAULT false,
 PRIMARY KEY(company_id,provider),UNIQUE(provider,customer_id,subscription_id,live)
);
CREATE TABLE pilot.billing_events (
 company_id uuid,provider text,event_id text,category text NOT NULL,state text NOT NULL,object_id text NOT NULL,
 occurred_at timestamptz NOT NULL,received_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,provider,event_id),FOREIGN KEY(company_id,provider) REFERENCES pilot.billing_links(company_id,provider)
);
CREATE INDEX ON pilot.billing_events(company_id,occurred_at DESC);
ALTER TABLE pilot.billing_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot.billing_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY billing_events_read ON pilot.billing_events FOR SELECT TO marketpilot_app USING(pilot.can_approve(company_id));
GRANT SELECT ON pilot.billing_events TO marketpilot_app;
CREATE FUNCTION pilot.record_billing_event(source text,evt text,customer text,subscription text,is_live boolean,
 category text,state text,object_id text,occurred timestamptz) RETURNS void
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 INSERT INTO pilot.billing_events(company_id,provider,event_id,category,state,object_id,occurred_at)
 SELECT company_id,provider,evt,category,state,object_id,occurred FROM pilot.billing_links
 WHERE provider=source AND customer_id=customer AND subscription_id=subscription AND live=is_live
 ON CONFLICT DO NOTHING
 $$;
REVOKE ALL ON FUNCTION pilot.record_billing_event(text,text,text,text,boolean,text,text,text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.record_billing_event(text,text,text,text,boolean,text,text,text,timestamptz) TO marketpilot_app;
COMMIT;
