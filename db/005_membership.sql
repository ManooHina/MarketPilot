ALTER TYPE pilot.company_role ADD VALUE IF NOT EXISTS 'company_owner';
ALTER TYPE pilot.company_role ADD VALUE IF NOT EXISTS 'manager';
ALTER TYPE pilot.company_role ADD VALUE IF NOT EXISTS 'member';
BEGIN;
WITH owners AS (
 SELECT DISTINCT ON (m.company_id) m.company_id,m.user_id
 FROM pilot.memberships m LEFT JOIN pilot.audit a ON a.company_id=m.company_id AND a.actor=m.user_id AND a.action='company.created'
 WHERE m.role='company_admin' ORDER BY m.company_id,a.created_at NULLS LAST,m.user_id
)
UPDATE pilot.memberships m SET role='company_owner' FROM owners o WHERE (m.company_id,m.user_id)=(o.company_id,o.user_id);
CREATE UNIQUE INDEX company_single_owner ON pilot.memberships(company_id) WHERE role='company_owner';
CREATE OR REPLACE FUNCTION pilot.can_edit(target uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog
 AS $$ SELECT pilot.is_super() OR EXISTS(SELECT FROM pilot.memberships WHERE company_id=target AND user_id=pilot.actor_id() AND role IN ('company_owner','company_admin','manager','marketing_manager')) $$;
CREATE OR REPLACE FUNCTION pilot.can_approve(target uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog
 AS $$ SELECT pilot.is_super() OR EXISTS(SELECT FROM pilot.memberships WHERE company_id=target AND user_id=pilot.actor_id() AND role IN ('company_owner','company_admin')) $$;
CREATE OR REPLACE FUNCTION pilot.onboard(company_name text,sector text,region text) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE company uuid:=gen_random_uuid(); person uuid:=pilot.actor_id();
BEGIN
 IF person IS NULL THEN RAISE EXCEPTION 'Missing actor'; END IF;
 INSERT INTO pilot.companies(id,name,industry,country) VALUES(company,company_name,sector,region);
 INSERT INTO pilot.memberships VALUES(company,person,'company_owner');
 INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(company,person,'company.created',company);
 RETURN company;
END $$;
CREATE TABLE pilot.invitations (
 company_id uuid REFERENCES pilot.companies, id uuid DEFAULT gen_random_uuid(), email text NOT NULL,
 role pilot.company_role NOT NULL CHECK(role IN ('company_admin','manager','member')), digest text UNIQUE NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days',
 revoked_at timestamptz, accepted_at timestamptz, PRIMARY KEY(company_id,id)
);
ALTER TABLE pilot.invitations ENABLE ROW LEVEL SECURITY;
CREATE POLICY invitation_read ON pilot.invitations FOR SELECT TO marketpilot_app USING(pilot.can_approve(company_id));
GRANT SELECT(company_id,id,email,role,expires_at,revoked_at,accepted_at) ON pilot.invitations TO marketpilot_app;
CREATE FUNCTION pilot.team(target uuid) RETURNS TABLE(user_id uuid,email text,role pilot.company_role)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT m.user_id,u.email,m.role FROM pilot.memberships m JOIN pilot.users u ON u.id=m.user_id
 WHERE m.company_id=target AND pilot.can_approve(target) ORDER BY u.email
 $$;
CREATE FUNCTION pilot.invite(target uuid,address text,assigned pilot.company_role,secret text) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE invitation uuid;
BEGIN
 IF NOT pilot.can_approve(target) OR (assigned='company_admin' AND NOT (pilot.is_super() OR EXISTS(
  SELECT FROM pilot.memberships WHERE company_id=target AND user_id=pilot.actor_id() AND role='company_owner'))) THEN
  RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Insufficient team privileges';
 END IF;
 INSERT INTO pilot.invitations(company_id,email,role,digest) VALUES(target,address,assigned,secret) RETURNING id INTO invitation;
 INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(target,pilot.actor_id(),'team.invited',invitation);
 RETURN invitation;
END $$;
CREATE FUNCTION pilot.accept_invite(secret text) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE invitation pilot.invitations; person uuid:=pilot.actor_id();
BEGIN
 UPDATE pilot.invitations i SET accepted_at=now()
 WHERE i.digest=secret AND i.email=(SELECT u.email FROM pilot.users u WHERE u.id=person)
 AND i.revoked_at IS NULL AND i.accepted_at IS NULL AND i.expires_at>now() RETURNING i.* INTO invitation;
 IF NOT FOUND THEN RETURN NULL; END IF;
 INSERT INTO pilot.memberships VALUES(invitation.company_id,person,invitation.role) ON CONFLICT DO NOTHING;
 INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(invitation.company_id,person,'team.accepted',invitation.id);
 RETURN invitation.company_id;
END $$;
CREATE FUNCTION pilot.revoke_invite(target uuid,invitation uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT pilot.can_approve(target) THEN RETURN false; END IF;
 UPDATE pilot.invitations SET revoked_at=now() WHERE company_id=target AND id=invitation AND accepted_at IS NULL AND revoked_at IS NULL;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(target,pilot.actor_id(),'team.invitation_revoked',invitation);
 RETURN true;
END $$;
CREATE FUNCTION pilot.change_role(target uuid,person uuid,assigned pilot.company_role) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE old_role pilot.company_role; owner_access boolean;
BEGIN
 IF NOT pilot.can_approve(target) OR person=pilot.actor_id() THEN RETURN false; END IF;
 owner_access:=pilot.is_super() OR EXISTS(SELECT FROM pilot.memberships WHERE company_id=target AND user_id=pilot.actor_id() AND role='company_owner');
 SELECT role INTO old_role FROM pilot.memberships WHERE company_id=target AND user_id=person FOR UPDATE;
 IF NOT FOUND OR old_role='company_owner' OR ((old_role='company_admin' OR assigned='company_admin') AND NOT owner_access)
  OR (assigned IS NOT NULL AND assigned NOT IN ('company_admin','manager','member')) THEN RETURN false; END IF;
 IF assigned IS NULL THEN DELETE FROM pilot.memberships WHERE company_id=target AND user_id=person;
 ELSE UPDATE pilot.memberships SET role=assigned WHERE company_id=target AND user_id=person; END IF;
 INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(target,pilot.actor_id(),CASE WHEN assigned IS NULL THEN 'team.removed' ELSE 'team.role_changed' END,person);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION pilot.team(uuid),pilot.invite(uuid,text,pilot.company_role,text),pilot.accept_invite(text),pilot.revoke_invite(uuid,uuid),pilot.change_role(uuid,uuid,pilot.company_role) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.team(uuid),pilot.invite(uuid,text,pilot.company_role,text),pilot.accept_invite(text),pilot.revoke_invite(uuid,uuid),pilot.change_role(uuid,uuid,pilot.company_role) TO marketpilot_app;
COMMIT;
