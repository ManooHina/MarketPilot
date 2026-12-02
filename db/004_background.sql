BEGIN;
ALTER TABLE pilot.knowledge_sources ADD COLUMN file_name text, ADD COLUMN file_type text, ADD COLUMN file_bytes integer;
CREATE TABLE pilot.supervisor_jobs (
 company_id uuid NOT NULL, run_id uuid NOT NULL,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','failed','cancelled','awaiting_approval')),
 attempts integer NOT NULL DEFAULT 0, current_stage text, current_step integer,
 error text, outcome text CHECK(outcome IN ('confirmed','uncertain')),
 lease uuid, leased_until timestamptz, queued_at timestamptz NOT NULL DEFAULT now(),
 started_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
 PRIMARY KEY(company_id,run_id), FOREIGN KEY(company_id,run_id) REFERENCES pilot.supervisor_runs(company_id,id)
);
CREATE INDEX supervisor_jobs_dispatch ON pilot.supervisor_jobs(status,queued_at);
CREATE TABLE pilot.provider_operations (
 company_id uuid NOT NULL, run_id uuid NOT NULL, operation_key uuid NOT NULL,
 provider text NOT NULL DEFAULT 'openai', stage text NOT NULL, step integer,
 status text NOT NULL CHECK(status IN ('dispatched','completed','failed','uncertain')),
 started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, error text,
 PRIMARY KEY(company_id,run_id,operation_key),
 FOREIGN KEY(company_id,run_id) REFERENCES pilot.supervisor_jobs(company_id,run_id)
);
ALTER TABLE pilot.supervisor_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot.provider_operations ENABLE ROW LEVEL SECURITY;
CREATE POLICY jobs_read ON pilot.supervisor_jobs FOR SELECT TO marketpilot_app USING(pilot.can_edit(company_id));
CREATE POLICY ops_read ON pilot.provider_operations FOR SELECT TO marketpilot_app USING(pilot.can_edit(company_id));
CREATE POLICY jobs_update ON pilot.supervisor_jobs FOR UPDATE TO marketpilot_app
 USING(pilot.can_edit(company_id) AND EXISTS(SELECT FROM pilot.supervisor_runs r WHERE (r.company_id,r.id)=(supervisor_jobs.company_id,run_id) AND r.actor=pilot.actor_id()));
CREATE POLICY ops_update ON pilot.provider_operations FOR UPDATE TO marketpilot_app
 USING(pilot.can_edit(company_id) AND EXISTS(SELECT FROM pilot.supervisor_runs r WHERE (r.company_id,r.id)=(provider_operations.company_id,run_id) AND r.actor=pilot.actor_id()));
GRANT SELECT ON pilot.supervisor_jobs,pilot.provider_operations TO marketpilot_app;
GRANT UPDATE(status,error,outcome,lease,leased_until,updated_at,finished_at) ON pilot.supervisor_jobs TO marketpilot_app;
GRANT UPDATE(status,error,finished_at) ON pilot.provider_operations TO marketpilot_app;

INSERT INTO pilot.supervisor_jobs(company_id,run_id,status,error,finished_at)
SELECT r.company_id,r.id,CASE
 WHEN a.status='approved' OR r.status='completed' THEN 'completed'
 WHEN a.status IN ('rejected','changes_requested') THEN 'cancelled'
 WHEN r.status='approval_required' THEN 'awaiting_approval'
 WHEN r.status='failed' THEN 'failed' ELSE 'queued' END,r.error,
 CASE WHEN r.status IN ('completed','failed') OR a.status IN ('approved','rejected','changes_requested') THEN r.updated_at END
FROM pilot.supervisor_runs r LEFT JOIN pilot.approval_requests a ON (a.company_id,a.run_id)=(r.company_id,r.id);

CREATE FUNCTION pilot.enqueue_supervisor() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO pilot.supervisor_jobs(company_id,run_id) VALUES(NEW.company_id,NEW.id);
 RETURN NEW;
END $$;
CREATE TRIGGER enqueue_supervisor AFTER INSERT ON pilot.supervisor_runs FOR EACH ROW EXECUTE FUNCTION pilot.enqueue_supervisor();

CREATE FUNCTION pilot.resolve_supervisor_review() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 UPDATE pilot.supervisor_jobs SET status=CASE WHEN NEW.status='approved' THEN 'completed' ELSE 'cancelled' END,
  outcome='confirmed',updated_at=now(),finished_at=now()
 WHERE (company_id,run_id)=(NEW.company_id,NEW.run_id) AND status='awaiting_approval';
 RETURN NEW;
END $$;
CREATE TRIGGER resolve_supervisor_review AFTER UPDATE OF status ON pilot.approval_requests
 FOR EACH ROW WHEN (OLD.status='pending' AND NEW.status<>'pending') EXECUTE FUNCTION pilot.resolve_supervisor_review();

CREATE FUNCTION pilot.claim_supervisor() RETURNS TABLE(tenant uuid,run uuid,submitter uuid,operation uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item record; claim uuid;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('pilot:supervisor-dispatch',0)) THEN RETURN; END IF;
 FOR item IN SELECT j.company_id,j.run_id,j.lease FROM pilot.supervisor_jobs j
  WHERE j.status='running' AND j.leased_until<=clock_timestamp() FOR UPDATE SKIP LOCKED
 LOOP
  UPDATE pilot.provider_operations SET status='uncertain',finished_at=now(),error='Worker stopped before confirming the provider outcome'
   WHERE (company_id,run_id,operation_key)=(item.company_id,item.run_id,item.lease) AND status='dispatched';
  IF FOUND THEN
   UPDATE pilot.supervisor_jobs SET status='failed',outcome='uncertain',error='Provider outcome uncertain after worker interruption',
    finished_at=now(),updated_at=now(),lease=NULL,leased_until=NULL WHERE (company_id,run_id)=(item.company_id,item.run_id);
  ELSE
   UPDATE pilot.supervisor_jobs SET status='queued',updated_at=now(),lease=NULL,leased_until=NULL
    WHERE (company_id,run_id)=(item.company_id,item.run_id);
  END IF;
 END LOOP;
 IF (SELECT count(*) FROM pilot.supervisor_jobs WHERE status='running')>=2 THEN RETURN; END IF;
 SELECT j.company_id,j.run_id,r.actor,r.status,
  (SELECT min(s.position) FROM pilot.supervisor_steps s WHERE (s.company_id,s.run_id)=(j.company_id,j.run_id) AND s.status='pending') AS step
 INTO item FROM pilot.supervisor_jobs j JOIN pilot.supervisor_runs r ON (r.company_id,r.id)=(j.company_id,j.run_id)
 WHERE j.status='queued' AND NOT EXISTS(SELECT FROM pilot.supervisor_jobs active WHERE active.company_id=j.company_id AND active.status='running')
 ORDER BY j.updated_at,j.queued_at,j.run_id LIMIT 1 FOR UPDATE OF j SKIP LOCKED;
 IF NOT FOUND THEN RETURN; END IF;
 claim:=gen_random_uuid();
 UPDATE pilot.supervisor_jobs SET status='running',lease=claim,leased_until=clock_timestamp()+interval '90 seconds',
  current_stage=item.status,current_step=item.step,attempts=attempts+1,started_at=coalesce(started_at,now()),updated_at=now()
  WHERE (company_id,run_id)=(item.company_id,item.run_id);
 INSERT INTO pilot.provider_operations(company_id,run_id,operation_key,stage,step,status)
 VALUES(item.company_id,item.run_id,claim,item.status,item.step,'dispatched');
 RETURN QUERY SELECT item.company_id,item.run_id,item.actor,claim;
END $$;
REVOKE ALL ON FUNCTION pilot.claim_supervisor(),pilot.enqueue_supervisor(),pilot.resolve_supervisor_review() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.claim_supervisor() TO marketpilot_app;
COMMIT;
