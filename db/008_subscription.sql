BEGIN;
CREATE TABLE pilot.plans (
 id text PRIMARY KEY, label text NOT NULL, member_limit integer NOT NULL,
 daily_execution_limit integer NOT NULL, knowledge_bytes integer NOT NULL
);
INSERT INTO pilot.plans VALUES ('foundation','Foundation',20,100,52428800);
CREATE TABLE pilot.subscriptions (
 company_id uuid PRIMARY KEY REFERENCES pilot.companies, plan_id text NOT NULL REFERENCES pilot.plans,
 status text NOT NULL CHECK(status IN ('active','paused','cancelled')), renews_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO pilot.subscriptions(company_id,plan_id,status) SELECT id,'foundation','active' FROM pilot.companies;
CREATE TABLE pilot.billing_history (
 company_id uuid REFERENCES pilot.companies,id bigint GENERATED ALWAYS AS IDENTITY,
 event text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(company_id,id)
);
INSERT INTO pilot.billing_history(company_id,event) SELECT company_id,'Foundation provisioned (no charge)' FROM pilot.subscriptions;
ALTER TABLE pilot.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot.billing_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY subscription_read ON pilot.subscriptions FOR SELECT TO marketpilot_app USING(pilot.can_approve(company_id));
CREATE POLICY billing_read ON pilot.billing_history FOR SELECT TO marketpilot_app USING(pilot.can_approve(company_id));
GRANT SELECT ON pilot.subscriptions,pilot.plans,pilot.billing_history TO marketpilot_app;
CREATE FUNCTION pilot.provision_foundation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO pilot.subscriptions(company_id,plan_id,status) VALUES(NEW.id,'foundation','active');
 INSERT INTO pilot.billing_history(company_id,event) VALUES(NEW.id,'Foundation provisioned (no charge)');
 RETURN NEW;
END $$;
CREATE TRIGGER provision_foundation AFTER INSERT ON pilot.companies FOR EACH ROW EXECUTE FUNCTION pilot.provision_foundation();
CREATE FUNCTION pilot.enforce_plan() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE plan record; consumed bigint;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('plan:'||NEW.company_id::text,0));
 SELECT s.status,p.* INTO plan FROM pilot.subscriptions s JOIN pilot.plans p ON s.plan_id=p.id WHERE s.company_id=NEW.company_id;
 IF NOT FOUND OR plan.status<>'active' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='Company subscription is inactive'; END IF;
 IF TG_TABLE_NAME='memberships' THEN
  IF EXISTS(SELECT FROM pilot.memberships WHERE company_id=NEW.company_id AND user_id=NEW.user_id) THEN RETURN NEW; END IF;
  SELECT count(*) INTO consumed FROM pilot.memberships WHERE company_id=NEW.company_id;
  IF consumed>=plan.member_limit THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='Company member limit reached'; END IF;
 ELSIF TG_TABLE_NAME='knowledge_chunks' THEN
  SELECT coalesce(sum(octet_length(body)+1024),0) INTO consumed FROM pilot.knowledge_chunks WHERE company_id=NEW.company_id;
  IF consumed+octet_length(NEW.body)+1024>plan.knowledge_bytes THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='Company knowledge storage limit reached'; END IF;
 ELSE
  IF TG_TABLE_NAME='supervisor_runs' AND NEW.status='approval_required' THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='agent_runs' AND EXISTS(SELECT FROM pilot.agent_runs WHERE company_id=NEW.company_id AND id=NEW.id) THEN RETURN NEW; END IF;
  SELECT (SELECT count(*) FROM pilot.agent_runs WHERE company_id=NEW.company_id AND created_at>now()-interval '1 day')
   +(SELECT count(*) FROM pilot.supervisor_runs WHERE company_id=NEW.company_id AND created_at>now()-interval '1 day'
    AND NOT EXISTS(SELECT FROM pilot.approval_requests a WHERE (a.company_id,a.run_id)=(supervisor_runs.company_id,supervisor_runs.id) AND supervisor_runs.tokens=0))
   INTO consumed;
  IF consumed>=plan.daily_execution_limit THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='Company execution quota reached'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER membership_quota BEFORE INSERT ON pilot.memberships FOR EACH ROW EXECUTE FUNCTION pilot.enforce_plan();
CREATE TRIGGER knowledge_quota BEFORE INSERT ON pilot.knowledge_chunks FOR EACH ROW EXECUTE FUNCTION pilot.enforce_plan();
CREATE TRIGGER agent_quota BEFORE INSERT ON pilot.agent_runs FOR EACH ROW EXECUTE FUNCTION pilot.enforce_plan();
CREATE TRIGGER supervisor_quota BEFORE INSERT ON pilot.supervisor_runs FOR EACH ROW EXECUTE FUNCTION pilot.enforce_plan();
CREATE FUNCTION pilot.subscription_usage(target uuid) RETURNS TABLE(members bigint,executions bigint,knowledge_bytes bigint)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT (SELECT count(*) FROM pilot.memberships WHERE company_id=target),
 (SELECT count(*) FROM pilot.agent_runs WHERE company_id=target AND created_at>now()-interval '1 day')+
 (SELECT count(*) FROM pilot.supervisor_runs r WHERE company_id=target AND created_at>now()-interval '1 day'
  AND NOT EXISTS(SELECT FROM pilot.approval_requests a WHERE (a.company_id,a.run_id)=(r.company_id,r.id) AND r.tokens=0)),
 (SELECT coalesce(sum(octet_length(body)+1024),0) FROM pilot.knowledge_chunks WHERE company_id=target)
 WHERE pilot.can_approve(target)
 $$;
REVOKE ALL ON FUNCTION pilot.provision_foundation(),pilot.enforce_plan(),pilot.subscription_usage(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.subscription_usage(uuid) TO marketpilot_app;
COMMIT;
