BEGIN;
CREATE TABLE pilot.provider_checks (
 company_id uuid, account_id uuid, id bigint GENERATED ALWAYS AS IDENTITY,
 state text NOT NULL CHECK(state IN ('disconnected','connected','error','expired')),
 scopes text[] NOT NULL DEFAULT '{}',expires_at timestamptz,message text NOT NULL,
 checked_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,id),FOREIGN KEY(company_id,account_id) REFERENCES pilot.channel_accounts(company_id,id)
);
CREATE INDEX ON pilot.provider_checks(company_id,account_id,id DESC);
ALTER TABLE pilot.provider_checks ENABLE ROW LEVEL SECURITY;
CREATE POLICY provider_check_read ON pilot.provider_checks FOR SELECT TO marketpilot_app USING(pilot.can_approve(company_id));
CREATE POLICY provider_check_write ON pilot.provider_checks FOR INSERT TO marketpilot_app WITH CHECK(pilot.can_approve(company_id));
GRANT SELECT,INSERT ON pilot.provider_checks TO marketpilot_app;
CREATE OR REPLACE FUNCTION pilot.invite_recipient(target uuid,invite uuid,secret text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT email FROM pilot.invitations WHERE (company_id,id,digest)=(target,invite,secret) AND pilot.can_approve(target)
 AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at>now()+interval '6 days 23 hours'
 $$;
CREATE FUNCTION pilot.confirm_email_delivery(provider text,state text) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF state NOT IN ('delivered','bounced') THEN RETURN false; END IF;
 UPDATE pilot.invitation_delivery SET status=state,updated_at=now()
 WHERE provider_id=provider AND status IN ('accepted','delivered')
 AND (status<>'delivered' OR state='bounced');
 RETURN EXISTS(SELECT FROM pilot.invitation_delivery WHERE provider_id=provider);
END $$;
REVOKE ALL ON FUNCTION pilot.confirm_email_delivery(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.confirm_email_delivery(text,text) TO marketpilot_app;
REVOKE EXECUTE ON FUNCTION pilot.update_email_delivery(text,text) FROM marketpilot_app;
COMMIT;
