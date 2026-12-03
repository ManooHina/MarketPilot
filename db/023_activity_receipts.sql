BEGIN;
CREATE POLICY callback_receipt_visibility ON pilot.workflow_callback_nonces FOR SELECT TO marketpilot_app
 USING(pilot.can_edit(company_id));
GRANT SELECT(company_id,execution_id,received_at) ON pilot.workflow_callback_nonces TO marketpilot_app;
COMMIT;
