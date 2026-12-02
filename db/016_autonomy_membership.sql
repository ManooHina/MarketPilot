BEGIN;
ALTER POLICY autonomy_insert ON pilot.business_autonomy WITH CHECK(actor=pilot.actor_id() AND EXISTS(
 SELECT FROM pilot.memberships WHERE company_id=business_autonomy.company_id AND user_id=pilot.actor_id()
 AND role IN ('company_owner','company_admin')));
ALTER POLICY autonomy_update ON pilot.business_autonomy USING(EXISTS(
 SELECT FROM pilot.memberships WHERE company_id=business_autonomy.company_id AND user_id=pilot.actor_id()
 AND role IN ('company_owner','company_admin'))) WITH CHECK(actor=pilot.actor_id() AND EXISTS(
 SELECT FROM pilot.memberships WHERE company_id=business_autonomy.company_id AND user_id=pilot.actor_id()
 AND role IN ('company_owner','company_admin')));
CREATE OR REPLACE FUNCTION pilot.cancel_business_event(target uuid,event uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM pilot.memberships WHERE company_id=target AND user_id=pilot.actor_id() AND role IN ('company_owner','company_admin')) THEN RETURN false; END IF;
 UPDATE pilot.business_events SET status='cancelled',finished_at=now() WHERE company_id=target AND id=event AND status='queued';
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(target,pilot.actor_id(),'autonomy.event_cancelled',event);
 RETURN true;
END $$;
COMMIT;
