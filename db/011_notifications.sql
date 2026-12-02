BEGIN;
CREATE TABLE pilot.notifications (
 company_id uuid NOT NULL, recipient uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('followup','customer_reply')), subject uuid NOT NULL, title text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), read_at timestamptz,
 PRIMARY KEY(company_id,id),UNIQUE(company_id,recipient,kind,subject),
 FOREIGN KEY(company_id,recipient) REFERENCES pilot.memberships(company_id,user_id) ON DELETE CASCADE
);
CREATE INDEX ON pilot.notifications(company_id,recipient,created_at DESC);
ALTER TABLE pilot.notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_notifications ON pilot.notifications FOR SELECT TO marketpilot_app
 USING(recipient=pilot.actor_id() AND pilot.can_read(company_id));
CREATE POLICY mark_notification ON pilot.notifications FOR UPDATE TO marketpilot_app
 USING(recipient=pilot.actor_id() AND pilot.can_read(company_id));
GRANT SELECT, UPDATE(read_at) ON pilot.notifications TO marketpilot_app;
CREATE INDEX due_followups ON pilot.followups(due_at,company_id,lead_id) WHERE completed_at IS NULL;
CREATE FUNCTION pilot.notify_followups() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 INSERT INTO pilot.notifications(company_id,recipient,kind,subject,title)
 SELECT f.company_id,l.assignee,'followup',f.id,f.title
 FROM pilot.followups f JOIN pilot.leads l ON (l.company_id,l.id)=(f.company_id,f.lead_id)
 WHERE f.completed_at IS NULL AND f.due_at<=now() AND l.assignee IS NOT NULL
 AND NOT EXISTS(SELECT FROM pilot.notifications n WHERE (n.company_id,n.recipient,n.kind,n.subject)=(f.company_id,l.assignee,'followup',f.id))
 ORDER BY f.due_at LIMIT 100 ON CONFLICT DO NOTHING
 $$;
CREATE FUNCTION pilot.notify_reply() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO pilot.notifications(company_id,recipient,kind,subject,title)
 SELECT NEW.company_id,c.assignee,'customer_reply',NEW.id,c.subject FROM pilot.conversations c
 WHERE (c.company_id,c.id)=(NEW.company_id,NEW.conversation_id) AND c.assignee IS NOT NULL ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER incoming_notification AFTER INSERT ON pilot.messages FOR EACH ROW WHEN (NEW.kind='incoming') EXECUTE FUNCTION pilot.notify_reply();
REVOKE ALL ON FUNCTION pilot.notify_followups(),pilot.notify_reply() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.notify_followups() TO marketpilot_app;
CREATE TABLE pilot.invitation_delivery (
 company_id uuid, invitation_id uuid, status text NOT NULL CHECK(status IN ('accepted','failed','uncertain','delivered','bounced')),
 provider_id text UNIQUE,error text,attempts integer NOT NULL DEFAULT 1, first_attempt timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,invitation_id), FOREIGN KEY(company_id,invitation_id) REFERENCES pilot.invitations(company_id,id)
);
ALTER TABLE pilot.invitation_delivery ENABLE ROW LEVEL SECURITY;
CREATE POLICY delivery_read ON pilot.invitation_delivery FOR SELECT TO marketpilot_app USING(pilot.can_approve(company_id));
CREATE POLICY delivery_insert ON pilot.invitation_delivery FOR INSERT TO marketpilot_app WITH CHECK(pilot.can_approve(company_id));
CREATE POLICY delivery_update ON pilot.invitation_delivery FOR UPDATE TO marketpilot_app USING(pilot.can_approve(company_id));
GRANT SELECT, INSERT ON pilot.invitation_delivery TO marketpilot_app;
GRANT UPDATE(status,provider_id,error,attempts,updated_at) ON pilot.invitation_delivery TO marketpilot_app;
CREATE FUNCTION pilot.invite_recipient(target uuid,invite uuid,secret text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT email FROM pilot.invitations WHERE (company_id,id,digest)=(target,invite,secret) AND pilot.can_approve(target)
 AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at>now()
 $$;
CREATE FUNCTION pilot.update_email_delivery(provider text,state text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 UPDATE pilot.invitation_delivery SET status=state,updated_at=now()
 WHERE provider_id=provider AND state IN ('delivered','bounced') AND status IN ('accepted','delivered')
 AND (status<>'delivered' OR state='bounced')
 $$;
REVOKE ALL ON FUNCTION pilot.invite_recipient(uuid,uuid,text),pilot.update_email_delivery(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.invite_recipient(uuid,uuid,text),pilot.update_email_delivery(text,text) TO marketpilot_app;
COMMIT;
