BEGIN;
-- Refresh catalog hashes for the operational inactive templates and accept a signed
-- callback that arrives while dispatch is still being recorded.

UPDATE pilot.workflow_definitions AS d SET template_sha256=v.template_sha256, updated_at=now()
FROM (VALUES
 ('customer_onboarding_notify',1,'7eab31618c6a3e5002aba48fa9c166d53f4b7f5392af608a663e168c517db0f8'),
 ('crm_lead_followup',1,'baccadb3690421043810c4044960f445ea83e84a216a2fceb0e4710a2dbf8654'),
 ('inventory_low_stock_alert',1,'f0e8d3a8850a89f5d319ff15fcb98c1afd1b64cb00f1d38a60c6e0fa24833f5b'),
 ('support_inbox_triage_assist',1,'f7d6d6acf38d5ec06025eb40133e152955a81b24d0abcffb32d6e7620a7c37a0'),
 ('marketing_campaign_report',1,'92ac7b6890c1824e64270365202918c2f3ca24e166c713c88d875438c160f276'),
 ('business_daily_report',1,'ae3e4e77faa2dc57849a5bb42a8051df33f61c5c5b15de0397512a0f2489da5f'),
 ('ops_signal_alert',1,'ad9367840e1c934c3d95517cd545747d11c29d9b5458ddfb8b82e974c4c361a5')
) AS v(slug,version,template_sha256)
WHERE (d.slug,d.version)=(v.slug,v.version);

CREATE OR REPLACE FUNCTION pilot.finish_workflow(
 tenant uuid, execution uuid, state text, problem text, result jsonb DEFAULT NULL,
 external_ref text DEFAULT NULL, requeue boolean DEFAULT false, nonce text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE row record; actor uuid; nonce_rows integer;
BEGIN
 IF state IS NULL OR state NOT IN ('accepted','completed','failed','uncertain') THEN RETURN false; END IF;
 SELECT * INTO row FROM pilot.workflow_executions e WHERE e.company_id=tenant AND e.id=execution FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF external_ref IS NOT NULL AND (length(external_ref)<1 OR length(external_ref)>120) THEN RETURN false; END IF;

 IF (row.status IN ('accepted','uncertain') AND state IN ('completed','failed'))
    OR (row.status='dispatching' AND state IN ('completed','failed') AND nonce IS NOT NULL) THEN
  IF nonce IS NULL OR nonce !~ '^[A-Za-z0-9_-]{16,128}$' THEN RETURN false; END IF;
  INSERT INTO pilot.workflow_callback_nonces(company_id,execution_id,nonce) VALUES(tenant,execution,nonce)
   ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS nonce_rows=ROW_COUNT;
  IF nonce_rows<>1 THEN RETURN false; END IF;
 ELSIF NOT (row.status='dispatching' AND state IN ('accepted','failed','uncertain')) THEN
  RETURN false;
 END IF;

 IF requeue AND state='failed' AND row.status='dispatching' AND row.attempt<row.max_attempts THEN
  UPDATE pilot.workflow_executions SET status='queued',error=left(problem,300),updated_at=now(),
   next_attempt_at=now()+make_interval(secs=>30*row.attempt)
   WHERE (company_id,id)=(tenant,execution);
  RETURN true;
 END IF;

 UPDATE pilot.workflow_executions SET status=state,error=left(problem,300),updated_at=now(),
  result_json=coalesce(finish_workflow.result,result_json),
  external_ref=coalesce(finish_workflow.external_ref,pilot.workflow_executions.external_ref),
  dispatch_timeout_at=CASE WHEN state='accepted' THEN now()+make_interval(secs=>timeout_seconds) ELSE dispatch_timeout_at END
  WHERE (company_id,id)=(tenant,execution);
 SELECT coalesce(pilot.actor_id(),a.actor,r.actor) INTO actor
  FROM pilot.workflow_executions e
  LEFT JOIN pilot.business_autonomy a ON a.company_id=e.company_id
  LEFT JOIN pilot.supervisor_runs r ON (r.company_id,r.id)=(e.company_id,e.run_id)
  WHERE (e.company_id,e.id)=(tenant,execution);
 IF actor IS NOT NULL THEN
  INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(tenant,actor,
   CASE state WHEN 'accepted' THEN 'workflow.dispatched' WHEN 'uncertain' THEN 'workflow.uncertain' ELSE 'workflow.callback' END,
   execution);
 END IF;
 RETURN true;
END $$;

COMMIT;
