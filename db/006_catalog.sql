BEGIN;
CREATE TABLE pilot.categories (
 company_id uuid REFERENCES pilot.companies, id uuid DEFAULT gen_random_uuid(), name text NOT NULL, parent_id uuid,
 PRIMARY KEY(company_id,id), UNIQUE NULLS NOT DISTINCT(company_id,parent_id,name),
 FOREIGN KEY(company_id,parent_id) REFERENCES pilot.categories(company_id,id)
);
CREATE TABLE pilot.suppliers (
 company_id uuid REFERENCES pilot.companies,id uuid DEFAULT gen_random_uuid(),name text NOT NULL,email text NOT NULL,
 PRIMARY KEY(company_id,id),UNIQUE(company_id,name)
);
ALTER TABLE pilot.products ADD COLUMN category_id uuid, ADD COLUMN supplier_id uuid, ADD COLUMN barcode text,
 ADD COLUMN description text NOT NULL DEFAULT '', ADD COLUMN low_stock integer NOT NULL DEFAULT 5 CHECK(low_stock>=0),
 ADD COLUMN cost_minor integer CHECK(cost_minor>=0), ADD COLUMN media jsonb NOT NULL DEFAULT '[]',
 ADD FOREIGN KEY(company_id,category_id) REFERENCES pilot.categories(company_id,id),
 ADD FOREIGN KEY(company_id,supplier_id) REFERENCES pilot.suppliers(company_id,id),
 ADD UNIQUE(company_id,barcode);
CREATE TABLE pilot.variants (
 company_id uuid, id uuid DEFAULT gen_random_uuid(), product_id uuid NOT NULL, sku text NOT NULL, barcode text,
 attributes jsonb NOT NULL, quantity integer NOT NULL CHECK(quantity>=0),
 PRIMARY KEY(company_id,id),UNIQUE(company_id,sku),UNIQUE(company_id,barcode),
 FOREIGN KEY(company_id,product_id) REFERENCES pilot.products(company_id,id)
);
CREATE TABLE pilot.purchases (
 company_id uuid,id uuid DEFAULT gen_random_uuid(),supplier_id uuid NOT NULL,product_id uuid NOT NULL,
 quantity integer NOT NULL CHECK(quantity>0),cost_minor integer NOT NULL CHECK(cost_minor>=0),
 recorded_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(company_id,id),
 FOREIGN KEY(company_id,supplier_id) REFERENCES pilot.suppliers(company_id,id),
 FOREIGN KEY(company_id,product_id) REFERENCES pilot.products(company_id,id)
);
CREATE TABLE pilot.stock_movements (
 company_id uuid,id bigint GENERATED ALWAYS AS IDENTITY,product_id uuid NOT NULL,variant_id uuid,
 actor uuid REFERENCES pilot.users,previous integer NOT NULL,quantity integer NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(company_id,id),
 FOREIGN KEY(company_id,product_id) REFERENCES pilot.products(company_id,id),
 FOREIGN KEY(company_id,variant_id) REFERENCES pilot.variants(company_id,id)
);
CREATE INDEX ON pilot.stock_movements(company_id,product_id,id DESC);
DO $$
DECLARE tab text;
BEGIN
 FOREACH tab IN ARRAY ARRAY['categories','suppliers','variants','purchases','stock_movements'] LOOP
  EXECUTE format('ALTER TABLE pilot.%I ENABLE ROW LEVEL SECURITY',tab);
  EXECUTE format('CREATE POLICY read_scope ON pilot.%I FOR SELECT TO marketpilot_app USING (%s(company_id))',tab,
   CASE WHEN tab IN ('suppliers','purchases') THEN 'pilot.can_edit' ELSE 'pilot.can_read' END);
  EXECUTE format('GRANT SELECT ON pilot.%I TO marketpilot_app',tab);
  IF tab<>'stock_movements' THEN
   EXECUTE format('CREATE POLICY write_scope ON pilot.%I FOR INSERT TO marketpilot_app WITH CHECK (pilot.can_edit(company_id))',tab);
   EXECUTE format('GRANT INSERT ON pilot.%I TO marketpilot_app',tab);
  END IF;
 END LOOP;
END $$;
GRANT UPDATE(category_id,supplier_id,barcode,description,low_stock,cost_minor,media) ON pilot.products TO marketpilot_app;
CREATE FUNCTION pilot.record_stock() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE previous integer:=0; product uuid; variant uuid;
BEGIN
 IF TG_OP='UPDATE' THEN previous:=OLD.quantity; END IF;
 IF previous=NEW.quantity THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='variants' THEN product:=NEW.product_id; variant:=NEW.id; ELSE product:=NEW.id; END IF;
 INSERT INTO pilot.stock_movements(company_id,product_id,variant_id,actor,previous,quantity)
 VALUES(NEW.company_id,product,variant,pilot.actor_id(),previous,NEW.quantity);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pilot.record_stock() FROM PUBLIC;
CREATE TRIGGER track_product_stock AFTER INSERT OR UPDATE OF quantity ON pilot.products FOR EACH ROW EXECUTE FUNCTION pilot.record_stock();
CREATE TRIGGER track_variant_stock AFTER INSERT OR UPDATE OF quantity ON pilot.variants FOR EACH ROW EXECUTE FUNCTION pilot.record_stock();
CREATE POLICY variant_update ON pilot.variants FOR UPDATE TO marketpilot_app USING(pilot.can_edit(company_id)) WITH CHECK(pilot.can_edit(company_id));
GRANT UPDATE(quantity) ON pilot.variants TO marketpilot_app;
COMMIT;
