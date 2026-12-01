BEGIN;
CREATE SCHEMA pilot;
REVOKE ALL ON SCHEMA pilot FROM PUBLIC;
GRANT USAGE ON SCHEMA pilot TO marketpilot_app;
SET LOCAL search_path = pilot, pg_catalog;
CREATE TABLE users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE NOT NULL,
 password_hash text NOT NULL, super_admin boolean NOT NULL DEFAULT false
);
CREATE TABLE sessions (
 digest text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 expires_at timestamptz NOT NULL
);
CREATE INDEX ON sessions (expires_at);
CREATE TYPE company_role AS ENUM ('company_admin','marketing_manager','customer_support','ads_manager','sales_staff','analyst');
CREATE TABLE companies (
 id uuid PRIMARY KEY, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 industry text NOT NULL, country text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE memberships (
 company_id uuid REFERENCES companies ON DELETE CASCADE, user_id uuid REFERENCES users ON DELETE CASCADE,
 role company_role NOT NULL, PRIMARY KEY (company_id,user_id)
);
CREATE INDEX ON memberships (user_id,company_id);
CREATE TABLE brands (
 company_id uuid REFERENCES companies ON DELETE CASCADE, id uuid DEFAULT gen_random_uuid(),
 name text NOT NULL, voice text NOT NULL, PRIMARY KEY(company_id,id), UNIQUE(company_id,name)
);
CREATE TABLE products (
 company_id uuid, id uuid DEFAULT gen_random_uuid(), brand_id uuid NOT NULL, sku text NOT NULL,
 name text NOT NULL, price_minor integer NOT NULL CHECK(price_minor >= 0),
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 quantity integer NOT NULL CHECK(quantity >= 0),
 PRIMARY KEY(company_id,id), UNIQUE(company_id,sku),
 FOREIGN KEY(company_id,brand_id) REFERENCES brands(company_id,id)
);
CREATE INDEX ON products (company_id,brand_id);
CREATE TABLE audit (
 company_id uuid NOT NULL REFERENCES companies, id bigint GENERATED ALWAYS AS IDENTITY,
 actor uuid NOT NULL REFERENCES users, action text NOT NULL, subject uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(company_id,id)
);
CREATE FUNCTION actor_id() RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog
 AS $$ SELECT nullif(current_setting('pilot.actor',true),'')::uuid $$;
CREATE FUNCTION is_super() RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog
 AS $$ SELECT EXISTS(SELECT FROM pilot.users WHERE id=pilot.actor_id() AND super_admin) $$;
CREATE FUNCTION can_read(target uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog
 AS $$ SELECT pilot.is_super() OR EXISTS(SELECT FROM pilot.memberships WHERE company_id=target AND user_id=pilot.actor_id()) $$;
CREATE FUNCTION can_edit(target uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog
 AS $$ SELECT pilot.is_super() OR EXISTS(SELECT FROM pilot.memberships WHERE company_id=target AND user_id=pilot.actor_id() AND role IN ('company_admin','marketing_manager')) $$;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_memberships ON memberships FOR SELECT TO marketpilot_app USING (user_id=(SELECT pilot.actor_id()) OR (SELECT pilot.is_super()));
ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
CREATE POLICY company_read ON companies FOR SELECT TO marketpilot_app USING (pilot.can_read(id));
ALTER TABLE brands ENABLE ROW LEVEL SECURITY;
CREATE POLICY brand_read ON brands FOR SELECT TO marketpilot_app USING (pilot.can_read(company_id));
CREATE POLICY brand_create ON brands FOR INSERT TO marketpilot_app WITH CHECK (pilot.can_edit(company_id));
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
CREATE POLICY product_read ON products FOR SELECT TO marketpilot_app USING (pilot.can_read(company_id));
CREATE POLICY product_create ON products FOR INSERT TO marketpilot_app WITH CHECK (pilot.can_edit(company_id));
CREATE POLICY product_update ON products FOR UPDATE TO marketpilot_app USING (pilot.can_edit(company_id)) WITH CHECK (pilot.can_edit(company_id));
ALTER TABLE audit ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_read ON audit FOR SELECT TO marketpilot_app USING (pilot.can_edit(company_id));
CREATE POLICY audit_create ON audit FOR INSERT TO marketpilot_app WITH CHECK (pilot.can_edit(company_id) AND actor=(SELECT pilot.actor_id()));
CREATE FUNCTION onboard(company_name text, sector text, region text) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE company uuid := gen_random_uuid(); person uuid := pilot.actor_id();
BEGIN
 IF person IS NULL THEN RAISE EXCEPTION 'Missing actor'; END IF;
 INSERT INTO pilot.companies(id,name,industry,country) VALUES(company,company_name,sector,region);
 INSERT INTO pilot.memberships VALUES(company,person,'company_admin');
 INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(company,person,'company.created',company);
 RETURN company;
END $$;
REVOKE EXECUTE ON FUNCTION onboard(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION onboard(text,text,text) TO marketpilot_app;
GRANT SELECT ON users, sessions, companies, memberships, brands, products, audit TO marketpilot_app;
GRANT INSERT(email,password_hash) ON users TO marketpilot_app;
GRANT INSERT, DELETE ON sessions TO marketpilot_app;
GRANT INSERT ON brands, products, audit TO marketpilot_app;
GRANT UPDATE(quantity) ON products TO marketpilot_app;
COMMIT;
