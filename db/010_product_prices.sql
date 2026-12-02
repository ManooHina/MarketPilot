BEGIN;
DROP POLICY manage_agent_settings ON pilot.agent_settings;
CREATE POLICY agent_settings_read ON pilot.agent_settings FOR SELECT TO marketpilot_app USING(pilot.can_edit(company_id));
CREATE POLICY agent_settings_insert ON pilot.agent_settings FOR INSERT TO marketpilot_app WITH CHECK(pilot.can_approve(company_id));
CREATE POLICY agent_settings_update ON pilot.agent_settings FOR UPDATE TO marketpilot_app USING(pilot.can_approve(company_id)) WITH CHECK(pilot.can_approve(company_id));
GRANT UPDATE(name,sku,brand_id) ON pilot.products TO marketpilot_app;
CREATE TABLE pilot.price_proposals (
 company_id uuid,run_id uuid,product_id uuid NOT NULL,previous_price integer NOT NULL,new_price integer NOT NULL CHECK(new_price>=0),
 PRIMARY KEY(company_id,run_id),FOREIGN KEY(company_id,run_id) REFERENCES pilot.supervisor_runs(company_id,id),
 FOREIGN KEY(company_id,product_id) REFERENCES pilot.products(company_id,id)
);
ALTER TABLE pilot.price_proposals ENABLE ROW LEVEL SECURITY;
CREATE POLICY price_read ON pilot.price_proposals FOR SELECT TO marketpilot_app USING(pilot.can_edit(company_id));
CREATE POLICY price_request ON pilot.price_proposals FOR INSERT TO marketpilot_app WITH CHECK(pilot.can_edit(company_id)
 AND EXISTS(SELECT FROM pilot.supervisor_runs r WHERE (r.company_id,r.id)=(price_proposals.company_id,run_id) AND r.actor=pilot.actor_id() AND r.action='product_price'));
GRANT SELECT,INSERT ON pilot.price_proposals TO marketpilot_app;
CREATE FUNCTION pilot.apply_product_price() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE proposal pilot.price_proposals;
BEGIN
 SELECT * INTO proposal FROM pilot.price_proposals WHERE (company_id,run_id)=(NEW.company_id,NEW.run_id);
 IF NOT FOUND THEN RETURN NEW; END IF;
 UPDATE pilot.products SET price_minor=proposal.new_price
 WHERE (company_id,id,price_minor)=(proposal.company_id,proposal.product_id,proposal.previous_price);
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='Company product price changed since this proposal'; END IF;
 INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(NEW.company_id,NEW.decided_by,'product.price_approved',proposal.product_id);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pilot.apply_product_price() FROM PUBLIC;
CREATE TRIGGER apply_product_price AFTER UPDATE OF status ON pilot.approval_requests
 FOR EACH ROW WHEN (OLD.status='pending' AND NEW.status='approved' AND NEW.action='product_price') EXECUTE FUNCTION pilot.apply_product_price();
COMMIT;
