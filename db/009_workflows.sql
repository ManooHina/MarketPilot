BEGIN;
CREATE TABLE pilot.workflows (
 company_id uuid REFERENCES pilot.companies,id uuid DEFAULT gen_random_uuid(),name text NOT NULL,path text NOT NULL,
 enabled boolean NOT NULL DEFAULT false,PRIMARY KEY(company_id,id),UNIQUE(company_id,path),
 CHECK(path ~ '^[A-Za-z0-9_-]{1,120}$')
);
CREATE TABLE pilot.workflow_executions (
 company_id uuid, id uuid,workflow_id uuid NOT NULL,run_id uuid,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','dispatching','accepted','completed','failed','uncertain')),
 error text,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,id),FOREIGN KEY(company_id,workflow_id) REFERENCES pilot.workflows(company_id,id),
 FOREIGN KEY(company_id,run_id) REFERENCES pilot.supervisor_runs(company_id,id)
);
CREATE INDEX ON pilot.workflow_executions(status,created_at);
ALTER TABLE pilot.workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot.workflow_executions ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflow_read ON pilot.workflows FOR SELECT TO marketpilot_app USING(pilot.can_edit(company_id));
CREATE POLICY workflow_write ON pilot.workflows FOR INSERT TO marketpilot_app WITH CHECK(pilot.can_approve(company_id));
CREATE POLICY workflow_update ON pilot.workflows FOR UPDATE TO marketpilot_app USING(pilot.can_approve(company_id));
CREATE POLICY execution_read ON pilot.workflow_executions FOR SELECT TO marketpilot_app USING(pilot.can_edit(company_id));
CREATE POLICY execution_queue ON pilot.workflow_executions FOR INSERT TO marketpilot_app WITH CHECK(pilot.can_approve(company_id) AND status='queued'
 AND EXISTS(SELECT FROM pilot.workflows w WHERE (w.company_id,w.id)=(workflow_executions.company_id,workflow_id) AND w.enabled)
 AND EXISTS(SELECT FROM pilot.supervisor_runs r JOIN pilot.supervisor_jobs j ON (r.company_id,r.id)=(j.company_id,j.run_id)
  WHERE (r.company_id,r.id)=(workflow_executions.company_id,run_id) AND r.action='draft' AND r.suggested_action IS NULL AND j.status='completed'));
GRANT SELECT,INSERT ON pilot.workflows,pilot.workflow_executions TO marketpilot_app;
GRANT UPDATE(enabled) ON pilot.workflows TO marketpilot_app;
CREATE FUNCTION pilot.claim_workflow() RETURNS TABLE(company uuid,execution uuid,path text,supervisor uuid)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE job record;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('pilot:workflow-dispatch',0)) THEN RETURN; END IF;
 UPDATE pilot.workflow_executions SET status='uncertain',error='Dispatch acknowledgement was not recorded',updated_at=now()
 WHERE status='dispatching' AND updated_at<now()-interval '45 seconds';
 UPDATE pilot.workflow_executions e SET status='failed',error='Workflow disabled before dispatch',updated_at=now()
 FROM pilot.workflows w WHERE (e.company_id,e.workflow_id)=(w.company_id,w.id) AND e.status='queued' AND NOT w.enabled;
 IF EXISTS(SELECT FROM pilot.workflow_executions WHERE status='dispatching') THEN RETURN; END IF;
 SELECT e.company_id,e.id,w.path,e.run_id INTO job FROM pilot.workflow_executions e JOIN pilot.workflows w
 ON (e.company_id,e.workflow_id)=(w.company_id,w.id) WHERE e.status='queued' AND w.enabled ORDER BY e.created_at LIMIT 1 FOR UPDATE OF e SKIP LOCKED;
 IF NOT FOUND THEN RETURN; END IF;
 UPDATE pilot.workflow_executions SET status='dispatching',updated_at=now() WHERE (company_id,id)=(job.company_id,job.id);
 RETURN QUERY SELECT job.company_id,job.id,job.path,job.run_id;
END $$;
CREATE FUNCTION pilot.finish_workflow(tenant uuid,execution uuid,state text,problem text) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF state IS NULL OR state NOT IN ('accepted','completed','failed','uncertain') THEN RETURN false; END IF;
 UPDATE pilot.workflow_executions SET status=state,error=left(problem,300),updated_at=now()
 WHERE (company_id,id)=(tenant,execution) AND
 (status='dispatching' OR (status IN ('accepted','uncertain') AND state IN ('completed','failed')));
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION pilot.claim_workflow(),pilot.finish_workflow(uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.claim_workflow(),pilot.finish_workflow(uuid,uuid,text,text) TO marketpilot_app;
COMMIT;
