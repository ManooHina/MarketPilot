BEGIN;
CREATE TABLE pilot.business_autonomy (
 company_id uuid PRIMARY KEY REFERENCES pilot.companies, actor uuid NOT NULL REFERENCES pilot.users,
 enabled boolean NOT NULL DEFAULT false, objective text NOT NULL CHECK(length(objective) BETWEEN 1 AND 1000),
 daily_limit integer NOT NULL CHECK(daily_limit BETWEEN 1 AND 25), stock_target integer NOT NULL CHECK(stock_target BETWEEN 0 AND 10000),
 model_reviews boolean NOT NULL DEFAULT false, auto_followups boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pilot.business_events (
 company_id uuid NOT NULL REFERENCES pilot.business_autonomy,id uuid NOT NULL DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('customer_created','lead_created','incoming_message','low_stock','daily_review')),
 subject uuid,event_key text NOT NULL, priority smallint NOT NULL CHECK(priority BETWEEN 1 AND 5),
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','completed','cancelled')),
 created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
 PRIMARY KEY(company_id,id),UNIQUE(company_id,event_key)
);
CREATE INDEX business_events_queue ON pilot.business_events(status,priority DESC,created_at,company_id);
CREATE TABLE pilot.business_decisions (
 company_id uuid NOT NULL,event_id uuid NOT NULL,actor uuid NOT NULL REFERENCES pilot.users,
 objective text NOT NULL, action text NOT NULL, policy text NOT NULL CHECK(policy IN ('automatic','limited','approval_required','forbidden')),
 reason text NOT NULL, result jsonb NOT NULL, supervisor_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(company_id,event_id),
 FOREIGN KEY(company_id,event_id) REFERENCES pilot.business_events(company_id,id),
 FOREIGN KEY(company_id,supervisor_id) REFERENCES pilot.supervisor_runs(company_id,id)
);
CREATE INDEX business_decisions_recent ON pilot.business_decisions(company_id,created_at DESC);
CREATE UNIQUE INDEX business_decisions_supervisor ON pilot.business_decisions(company_id,supervisor_id) WHERE supervisor_id IS NOT NULL;
ALTER TABLE pilot.business_autonomy ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot.business_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot.business_decisions ENABLE ROW LEVEL SECURITY;
CREATE POLICY autonomy_read ON pilot.business_autonomy FOR SELECT TO marketpilot_app
 USING(pilot.can_edit(company_id) AND EXISTS(SELECT FROM pilot.memberships WHERE company_id=business_autonomy.company_id AND user_id=pilot.actor_id()));
CREATE POLICY autonomy_insert ON pilot.business_autonomy FOR INSERT TO marketpilot_app
 WITH CHECK(pilot.can_approve(company_id) AND actor=pilot.actor_id() AND EXISTS(SELECT FROM pilot.memberships WHERE company_id=business_autonomy.company_id AND user_id=pilot.actor_id()));
CREATE POLICY autonomy_update ON pilot.business_autonomy FOR UPDATE TO marketpilot_app
 USING(pilot.can_approve(company_id)) WITH CHECK(pilot.can_approve(company_id) AND actor=pilot.actor_id()
 AND EXISTS(SELECT FROM pilot.memberships WHERE company_id=business_autonomy.company_id AND user_id=pilot.actor_id()));
CREATE POLICY events_read ON pilot.business_events FOR SELECT TO marketpilot_app
 USING(EXISTS(SELECT FROM pilot.business_autonomy a WHERE a.company_id=business_events.company_id));
CREATE POLICY decisions_read ON pilot.business_decisions FOR SELECT TO marketpilot_app
 USING(EXISTS(SELECT FROM pilot.business_autonomy a WHERE a.company_id=business_decisions.company_id));
GRANT SELECT ON pilot.business_autonomy,pilot.business_events,pilot.business_decisions TO marketpilot_app;
GRANT INSERT ON pilot.business_autonomy TO marketpilot_app;
GRANT UPDATE(actor,enabled,objective,daily_limit,stock_target,model_reviews,auto_followups,updated_at) ON pilot.business_autonomy TO marketpilot_app;

CREATE FUNCTION pilot.capture_business_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE event_kind text; event_key text; importance smallint;
BEGIN
 IF NOT EXISTS(SELECT FROM pilot.business_autonomy WHERE company_id=NEW.company_id) THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='products' THEN
  IF NEW.quantity>NEW.low_stock THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND ((OLD.quantity=0 AND NEW.quantity=0) OR (OLD.quantity>0 AND OLD.quantity<=OLD.low_stock AND NEW.quantity>0)) THEN RETURN NEW; END IF;
  event_kind:='low_stock'; importance:=CASE WHEN NEW.quantity=0 THEN 5 ELSE 4 END;
  event_key:='stock:'||NEW.id||':'||gen_random_uuid();
 ELSIF TG_TABLE_NAME='customers' THEN event_kind:='customer_created'; importance:=1;
 ELSIF TG_TABLE_NAME='leads' THEN event_kind:='lead_created'; importance:=2;
 ELSE event_kind:='incoming_message'; importance:=3;
 END IF;
 INSERT INTO pilot.business_events(company_id,kind,subject,event_key,priority)
 VALUES(NEW.company_id,event_kind,NEW.id,coalesce(event_key,event_kind||':'||NEW.id),importance) ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER events_products AFTER INSERT OR UPDATE OF quantity,low_stock ON pilot.products FOR EACH ROW EXECUTE FUNCTION pilot.capture_business_event();
CREATE TRIGGER events_customers AFTER INSERT ON pilot.customers FOR EACH ROW EXECUTE FUNCTION pilot.capture_business_event();
CREATE TRIGGER events_leads AFTER INSERT ON pilot.leads FOR EACH ROW EXECUTE FUNCTION pilot.capture_business_event();
CREATE TRIGGER events_messages AFTER INSERT ON pilot.messages FOR EACH ROW WHEN (NEW.kind='incoming') EXECUTE FUNCTION pilot.capture_business_event();

CREATE FUNCTION pilot.cancel_business_event(target uuid,event uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT pilot.can_approve(target) OR NOT EXISTS(SELECT FROM pilot.memberships WHERE company_id=target AND user_id=pilot.actor_id()) THEN RETURN false; END IF;
 UPDATE pilot.business_events SET status='cancelled',finished_at=now() WHERE company_id=target AND id=event AND status='queued';
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(target,pilot.actor_id(),'autonomy.event_cancelled',event);
 RETURN true;
END $$;

CREATE FUNCTION pilot.run_business_cycle(allow_model boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item record; summary jsonb; recommendation text; rationale text; verdict text:='automatic'; job uuid; followup uuid;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('pilot:business-cycle',0)) THEN RETURN false; END IF;
 INSERT INTO pilot.business_events(company_id,kind,event_key,priority)
 SELECT a.company_id,'daily_review','daily:'||(now() AT TIME ZONE 'UTC')::date,2 FROM pilot.business_autonomy a
 JOIN pilot.memberships m ON (m.company_id,m.user_id)=(a.company_id,a.actor)
 JOIN pilot.subscriptions s ON s.company_id=a.company_id AND s.status='active'
 WHERE a.enabled AND m.role IN ('company_owner','company_admin')
 AND NOT EXISTS(SELECT FROM pilot.business_events e WHERE e.company_id=a.company_id AND e.event_key='daily:'||(now() AT TIME ZONE 'UTC')::date)
 ORDER BY a.updated_at LIMIT 100 ON CONFLICT DO NOTHING;
 SELECT e.*,a.actor,a.objective,a.stock_target,a.model_reviews,a.auto_followups INTO item FROM pilot.business_events e
 JOIN pilot.business_autonomy a ON a.company_id=e.company_id
 JOIN pilot.memberships m ON (m.company_id,m.user_id)=(a.company_id,a.actor)
 JOIN pilot.subscriptions s ON s.company_id=a.company_id AND s.status='active'
 WHERE e.status='queued' AND a.enabled AND m.role IN ('company_owner','company_admin')
 AND (SELECT count(*) FROM pilot.business_decisions d WHERE d.company_id=e.company_id AND d.created_at>=date_trunc('day',now(),'UTC'))<a.daily_limit
 ORDER BY e.priority DESC,e.created_at,e.id LIMIT 1 FOR UPDATE OF e,a SKIP LOCKED;
 IF NOT FOUND THEN RETURN false; END IF;

 IF item.kind='low_stock' THEN
  SELECT jsonb_build_object('sku',sku,'quantity',quantity,'threshold',low_stock,'recommended_reorder',
   CASE WHEN quantity<=low_stock THEN greatest(0,greatest(low_stock,item.stock_target)-quantity) ELSE 0 END)
  INTO summary FROM pilot.products WHERE (company_id,id)=(item.company_id,item.subject);
  recommendation:='inventory_check'; rationale:='Rechecked persisted stock and evaluated the company target.';
 ELSIF item.kind='lead_created' THEN
  SELECT jsonb_build_object('stage',stage,'assigned',assignee IS NOT NULL) INTO summary
   FROM pilot.leads WHERE (company_id,id)=(item.company_id,item.subject);
  recommendation:='lead_triage'; rationale:='Evaluated the current lead stage and assignment for internal follow-up.';
  IF item.auto_followups AND summary->>'stage'='new' AND (summary->>'assigned')::boolean THEN
   INSERT INTO pilot.followups(company_id,lead_id,title,due_at)
   SELECT item.company_id,item.subject,'Review new lead',now()+interval '1 day'
   WHERE NOT EXISTS(SELECT FROM pilot.followups WHERE company_id=item.company_id AND lead_id=item.subject AND completed_at IS NULL)
   RETURNING id INTO followup;
   IF followup IS NOT NULL THEN
    summary:=summary||jsonb_build_object('followup_id',followup);
    rationale:='Created an internal task for the assigned lead under the company follow-up policy.';
    verdict:='limited';
   END IF;
  END IF;
 ELSIF item.kind='incoming_message' THEN
  SELECT jsonb_build_object('conversation_status',c.status,'priority',c.priority,'assigned',c.assignee IS NOT NULL) INTO summary
   FROM pilot.messages m JOIN pilot.conversations c ON (c.company_id,c.id)=(m.company_id,m.conversation_id)
   WHERE (m.company_id,m.id)=(item.company_id,item.subject);
  recommendation:='inbox_triage'; rationale:='Checked conversation priority and assignment without sending a reply.';
 ELSIF item.kind='customer_created' THEN
  SELECT jsonb_build_object('profile_present',true,'segment',segment) INTO summary FROM pilot.customers
   WHERE (company_id,id)=(item.company_id,item.subject);
  recommendation:='customer_review'; rationale:='Reviewed the stored customer profile and segment.';
 ELSE
  SELECT jsonb_build_object(
   'customers',(SELECT count(*) FROM pilot.customers WHERE company_id=item.company_id),
   'open_leads',(SELECT count(*) FROM pilot.leads WHERE company_id=item.company_id AND stage NOT IN ('won','lost')),
   'won_leads',(SELECT count(*) FROM pilot.leads WHERE company_id=item.company_id AND stage='won'),
   'inventory_alerts',(SELECT count(*) FROM pilot.products WHERE company_id=item.company_id AND quantity<=low_stock),
   'open_conversations',(SELECT count(*) FROM pilot.conversations WHERE company_id=item.company_id AND status<>'resolved'),
   'pending_approvals',(SELECT count(*) FROM pilot.approval_requests WHERE company_id=item.company_id AND status='pending')) INTO summary;
  recommendation:='daily_review'; rationale:='Verified business counts from current PostgreSQL records.';
  IF item.model_reviews AND allow_model AND EXISTS(SELECT FROM pilot.agent_settings
   WHERE company_id=item.company_id AND agent='supervisor' AND enabled)
   AND EXISTS(SELECT FROM pilot.agent_settings WHERE company_id=item.company_id AND agent<>'supervisor' AND enabled) THEN
   BEGIN
    INSERT INTO pilot.supervisor_runs(company_id,id,actor,task,action) VALUES(item.company_id,gen_random_uuid(),item.actor,
     'Internal daily business review. Recommend draft-only next steps. Objective: '||item.objective||'. Verified counts: '||summary::text,'draft')
     RETURNING id INTO job;
    verdict:='limited';
   EXCEPTION WHEN SQLSTATE 'P0001' THEN rationale:=rationale||' Model delegation was skipped due to subscription policy.';
   END;
  END IF;
 END IF;
 INSERT INTO pilot.business_decisions(company_id,event_id,actor,objective,action,policy,reason,result,supervisor_id)
 VALUES(item.company_id,item.id,item.actor,item.objective,recommendation,verdict,rationale,coalesce(summary,'{"source_available":false}'),job);
 INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES(item.company_id,item.actor,'autonomy.'||recommendation,item.id);
 UPDATE pilot.business_events SET status='completed',finished_at=now() WHERE (company_id,id)=(item.company_id,item.id);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION pilot.capture_business_event(),pilot.cancel_business_event(uuid,uuid),pilot.run_business_cycle(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.cancel_business_event(uuid,uuid),pilot.run_business_cycle(boolean) TO marketpilot_app;
CREATE FUNCTION pilot.autonomy_job_allowed(target uuid,job uuid,allow_model boolean) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT FROM pilot.business_decisions d
  JOIN pilot.business_autonomy a ON a.company_id=d.company_id
  WHERE d.company_id=target AND d.supervisor_id=job AND
   (NOT allow_model OR NOT a.enabled OR NOT a.model_reviews OR a.actor<>pilot.actor_id()
    OR NOT EXISTS(SELECT FROM pilot.memberships m WHERE (m.company_id,m.user_id)=(a.company_id,a.actor)
     AND m.role IN ('company_owner','company_admin'))))
 $$;
REVOKE ALL ON FUNCTION pilot.autonomy_job_allowed(uuid,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot.autonomy_job_allowed(uuid,uuid,boolean) TO marketpilot_app;
COMMIT;
