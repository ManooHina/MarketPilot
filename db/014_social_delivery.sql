BEGIN;
CREATE TABLE pilot.social_deliveries (
 company_id uuid,post_id uuid,account_id uuid NOT NULL,run_id uuid NOT NULL,
 caption text NOT NULL,scheduled_for timestamptz NOT NULL, status text NOT NULL DEFAULT 'queued'
 CHECK(status IN ('queued','dispatching','published','failed','uncertain','cancelled')),
 provider_id text,error text,started_at timestamptz,updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(company_id,post_id),FOREIGN KEY(company_id,post_id) REFERENCES pilot.social_posts(company_id,id),
 FOREIGN KEY(company_id,account_id) REFERENCES pilot.channel_accounts(company_id,id),
 FOREIGN KEY(company_id,run_id) REFERENCES pilot.approval_requests(company_id,run_id)
);
CREATE INDEX ON pilot.social_deliveries(status,scheduled_for);
ALTER TABLE pilot.social_deliveries ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_delivery_read ON pilot.social_deliveries FOR SELECT TO marketpilot_app USING(pilot.can_edit(company_id));
GRANT SELECT ON pilot.social_deliveries TO marketpilot_app;
CREATE FUNCTION pilot.queue_social(target uuid,post uuid,review uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT pilot.can_approve(target) THEN RETURN false; END IF;
 INSERT INTO pilot.social_deliveries(company_id,post_id,account_id,run_id,caption,scheduled_for)
 SELECT p.company_id,p.id,p.account_id,a.run_id,p.caption,coalesce(p.scheduled_at,now())
 FROM pilot.social_posts p JOIN pilot.channel_accounts c ON (c.company_id,c.id)=(p.company_id,p.account_id)
 JOIN pilot.approval_requests a ON a.company_id=p.company_id AND a.run_id=review
 JOIN pilot.supervisor_runs r ON (r.company_id,r.id)=(a.company_id,a.run_id) AND r.task='Review social_posts '||p.id::text
 JOIN LATERAL (SELECT * FROM pilot.provider_checks v WHERE (v.company_id,v.account_id)=(c.company_id,c.id) ORDER BY v.id DESC LIMIT 1) v ON true
 WHERE (p.company_id,p.id)=(target,post) AND c.platform='facebook' AND a.action='publish' AND a.status='approved'
 AND v.state='connected' AND (v.expires_at IS NULL OR v.expires_at>now())
 AND v.scopes @> ARRAY['pages_manage_posts','pages_read_engagement','pages_show_list']
 AND length(trim(p.caption))>0 AND p.media='[]'::jsonb
 AND a.proposal::jsonb->>'id'=p.id::text AND a.proposal::jsonb->>'account_id'=p.account_id::text
 AND a.proposal::jsonb->>'caption'=p.caption AND a.proposal::jsonb->'media'=p.media
 AND ((a.proposal::jsonb->>'scheduled_at')::timestamptz IS NOT DISTINCT FROM p.scheduled_at)
 ON CONFLICT DO NOTHING;
 RETURN FOUND;
END $$;
CREATE FUNCTION pilot.claim_social() RETURNS TABLE(tenant uuid,post uuid,caption text,account_id uuid,external_id text)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item record;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('pilot:social-dispatch',0)) THEN RETURN; END IF;
 UPDATE pilot.social_deliveries SET status='uncertain',error='Worker stopped before recording a provider result',updated_at=now()
 WHERE status='dispatching' AND started_at<now()-interval '60 seconds';
 IF EXISTS(SELECT FROM pilot.social_deliveries WHERE status='dispatching') THEN RETURN; END IF;
 SELECT d.company_id,d.post_id,d.caption,d.account_id,c.external_id INTO item FROM pilot.social_deliveries d
 JOIN pilot.channel_accounts c ON (c.company_id,c.id)=(d.company_id,d.account_id)
 JOIN LATERAL(SELECT state,expires_at,scopes FROM pilot.provider_checks v WHERE (v.company_id,v.account_id)=(d.company_id,d.account_id) ORDER BY id DESC LIMIT 1) v ON true
 WHERE d.status='queued' AND d.scheduled_for<=now() AND v.state='connected' AND (v.expires_at IS NULL OR v.expires_at>now())
 AND v.scopes @> ARRAY['pages_manage_posts','pages_read_engagement','pages_show_list']
 ORDER BY d.scheduled_for LIMIT 1 FOR UPDATE OF d SKIP LOCKED;
 IF NOT FOUND THEN RETURN; END IF;
 UPDATE pilot.social_deliveries SET status='dispatching',started_at=now(),updated_at=now() WHERE (company_id,post_id)=(item.company_id,item.post_id);
 RETURN QUERY SELECT item.company_id,item.post_id,item.caption,item.account_id,item.external_id;
END $$;
CREATE FUNCTION pilot.finish_social(tenant uuid,post uuid,state text,remote text,problem text) RETURNS void
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 UPDATE pilot.social_deliveries SET status=state,provider_id=remote,error=left(problem,300),updated_at=now()
 WHERE (company_id,post_id)=(tenant,post) AND status='dispatching' AND state IN ('published','failed','uncertain')
 AND (state<>'published' OR remote IS NOT NULL)
 $$;
CREATE FUNCTION pilot.cancel_social(target uuid,post uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT pilot.can_approve(target) THEN RETURN false; END IF;
 UPDATE pilot.social_deliveries SET status='cancelled',updated_at=now() WHERE (company_id,post_id)=(target,post) AND status='queued';
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION pilot.queue_social(uuid,uuid,uuid),pilot.claim_social(),pilot.finish_social(uuid,uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.queue_social(uuid,uuid,uuid),pilot.claim_social(),pilot.finish_social(uuid,uuid,text,text,text) TO marketpilot_app;
REVOKE ALL ON FUNCTION pilot.cancel_social(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.cancel_social(uuid,uuid) TO marketpilot_app;
COMMIT;
