import express, { type Request, type Response, type NextFunction } from 'express';
import {checkDatabase} from './readiness.ts';
import { rateLimit } from 'express-rate-limit';
import { Pool, type PoolClient } from 'pg';
import { promisify } from 'node:util';
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { z } from 'zod';
import { agentKey, agentConfig, configuration, executeAgent, runInput } from './agents.ts';
import { ModelError, modelAvailable } from './model.ts';
import { ingest, sourceInput } from './knowledge.ts';
import { DocumentError, extractDocument, maxDocumentBytes } from './documents.ts';
import { decisionInput, engineError, readSupervisor, supervisorInput } from './supervisor.ts';
import { resourceKey, listInput, listRecords, writeRecord, importProducts, exportProducts } from './business.ts';
import { callbackInput, n8nConfigured, n8nHealth, verifyCallback } from './automation.ts';
import { emailAvailable,sendInvitation,verifyEmailEvent } from './email.ts';
import { readAdvertisingSnapshot, socialPublishingEnabled,verifyProviderAccount,verifyPublishedPost } from './providers.ts';
import { parseBillingEvent, stripeMessage } from './billing.ts';
import {assistantInput,assistantModelStatus,lookupPlan,modelPlan,readAssistant} from './assistant.ts';
import { evaluatePolicy } from './policy.ts';
const derive = promisify(scrypt);
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const text = z.string().trim().min(1).max(120);
const credentials = z.object({ email: z.email().max(254).transform(v=>v.toLowerCase()), password: z.string().min(12).max(128) });
const uuid = z.uuid();
const quantity = z.number().int().min(0).max(2147483647);
class Denied extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

export function createApp(pool: Pool, secure = false) {
 const app = express();
 app.disable('x-powered-by');
 if(secure&&process.env.TRUST_PROXY_HOPS) {
  const hops=z.coerce.number().int().min(1).max(5).parse(process.env.TRUST_PROXY_HOPS);
  app.set('trust proxy',hops);
 }
 app.use((_req,res,next)=>{
  res.set('X-Content-Type-Options','nosniff');
  res.set('Referrer-Policy','same-origin');
  res.set('X-Frame-Options','DENY');
  if(secure) {
   res.set('Strict-Transport-Security','max-age=31536000');
   res.set('Content-Security-Policy',"default-src 'self'; img-src 'self' data: https:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  }
  next();
 });
 app.use(express.json({ limit: '32kb',verify:(req,res,body)=>{
  if(['/api/workflows/callback','/api/email/callback','/api/billing/stripe'].includes(req.url??'')) (res as Response).locals.callbackBody=Buffer.from(body);
 }}));
 app.use('/api', (req,res,next) => {
  res.set('Cache-Control','no-store');
  res.set('X-Content-Type-Options','nosniff');
  const documentUpload=req.method==='POST'&&/^\/companies\/[^/]+\/knowledge\/document$/.test(req.path)&&req.is('application/octet-stream');
  if (!['GET','HEAD'].includes(req.method) && ((!req.is('application/json')&&!documentUpload) || req.get('sec-fetch-site') === 'cross-site'))
   return next(new Denied(415,'Same-site request with the expected content type required'));
  next();
 });
 const cookie = secure ? '__Host-pilot' : 'pilot';
 const options = { httpOnly:true, sameSite:'strict' as const, secure, path:'/' };
 const token = (req: Request) => req.headers.cookie?.split(';').map(v=>v.trim()).find(v=>v.startsWith(cookie+'='))?.slice(cookie.length+1);
 app.get('/api/health', (_req,res)=>res.json({status:'ok'}));
 app.get('/api/ready',async(_req,res)=>{
  try {await checkDatabase(pool);res.json({status:'ready'});}
  catch {res.status(503).json({status:'unavailable'});}
 });
 app.use(['/api/register','/api/login'],rateLimit({windowMs:15*60_000,limit:20,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Too many sign-in attempts'}}));
 app.post('/api/register', async (req,res)=>{
  const {email,password} = credentials.parse(req.body);
  const salt = randomBytes(16).toString('hex');
  const hash = (await derive(password,salt,64) as Buffer).toString('hex');
  await pool.query('INSERT INTO pilot.users(email,password_hash) VALUES($1,$2)',[email,salt+':'+hash]);
  res.status(201).json({email});
 });
 app.post('/api/login', async (req,res)=>{
  const {email,password} = credentials.parse(req.body);
  const {rows:[person]}=await pool.query('SELECT id,password_hash FROM pilot.users WHERE email=$1',[email]);
  const [salt, hash] = (person?.password_hash ?? ('0'.repeat(32)+':'+ '0'.repeat(128))).split(':');
  const supplied = await derive(password,salt,64) as Buffer;
  if (!timingSafeEqual(supplied,Buffer.from(hash,'hex')) || !person) throw new Denied(401,'Invalid email or password');
  const secret = randomBytes(32).toString('hex');
  await pool.query("INSERT INTO pilot.sessions VALUES($1,$2,now()+interval '8 hours')",[digest(secret),person.id]);
  res.cookie(cookie,secret,{...options,maxAge:8*60*60_000}).json({email});
 });
 app.post('/api/logout',async(req,res)=>{
  const secret=token(req);
  if(secret) await pool.query('DELETE FROM pilot.sessions WHERE digest=$1',[digest(secret)]);
  res.clearCookie(cookie,options).status(204).end();
 });
 function authenticated(handler:(req:Request,db:PoolClient,user:{id:string,email:string,super_admin:boolean})=>Promise<unknown>,status=200) {
  return async (req:Request,res:Response)=>{
   const secret=token(req);
   if(!secret) throw new Denied(401,'Sign in required');
   const db=await pool.connect();
   let discard = false;
   try {
    await db.query('BEGIN');
    const {rows:[user]}=await db.query('SELECT u.id,u.email,u.super_admin FROM pilot.sessions s JOIN pilot.users u ON u.id=s.user_id WHERE s.digest=$1 AND s.expires_at>now()',[digest(secret)]);
    if(!user) throw new Denied(401,'Sign in required');
    await db.query("SELECT set_config('pilot.actor',$1,true)",[user.id]);
    const result=await handler(req,db,user);
    await db.query('COMMIT');
    res.status(status).json(result);
   } catch(error) {
    try { await db.query('ROLLBACK'); } catch { discard = true; }
    throw error;
   } finally { db.release(discard); }
  };
 }
 const company = async(req:Request, db:PoolClient, write=false) => {
  const id=uuid.parse(req.params.company);
  const {rows:[row]}=await db.query('SELECT pilot.can_read($1) AS readable, pilot.can_edit($1) AS writable FROM pilot.companies WHERE id=$1',[id]);
  if(!row?.readable) throw new Denied(404,'Company unavailable');
  if(write && !row.writable) throw new Denied(403,'Company write permission required');
  return id;
 };
 const audit = (db:PoolClient,id:string,actor:string,action:string,subject:string) =>
  db.query('INSERT INTO pilot.audit(company_id,actor,action,subject) VALUES($1,$2,$3,$4)',[id,actor,action,subject]);
 const assistantCompany=async(req:Request,db:PoolClient,user:{id:string})=>{
  const id=await company(req,db);
  const {rows:[member]}=await db.query('SELECT 1 FROM pilot.memberships WHERE company_id=$1 AND user_id=$2',[id,user.id]);
  if(!member)throw new Denied(403,'Company membership required');
  return id;
 };
 app.get('/api/companies/:company/assistant',authenticated(async(req,db,user)=>{
  await assistantCompany(req,db,user);
  return {modelConfigured:modelAvailable(),modelEnabled:assistantModelStatus()};
 }));
 app.post('/api/companies/:company/assistant',
  rateLimit({windowMs:60_000,limit:24,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Assistant request limit reached. Try again shortly.'}}),
  authenticated(async(req,db,user)=>{
   const id=await assistantCompany(req,db,user);
   const input=assistantInput.parse(req.body);
   const {rows:[membership]}=await db.query('SELECT pilot.can_edit($1) AS writable',[id]);
   if(input.mode==='model'&&!assistantModelStatus()) {
    throw new Denied(503,modelAvailable()?'OpenAI interpretation is disabled.':'OpenAI is not configured on the server.');
   }
   let plan;
   try {plan=input.mode==='model'?await modelPlan(input.question):lookupPlan(input.question);}
   catch {throw new Denied(502,'OpenAI could not interpret this question. Retry or choose company-data lookup.');}
   if((['agents','workflows','approvals'].includes(plan.topic))&&!membership.writable)
    throw new Denied(403,'Company write permission required to view this activity');
   const result=await readAssistant(db,id,input.question,plan);
   if(membership.writable)await audit(db,id,user.id,'assistant.lookup.'+plan.topic,id);
   return {...result,mode:input.mode};
  }));
 app.post('/api/workflows/callback',async(req,res)=>{
  if(!verifyCallback(req.get('x-pilot-timestamp'),req.get('x-pilot-signature'),res.locals.callbackBody)) throw new Denied(401,'Invalid workflow signature');
  const input=callbackInput.parse(req.body);
  if(input.result?.outputs!==undefined&&(typeof input.result.outputs!=='object'||input.result.outputs===null||Array.isArray(input.result.outputs)))
   throw new Denied(400,'Workflow result outputs must be an object');
  const external=input.result?.external_refs?.n8n_execution_id??null;
  const {rows:[done]}=await pool.query<{ok:boolean}>(
   'SELECT pilot.finish_workflow($1,$2,$3,$4,$5::jsonb,$6,false,$7) AS ok',
   [input.company,input.execution,input.status,input.error??null,input.result?JSON.stringify(input.result):null,external,input.nonce]);
  if(!done?.ok) throw new Denied(409,'Workflow callback was not applied');
  res.status(204).end();
 });
 app.post('/api/email/callback',async(req,res)=>{
  if(!verifyEmailEvent(res.locals.callbackBody,req.get('svix-id'),req.get('svix-timestamp'),req.get('svix-signature')))
   throw new Denied(401,'Invalid email webhook signature');
  const event=z.object({type:z.string(),data:z.object({email_id:z.string().max(150)}).optional()}).parse(req.body);
  if(event.data&&['email.delivered','email.bounced'].includes(event.type)) {
   const {rows:[delivery]}=await pool.query('SELECT pilot.confirm_email_delivery($1,$2) AS known',[event.data.email_id,event.type.slice(6)]);
   if(!delivery.known) throw new Denied(503,'Email acceptance record unavailable');
  }
  res.status(204).end();
 });
 app.post('/api/billing/stripe',async(req,res)=>{
  if(!stripeMessage(res.locals.callbackBody,req.get('stripe-signature'))) throw new Denied(401,'Invalid billing webhook signature');
  const event=parseBillingEvent(req.body);
  if(event)await pool.query('SELECT pilot.record_billing_event($1,$2,$3,$4,$5,$6,$7,$8,$9)',event);
  res.status(204).end();
 });
 app.get('/api/me',authenticated(async(_req,_db,user)=>user));
 app.get('/api/companies/:company/autonomy',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const {rows:[membership]}=await db.query('SELECT role FROM pilot.memberships WHERE company_id=$1 AND user_id=$2',[id,user.id]);
  if(!membership)throw new Denied(403,'Company membership required');
  const {rows:[settings]}=await db.query(`SELECT enabled,objective,daily_limit,stock_target,model_reviews,auto_followups,
   inactive_lead_days,max_open_tasks,cycle_token_budget,pause_reason,updated_at FROM pilot.business_autonomy WHERE company_id=$1`,[id]);
  const {rows:[metrics]}=await db.query(`SELECT
   (SELECT count(*)::int FROM pilot.business_events WHERE company_id=$1 AND status='queued') AS queued,
   (SELECT count(*)::int FROM pilot.business_decisions WHERE company_id=$1 AND created_at>=date_trunc('day',now(),'UTC')) AS used_today,
   (SELECT count(*)::int FROM pilot.approval_requests WHERE company_id=$1 AND status='pending') AS pending_approvals,
   (SELECT count(*)::int FROM pilot.business_tasks WHERE company_id=$1 AND status IN ('pending','ready')) AS queued_tasks,
   (SELECT count(*)::int FROM pilot.business_tasks WHERE company_id=$1 AND status IN ('pending','ready','running','paused')) AS open_tasks,
   (SELECT count(*)::int FROM pilot.business_tasks WHERE company_id=$1 AND status='failed') AS failed_tasks,
   (SELECT count(*)::int FROM pilot.business_tasks WHERE company_id=$1 AND status='completed') AS completed_tasks,
   (SELECT count(*)::int FROM pilot.orchestration_cycles WHERE company_id=$1) AS cycles,
   (SELECT count(*)::int FROM pilot.workflow_executions WHERE company_id=$1 AND status IN ('queued','dispatching','accepted','uncertain')) AS workflow_queue,
   (SELECT count(*)::int FROM pilot.products WHERE company_id=$1 AND quantity<=low_stock) AS inventory_alerts`,[id]);
  const {rows:events}=await db.query(`SELECT e.id,e.kind,e.status,e.priority,e.created_at,e.finished_at,e.attempts,e.error,e.next_attempt,
   d.action,d.reason,d.policy,d.result,d.supervisor_id,j.status AS supervisor_status
   FROM pilot.business_events e LEFT JOIN pilot.business_decisions d ON (e.company_id,e.id)=(d.company_id,d.event_id)
   LEFT JOIN pilot.supervisor_jobs j ON (j.company_id,j.run_id)=(d.company_id,d.supervisor_id)
   WHERE e.company_id=$1 ORDER BY e.created_at DESC,e.id DESC LIMIT 50`,[id]);
  const {rows:reviews}=await db.query(`SELECT result,created_at FROM pilot.business_decisions
   WHERE company_id=$1 AND action='daily_review' ORDER BY created_at DESC LIMIT 2`,[id]);
  const {rows:objectives}=await db.query(`SELECT id,title,metric_key,target_value,current_value,status,priority,notes,updated_at
   FROM pilot.business_objectives WHERE company_id=$1 ORDER BY priority,title LIMIT 50`,[id]);
  const {rows:tasks}=await db.query(`SELECT id,event_id,agent,title,status,priority,created_at,started_at,finished_at,error,result
   FROM pilot.business_tasks WHERE company_id=$1 ORDER BY created_at DESC LIMIT 50`,[id]);
  const {rows:cycles}=await db.query(`SELECT id,event_id,stage,status,detail,created_at,finished_at
   FROM pilot.orchestration_cycles WHERE company_id=$1 ORDER BY created_at DESC LIMIT 40`,[id]);
  const {rows:learning}=await db.query(`SELECT id,objective_id,before_metrics,after_metrics,adjustment,effective,created_at
   FROM pilot.learning_records WHERE company_id=$1 ORDER BY created_at DESC LIMIT 20`,[id]);
  const {rows:policyEvaluations}=await db.query(`SELECT id,agent,action_class,proposed_action,verdict,reason,event_id,task_id,created_at
   FROM pilot.policy_evaluations WHERE company_id=$1 ORDER BY created_at DESC LIMIT 40`,[id]);
  const {rows:workflowExecutions}=await db.query(`SELECT w.id,w.action_key,w.status,w.error,w.authorization_verdict,w.event_id,w.updated_at,w.external_ref,w.attempt,
   EXISTS(SELECT FROM pilot.approval_requests a WHERE (a.company_id,a.run_id)=(w.company_id,w.approval_run_id) AND a.status='pending') AS awaiting_approval,
   (SELECT max(n.received_at) FROM pilot.workflow_callback_nonces n WHERE (n.company_id,n.execution_id)=(w.company_id,w.id)) AS callback_at
   FROM pilot.workflow_executions w WHERE w.company_id=$1 ORDER BY w.updated_at DESC,w.id DESC LIMIT 50`,[id]);
  const {rows:recentApprovals}=await db.query(`SELECT run_id,action,status,reason,created_at,decided_at FROM pilot.approval_requests
   WHERE company_id=$1 ORDER BY coalesce(decided_at,created_at) DESC LIMIT 12`,[id]);
  return {settings:settings??null,metrics,events,reviews,objectives,tasks,cycles,learning,policyEvaluations,workflowExecutions,recentApprovals,
   canConfigure:['company_owner','company_admin'].includes(membership.role),
   modelEnabled:process.env.ENABLE_AUTONOMOUS_MODEL_REVIEWS==='1'&&modelAvailable()};
 }));
 app.put('/api/companies/:company/autonomy',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const {rows:[membership]}=await db.query('SELECT role FROM pilot.memberships WHERE company_id=$1 AND user_id=$2',[id,user.id]);
  if(!membership||!['company_owner','company_admin'].includes(membership.role))throw new Denied(403,'Company owner or administrator required');
  const input=z.object({enabled:z.boolean(),objective:z.string().trim().min(1).max(1000),
   daily_limit:z.number().int().min(1).max(25),stock_target:z.number().int().min(0).max(10000),
   auto_followups:z.boolean(),model_reviews:z.boolean(),
   inactive_lead_days:z.number().int().min(1).max(90).optional(),
   max_open_tasks:z.number().int().min(1).max(100).optional(),
   cycle_token_budget:z.number().int().min(0).max(100000).optional(),
   pause_reason:z.string().trim().max(500).nullable().optional()}).parse(req.body);
  const pauseReason=input.enabled?null:(input.pause_reason??'Paused by administrator');
  await db.query(`INSERT INTO pilot.business_autonomy(company_id,actor,enabled,objective,daily_limit,stock_target,auto_followups,model_reviews,
   inactive_lead_days,max_open_tasks,cycle_token_budget,pause_reason)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(company_id) DO UPDATE SET actor=excluded.actor,enabled=excluded.enabled,
    objective=excluded.objective,daily_limit=excluded.daily_limit,stock_target=excluded.stock_target,auto_followups=excluded.auto_followups,
    model_reviews=excluded.model_reviews,inactive_lead_days=excluded.inactive_lead_days,max_open_tasks=excluded.max_open_tasks,
    cycle_token_budget=excluded.cycle_token_budget,pause_reason=excluded.pause_reason,updated_at=now()`,
  [id,user.id,input.enabled,input.objective,input.daily_limit,input.stock_target,input.auto_followups,input.model_reviews,
   input.inactive_lead_days??7,input.max_open_tasks??20,input.cycle_token_budget??0,pauseReason]);
  await audit(db,id,user.id,input.enabled?'autonomy.settings_enabled':'autonomy.settings_paused',id);
  return {...input,pause_reason:pauseReason};
 }));
 app.post('/api/companies/:company/autonomy/events/:event/cancel',authenticated(async(req,db)=>{
  const id=await company(req,db,true);
  const {rows:[permission]}=await db.query("SELECT EXISTS(SELECT FROM pilot.memberships WHERE company_id=$1 AND user_id=pilot.actor_id() AND role IN ('company_owner','company_admin')) AS allowed",[id]);
  if(!permission.allowed)throw new Denied(403,'Company owner or administrator required');
  const {rows:[result]}=await db.query('SELECT pilot.cancel_business_event($1,$2) AS cancelled',[id,uuid.parse(req.params.event)]);
  if(!result.cancelled)throw new Denied(409,'Only an administrator can cancel a queued event');
  return result;
 }));
 app.post('/api/companies/:company/autonomy/tasks/:task/cancel',authenticated(async(req,db)=>{
  const id=await company(req,db,true);
  const {rows:[permission]}=await db.query("SELECT EXISTS(SELECT FROM pilot.memberships WHERE company_id=$1 AND user_id=pilot.actor_id() AND role IN ('company_owner','company_admin')) AS allowed",[id]);
  if(!permission.allowed)throw new Denied(403,'Company owner or administrator required');
  const {rows:[result]}=await db.query('SELECT pilot.cancel_business_task($1,$2) AS cancelled',[id,uuid.parse(req.params.task)]);
  if(!result.cancelled)throw new Denied(409,'Only queued, ready, or paused tasks can be cancelled');
  return result;
 }));
 app.post('/api/companies/:company/autonomy/events',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const {rows:[membership]}=await db.query('SELECT role FROM pilot.memberships WHERE company_id=$1 AND user_id=$2',[id,user.id]);
  if(!membership||!['company_owner','company_admin'].includes(membership.role))throw new Denied(403,'Company owner or administrator required');
  const input=z.object({
   kind:z.enum(['payment_status','order_status','supplier_overdue','social_engagement','manual_signal']),
   subject:z.uuid().nullable().optional(),
   event_key:z.string().trim().min(3).max(200),
   priority:z.number().int().min(1).max(5).default(3),
  }).parse(req.body);
  const {rows:[row]}=await db.query('SELECT pilot.emit_business_event($1,$2,$3,$4,$5) AS id',
   [id,input.kind,input.subject??null,input.event_key,input.priority]);
  if(!row.id)throw new Denied(409,'Configure autonomy settings before emitting events');
  await audit(db,id,user.id,'autonomy.event_emitted',row.id);
  return {id:row.id,...input};
 }));
 app.get('/api/companies/:company/objectives',authenticated(async(req,db)=>{
  const id=await company(req,db,true);
  return (await db.query(`SELECT id,title,metric_key,target_value,current_value,status,priority,notes,created_at,updated_at
   FROM pilot.business_objectives WHERE company_id=$1 ORDER BY priority,title`,[id])).rows;
 }));
 app.post('/api/companies/:company/objectives',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed)throw new Denied(403,'Company administrator required');
  if(!(await db.query('SELECT 1 FROM pilot.business_autonomy WHERE company_id=$1',[id])).rowCount)throw new Denied(409,'Configure autonomy settings first');
  const input=z.object({
   title:z.string().trim().min(1).max(200),
   metric_key:z.enum(['open_leads','won_leads','inventory_alerts','open_conversations','pending_approvals','customers','custom']),
   target_value:z.number().min(0).max(1e12),
   priority:z.number().int().min(1).max(5).default(3),
   notes:z.string().trim().max(1000).default(''),
  }).parse(req.body);
  const {rows:[row]}=await db.query(`INSERT INTO pilot.business_objectives(company_id,title,metric_key,target_value,priority,notes)
   VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[id,input.title,input.metric_key,input.target_value,input.priority,input.notes]);
  await audit(db,id,user.id,'objective.created',row.id);
  return row;
 }));
 app.patch('/api/companies/:company/objectives/:objective',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed)throw new Denied(403,'Company administrator required');
  const objective=uuid.parse(req.params.objective);
  const input=z.object({
   title:z.string().trim().min(1).max(200).optional(),
   target_value:z.number().min(0).max(1e12).optional(),
   status:z.enum(['active','paused','completed','cancelled']).optional(),
   priority:z.number().int().min(1).max(5).optional(),
   notes:z.string().trim().max(1000).optional(),
  }).parse(req.body);
  const {rows:[row]}=await db.query(`UPDATE pilot.business_objectives SET
   title=coalesce($3,title),target_value=coalesce($4,target_value),status=coalesce($5,status),
   priority=coalesce($6,priority),notes=coalesce($7,notes),updated_at=now()
   WHERE company_id=$1 AND id=$2 RETURNING *`,
  [id,objective,input.title??null,input.target_value??null,input.status??null,input.priority??null,input.notes??null]);
  if(!row)throw new Denied(404,'Objective not found');
  await audit(db,id,user.id,'objective.updated',objective);
  return row;
 }));
 app.delete('/api/companies/:company/objectives/:objective',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed)throw new Denied(403,'Company administrator required');
  const objective=uuid.parse(req.params.objective);
  const {rowCount}=await db.query('DELETE FROM pilot.business_objectives WHERE company_id=$1 AND id=$2',[id,objective]);
  if(!rowCount)throw new Denied(404,'Objective not found');
  await audit(db,id,user.id,'objective.deleted',objective);
  return {deleted:true};
 }));
 app.post('/api/companies/:company/policy/evaluate',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const input=z.object({
   action_class:z.string().trim().min(1).max(100),
   proposed_action:z.string().trim().min(1).max(300),
   agent:z.string().trim().max(64).nullable().optional(),
   event_id:z.uuid().nullable().optional(),
   reason:z.string().trim().max(1000).optional(),
  }).parse(req.body);
  const decision=evaluatePolicy({
   companyId:id,actor:user.id,agent:input.agent??null,actionClass:input.action_class,
   proposedAction:input.proposed_action,triggeringEvent:input.event_id??null,reason:input.reason,
  });
  const {rows:[row]}=await db.query(`INSERT INTO pilot.policy_evaluations(company_id,actor,agent,action_class,proposed_action,verdict,reason,event_id)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
  [id,user.id,input.agent??null,input.action_class,input.proposed_action,decision.verdict,decision.reason,input.event_id??null]);
  return row;
 }));
 app.get('/api/companies/:company/command',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const {rows:[membership]}=await db.query('SELECT role FROM pilot.memberships WHERE company_id=$1 AND user_id=$2',[id,user.id]);
  if(!membership)throw new Denied(403,'Company membership required');
  const {rows:[autonomy]}=await db.query('SELECT enabled,objective,daily_limit,pause_reason,updated_at FROM pilot.business_autonomy WHERE company_id=$1',[id]);
  const {rows:[ops]}=await db.query(`SELECT
   (SELECT count(*)::int FROM pilot.customers WHERE company_id=$1) AS customers,
   (SELECT count(*)::int FROM pilot.leads WHERE company_id=$1 AND stage NOT IN ('won','lost')) AS open_leads,
   (SELECT count(*)::int FROM pilot.leads WHERE company_id=$1 AND stage='won') AS won_leads,
   (SELECT count(*)::int FROM pilot.products WHERE company_id=$1 AND quantity<=low_stock) AS inventory_alerts,
   (SELECT count(*)::int FROM pilot.conversations WHERE company_id=$1 AND status<>'resolved') AS open_conversations,
   (SELECT count(*)::int FROM pilot.approval_requests WHERE company_id=$1 AND status='pending') AS pending_approvals,
   (SELECT count(*)::int FROM pilot.business_events WHERE company_id=$1 AND status='queued') AS queued_events,
   (SELECT count(*)::int FROM pilot.business_tasks WHERE company_id=$1 AND status IN ('pending','ready','running')) AS active_tasks,
   (SELECT count(*)::int FROM pilot.business_tasks WHERE company_id=$1 AND status='failed') AS failed_tasks,
   (SELECT count(*)::int FROM pilot.business_tasks WHERE company_id=$1 AND status='completed') AS completed_tasks,
   (SELECT count(*)::int FROM pilot.agent_runs WHERE company_id=$1 AND created_at>=now()-interval '24 hours') AS agent_runs_24h,
   (SELECT count(*)::int FROM pilot.social_deliveries WHERE company_id=$1 AND status IN ('queued','running')) AS social_queue,
   (SELECT count(*)::int FROM pilot.workflow_executions WHERE company_id=$1 AND status IN ('queued','dispatching','accepted','uncertain')) AS workflow_queue,
   (SELECT count(*)::int FROM pilot.provider_checks WHERE company_id=$1) AS provider_checks`,[id]);
  const {rows:objectives}=await db.query(`SELECT title,metric_key,target_value,current_value,status FROM pilot.business_objectives
   WHERE company_id=$1 AND status='active' ORDER BY priority LIMIT 10`,[id]);
  const {rows:decisions}=await db.query(`SELECT action,policy,reason,created_at FROM pilot.business_decisions
   WHERE company_id=$1 ORDER BY created_at DESC LIMIT 8`,[id]);
  const {rows:nextEvents}=await db.query(`SELECT kind,priority,created_at,status FROM pilot.business_events
   WHERE company_id=$1 AND status='queued' ORDER BY priority DESC,created_at LIMIT 8`,[id]);
  const {rows:[subscription]}=await db.query(`SELECT p.label AS plan,s.status FROM pilot.subscriptions s JOIN pilot.plans p ON p.id=s.plan_id WHERE s.company_id=$1`,[id]);
  const {rows:workflowExecutions}=await db.query(`SELECT id,action_key,status,error,authorization_verdict,updated_at
   FROM pilot.workflow_executions WHERE company_id=$1 ORDER BY created_at DESC LIMIT 10`,[id]);
  return {autonomy:autonomy??null,metrics:ops,objectives,decisions,nextEvents,subscription:subscription??null,workflowExecutions,
   canConfigure:['company_owner','company_admin'].includes(membership.role)};
 }));
 app.get('/api/notifications',authenticated(async(_req,db)=>{
  return (await db.query('SELECT * FROM pilot.notifications ORDER BY created_at DESC,id DESC LIMIT 100')).rows;
 }));
 app.put('/api/companies/:company/notifications/:id',authenticated(async(req,db)=>{
  const id=await company(req,db);
  const {rowCount}=await db.query('UPDATE pilot.notifications SET read_at=coalesce(read_at,now()) WHERE company_id=$1 AND id=$2',[id,uuid.parse(req.params.id)]);
  if(!rowCount)throw new Denied(404,'Notification unavailable');
  return {read:true};
 }));
 const teamRole=z.enum(['company_admin','manager','member']);
 app.get('/api/companies/:company/team',authenticated(async(req,db)=>{
  const id=await company(req,db);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed) throw new Denied(403,'Team management requires an administrator');
  return {emailAvailable:emailAvailable(),members:(await db.query('SELECT * FROM pilot.team($1)',[id])).rows,
   invitations:(await db.query(`SELECT i.id,i.email,i.role,i.expires_at,i.revoked_at,i.accepted_at,d.status AS delivery_status,d.error AS delivery_error
    FROM pilot.invitations i LEFT JOIN pilot.invitation_delivery d ON (d.company_id,d.invitation_id)=(i.company_id,i.id)
    WHERE i.company_id=$1 ORDER BY i.expires_at DESC LIMIT 100`,[id])).rows};
 }));
 app.post('/api/companies/:company/team/invitations',authenticated(async(req,db)=>{
  const id=await company(req,db);
  const input=z.object({email:z.email().max(254).transform(value=>value.toLowerCase()),role:teamRole}).parse(req.body);
  const code=randomBytes(32).toString('hex');
  const {rows:[invite]}=await db.query('SELECT pilot.invite($1,$2,$3,$4) AS id',[id,input.email,input.role,digest(code)]);
  return {...invite,code};
 },201));
 app.post('/api/invitations/accept',authenticated(async(req,db)=>{
  const code=z.string().regex(/^[a-f0-9]{64}$/).parse(req.body.code);
  const {rows:[accepted]}=await db.query('SELECT pilot.accept_invite($1) AS company_id',[digest(code)]);
  if(!accepted.company_id) throw new Denied(404,'Invitation unavailable for this account');
  return accepted;
 }));
 app.post('/api/companies/:company/team/invitations/:id/email',authenticated(async(req,db,user)=>{
  const id=await company(req,db);
  const invitation=uuid.parse(req.params.id);
  const code=z.string().regex(/^[a-f0-9]{64}$/).parse(req.body.code);
  const {rows:[recipient]}=await db.query('SELECT pilot.invite_recipient($1,$2,$3) AS email',[id,invitation,digest(code)]);
  if(!recipient.email)throw new Denied(404,'Invitation unavailable');
  if(!emailAvailable())throw new Denied(503,'Configure the email provider first');
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['invitation-email:'+invitation]);
  const {rows:[prior]}=await db.query('SELECT status,attempts,first_attempt FROM pilot.invitation_delivery WHERE company_id=$1 AND invitation_id=$2',[id,invitation]);
  if(prior&&['accepted','delivered','bounced'].includes(prior.status))return prior;
  if(prior&&(prior.attempts>=2||Date.now()-new Date(prior.first_attempt).getTime()>3600000))
   throw new Denied(409,'Send window exhausted; review delivery history');
  const result=await sendInvitation(recipient.email,code,invitation);
  await db.query(`INSERT INTO pilot.invitation_delivery(company_id,invitation_id,status,provider_id,error) VALUES($1,$2,$3,$4,$5)
   ON CONFLICT(company_id,invitation_id) DO UPDATE SET status=excluded.status,provider_id=excluded.provider_id,error=excluded.error,
   attempts=pilot.invitation_delivery.attempts+1,updated_at=now()`,[id,invitation,result.status,result.id,result.error]);
  await audit(db,id,user.id,'team.invitation_email.'+result.status,invitation);
  return {status:result.status,error:result.error};
 }));
 app.post('/api/companies/:company/team/invitations/:id/revoke',authenticated(async(req,db)=>{
  const id=await company(req,db);
  const {rows:[result]}=await db.query('SELECT pilot.revoke_invite($1,$2) AS changed',[id,uuid.parse(req.params.id)]);
  if(!result.changed) throw new Denied(403,'Invitation cannot be revoked');
  return result;
 }));
 app.put('/api/companies/:company/team/members/:id',authenticated(async(req,db)=>{
  const id=await company(req,db);
  const role=teamRole.nullable().parse(req.body.role);
  const {rows:[result]}=await db.query('SELECT pilot.change_role($1,$2,$3) AS changed',[id,uuid.parse(req.params.id),role]);
  if(!result.changed) throw new Denied(403,'Membership cannot be modified with your role');
  return result;
 }));
 app.get('/api/companies',authenticated(async(_req,db)=>(await db.query('SELECT * FROM pilot.companies ORDER BY name,id')).rows));
 app.post('/api/companies',authenticated(async(req,db)=>{
  const {name,industry,country}=z.object({name:text,industry:text,country:text}).parse(req.body);
  return (await db.query('SELECT pilot.onboard($1,$2,$3) AS id',[name,industry,country])).rows[0];
 },201));
 app.get('/api/companies/:company/agents',authenticated(async(req,db)=>{
  const id=await company(req,db,true);
  const {rows:[metrics]}=await db.query(`SELECT count(*) FILTER (WHERE status='completed')::int AS completed,
   count(*) FILTER (WHERE status='failed')::int AS failed, coalesce(sum(tokens),0)::text AS tokens,
   round(avg(elapsed_ms))::int AS average_ms FROM pilot.agent_runs WHERE company_id=$1`,[id]);
  const {rows:history}=await db.query(`SELECT id,agent,provider,prompt,status,output,elapsed_ms,tokens,created_at
   FROM pilot.agent_runs WHERE company_id=$1 ORDER BY created_at DESC,id DESC LIMIT 50`,[id]);
  return {agents:await configuration(db,id),metrics,history,modelAvailable:modelAvailable(),
   embeddingsAvailable:Boolean(process.env.OPENAI_API_KEY)};
 }));
 app.put('/api/companies/:company/agents/:agent',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed) throw new Denied(403,'Company administrator required to configure agents');
  const agent=agentKey.parse(req.params.agent);
  const settings=agentConfig.parse(req.body);
  await db.query(`INSERT INTO pilot.agent_settings(company_id,agent,enabled,instructions,catalog_access,knowledge_access,crm_access,finance_access,tools)
   VALUES($1,$2,$3,$4,$5,coalesce($6,false),coalesce($7,false),coalesce($8,false),coalesce($9,'{}'::text[])) ON CONFLICT(company_id,agent) DO UPDATE
   SET enabled=excluded.enabled,instructions=excluded.instructions,catalog_access=excluded.catalog_access,
       knowledge_access=coalesce($6,pilot.agent_settings.knowledge_access),
       crm_access=coalesce($7,pilot.agent_settings.crm_access),
       finance_access=coalesce($8,pilot.agent_settings.finance_access),
       tools=CASE WHEN $9::text[] IS NULL THEN pilot.agent_settings.tools ELSE $9::text[] END`,
   [id,agent,settings.enabled,settings.instructions,settings.catalog_access,settings.knowledge_access,
    settings.crm_access??null,settings.finance_access??null,settings.tools??null]);
  await audit(db,id,user.id,'agent.configured.'+agent,id);
  return settings;
 }));
 app.post('/api/companies/:company/agents/:agent/runs',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const agent=agentKey.parse(req.params.agent);
  const input=runInput.parse(req.body);
  if(agent==='supervisor'&&input.provider==='openai') throw new Denied(400,'Submit AI tasks through Workflow Supervisor');
  const {rows:[settings]}=await db.query('SELECT * FROM pilot.agent_settings WHERE company_id=$1 AND agent=$2',[id,agent]);
  if(!settings?.enabled) throw new Denied(409,'Enable this agent first');
  const start=Date.now();
  const inserted=await db.query(`INSERT INTO pilot.agent_runs(company_id,id,agent,actor,prompt,provider,status)
   VALUES($1,$2,$3,$4,$5,$6,'running') ON CONFLICT(company_id,id) DO NOTHING`,
   [id,input.id,agent,user.id,input.prompt,input.provider]);
  if(!inserted.rowCount) {
   const {rows:[existing]}=await db.query('SELECT * FROM pilot.agent_runs WHERE company_id=$1 AND id=$2',[id,input.id]);
   if(!existing || existing.actor!==user.id || existing.agent!==agent || existing.prompt!==input.prompt || existing.provider!==input.provider)
    throw new Denied(409,'Run identifier already used');
   return existing;
  }
  if(input.provider==='openai') {
   const {rows:[limit]}=await db.query(`SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired,
     (SELECT count(*) FROM pilot.agent_runs WHERE company_id=$2 AND provider='openai' AND created_at>now()-interval '1 day')::int AS count`,['agent-model:'+id,id]);
   if(!limit.acquired) throw new Denied(409,'Another company agent is running');
   if(limit.count>50) throw new Denied(429,'Company agent run limit reached');
  }
  let status='completed';
  let output: string;
  let tokens: number | null;
  try {
   ({output,tokens}=await executeAgent(db,id,agent,input,settings));
  } catch(error) {
   status='failed';
   tokens=null;
   output=engineError(error);
  }
  const {rows:[run]}=await db.query(`UPDATE pilot.agent_runs SET status=$3,output=$4,elapsed_ms=$5,tokens=$6,
   finished_at=now(),model=$7,error=CASE WHEN $3='failed' THEN $4 END
   WHERE company_id=$1 AND id=$2 RETURNING *`,[id,input.id,status,output,Date.now()-start,tokens,input.provider==='openai'?process.env.OPENAI_MODEL??null:null]);
  return run;
 },201));
 app.get('/api/companies/:company/knowledge',authenticated(async(req,db)=>{
  const id=await company(req,db,true);
  return (await db.query(`SELECT id,title,created_at,file_name,file_type,file_bytes,version,status,superseded_by
   FROM pilot.knowledge_sources WHERE company_id=$1 AND status<>'deleted' ORDER BY created_at DESC LIMIT 100`,[id])).rows;
 }));
 app.delete('/api/companies/:company/knowledge/:source',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed) throw new Denied(403,'Company administrator required');
  const source=uuid.parse(req.params.source);
  const {rows:[row]}=await db.query(`UPDATE pilot.knowledge_sources SET status='deleted',deleted_at=now()
   WHERE company_id=$1 AND id=$2 AND status<>'deleted' RETURNING id,title,status,deleted_at`,[id,source]);
  if(!row) throw new Denied(404,'Knowledge source not found');
  await audit(db,id,user.id,'knowledge.deleted',source);
  return row;
 }));
 async function lockKnowledge(db:PoolClient,id:string) {
  const {rows:[lock]}=await db.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired",['knowledge:'+id]);
  if(!lock.acquired) throw new Denied(409,'Another knowledge upload is in progress');
  const {rows:[limit]}=await db.query(`SELECT count(*)::int AS count FROM pilot.knowledge_sources WHERE company_id=$1 AND status<>'deleted'`,[id]);
  if(limit.count>=100) throw new Denied(409,'Company knowledge source limit reached');
 }
 app.post('/api/companies/:company/knowledge',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const input=sourceInput.parse(req.body);
  await lockKnowledge(db,id);
  const source=await ingest(db,id,input);
  await audit(db,id,user.id,'knowledge.created',source.id);
  return source;
 },201));
 app.post('/api/companies/:company/knowledge/document',express.raw({type:'application/octet-stream',limit:maxDocumentBytes,inflate:false}),
  authenticated(async(req,db,user)=>{
   const id=await company(req,db,true);
   if(!req.is('application/octet-stream')||!Buffer.isBuffer(req.body)) throw new Denied(415,'Upload PDF or DOCX file bytes');
   let name:string;
   try {name=decodeURIComponent(req.get('x-file-name')??'');} catch {throw new Denied(400,'Invalid document name');}
   if(!name||name.length>150||/[\\/\u0000-\u001f]/.test(name)) throw new Denied(400,'Invalid document name');
   const type=name.slice(name.lastIndexOf('.')+1).toLowerCase();
   if(!name.includes('.') || (type!=='pdf'&&type!=='docx')) throw new Denied(415,'Choose a PDF or DOCX document');
   await lockKnowledge(db,id);
   const text=await extractDocument(req.body,type);
   const source=await ingest(db,id,sourceInput.parse({title:name,text}),{name,type,bytes:req.body.length});
   await audit(db,id,user.id,'knowledge.created',source.id);
   return source;
  },201));
 app.get('/api/companies/:company/supervisor',authenticated(async(req,db)=>{
  const id=await company(req,db,true);
  return (await db.query(`SELECT r.id,r.actor=pilot.actor_id() AS can_cancel,r.task,j.status,r.created_at
   FROM pilot.supervisor_runs r JOIN pilot.supervisor_jobs j ON (j.company_id,j.run_id)=(r.company_id,r.id)
   WHERE r.company_id=$1 ORDER BY r.created_at DESC LIMIT 50`,[id])).rows;
 }));
 app.post('/api/companies/:company/supervisor',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const input=supervisorInput.parse(req.body);
  const existing=await readSupervisor(db,id,input.id);
  if(existing) {
   if(existing.actor!==user.id||existing.task!==input.task||existing.action!==input.action) throw new Denied(409,'Run identifier already used');
   return existing;
  }
  if(!modelAvailable()) throw new Denied(503,'Configure OPENAI_API_KEY and OPENAI_MODEL on the server');
  const {rows:[lock]}=await db.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired",['supervisor-submit:'+id]);
  if(!lock.acquired) throw new Denied(409,'Another Supervisor task is being submitted');
  const {rows:[limit]}=await db.query("SELECT count(*)::int AS count FROM pilot.supervisor_runs WHERE company_id=$1 AND created_at>now()-interval '1 day'",[id]);
  if(limit.count>=20) throw new Denied(429,'Company Supervisor run limit reached');
  const profiles=await configuration(db,id);
  if(!profiles.some(agent=>agent.id==='supervisor'&&agent.enabled)||!profiles.some(agent=>agent.id!=='supervisor'&&agent.enabled))
   throw new Denied(409,'Enable the Workflow Supervisor and at least one specialist');
  await db.query('INSERT INTO pilot.supervisor_runs(company_id,id,actor,task,action) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[id,input.id,user.id,input.task,input.action]);
  const created=await readSupervisor(db,id,input.id);
  if(created?.actor!==user.id||created.task!==input.task||created.action!==input.action) throw new Denied(409,'Run identifier already used');
  return created;
 },201));
 app.get('/api/companies/:company/supervisor/:run',authenticated(async(req,db)=>{
  const id=await company(req,db,true);
  const run=await readSupervisor(db,id,uuid.parse(req.params.run));
  if(!run) throw new Denied(404,'Supervisor run unavailable');
  return run;
 }));
 app.post('/api/companies/:company/supervisor/:run/advance',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const run=await readSupervisor(db,id,uuid.parse(req.params.run));
  if(!run||run.actor!==user.id) throw new Denied(404,'Supervisor run unavailable');
  return run;
 }));
 app.post('/api/companies/:company/supervisor/:run/cancel',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const runId=uuid.parse(req.params.run);
  const run=await readSupervisor(db,id,runId);
  if(!run||run.actor!==user.id) throw new Denied(404,'Supervisor run unavailable');
  if(run.job?.status!=='queued') throw new Denied(409,'Only queued runs can be cancelled');
  const updated=await db.query(`UPDATE pilot.supervisor_jobs SET status='cancelled',outcome='confirmed',finished_at=now(),updated_at=now()
   WHERE company_id=$1 AND run_id=$2 AND status='queued'`,[id,runId]);
  if(!updated.rowCount) throw new Denied(409,'Only queued runs can be cancelled');
  return readSupervisor(db,id,runId);
 }));
 app.get('/api/companies/:company/approvals',authenticated(async(req,db)=>{
  const id=await company(req,db,true);
  return {canDecide:(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed,
   requests:(await db.query('SELECT * FROM pilot.approval_requests WHERE company_id=$1 ORDER BY created_at DESC LIMIT 100',[id])).rows};
 }));
 app.put('/api/companies/:company/approvals/:run',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed) throw new Denied(403,'Company administrator required');
  const run=uuid.parse(req.params.run);
  const input=decisionInput.parse(req.body);
  const {rows:[decision]}=await db.query(`UPDATE pilot.approval_requests SET status=$3,reason=$4,decided_by=$5,decided_at=now()
   WHERE company_id=$1 AND run_id=$2 AND status='pending' RETURNING *`,[id,run,input.status,input.reason,user.id]);
  if(!decision) throw new Denied(409,'No pending approval for this run');
  await audit(db,id,user.id,'approval.'+input.status,run);
  return decision;
 }));
 app.get('/api/workflow-catalog',authenticated(async(_req,db)=>{
  return (await db.query(`SELECT slug,version,category,title,description,default_path,event_kinds,action_key,min_verdict,template_path,status
   FROM pilot.workflow_definitions WHERE status='active' ORDER BY category,slug`)).rows;
 }));
 app.get('/api/companies/:company/workflows',authenticated(async(req,db)=>{
  const id=await company(req,db,true);
  const canManage=Boolean((await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed);
  return {configured:n8nConfigured(),connection:await n8nHealth(),canManage,
   catalog:(await db.query(`SELECT slug,version,category,title,action_key,default_path,min_verdict,event_kinds
    FROM pilot.workflow_definitions WHERE status='active' ORDER BY category,slug`)).rows,
   workflows:(await db.query(`SELECT id,name,path,enabled,definition_slug,definition_version,config,
    CASE WHEN $2 THEN n8n_workflow_ref ELSE NULL END AS n8n_workflow_ref
    FROM pilot.workflows WHERE company_id=$1 ORDER BY name`,[id,canManage])).rows,
   bindings:(await db.query(`SELECT action_key,workflow_id,enabled,max_attempts,timeout_seconds,payload_schema_version
    FROM pilot.workflow_action_bindings WHERE company_id=$1 ORDER BY action_key`,[id])).rows,
   runs:(await db.query(`SELECT r.id,r.task FROM pilot.supervisor_runs r JOIN pilot.supervisor_jobs j ON (j.company_id,j.run_id)=(r.company_id,r.id)
    WHERE r.company_id=$1 AND r.action='draft' AND r.suggested_action IS NULL AND j.status='completed' ORDER BY r.created_at DESC LIMIT 50`,[id])).rows,
   executions:(await db.query(`SELECT id,workflow_id,run_id,event_id,action_key,status,error,authorization_verdict,external_ref,updated_at
    FROM pilot.workflow_executions WHERE company_id=$1 ORDER BY created_at DESC LIMIT 50`,[id])).rows};
 }));
 app.post('/api/companies/:company/workflows/bindings/from-catalog',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed) throw new Denied(403,'Company administrator required');
  const input=z.object({definition_slug:z.string().regex(/^[a-z0-9_]{1,80}$/),version:z.number().int().min(1).max(1000).optional()}).parse(req.body);
  const {rows:[definition]}=await db.query(`SELECT slug,version,title,default_path,action_key,payload_schema_version
   FROM pilot.workflow_definitions WHERE slug=$1 AND status='active' AND ($2::int IS NULL OR version=$2)
   ORDER BY version DESC LIMIT 1`,[input.definition_slug,input.version??null]);
  if(!definition) throw new Denied(404,'Workflow catalog entry unavailable');
  const {rows:[existing]}=await db.query('SELECT id FROM pilot.workflows WHERE company_id=$1 AND path=$2',[id,definition.default_path]);
  const workflow=existing??(await db.query(`INSERT INTO pilot.workflows(company_id,name,path,definition_slug,definition_version)
   VALUES($1,$2,$3,$4,$5) RETURNING id,name,path,enabled,definition_slug,definition_version`,
   [id,definition.title,definition.default_path,definition.slug,definition.version])).rows[0];
  if(existing) await db.query(`UPDATE pilot.workflows SET definition_slug=coalesce(definition_slug,$3),definition_version=coalesce(definition_version,$4)
   WHERE company_id=$1 AND id=$2`,[id,existing.id,definition.slug,definition.version]);
  await db.query(`INSERT INTO pilot.workflow_action_bindings(company_id,action_key,workflow_id,enabled,payload_schema_version)
   VALUES($1,$2,$3,false,$4) ON CONFLICT(company_id,action_key) DO NOTHING`,
   [id,definition.action_key,workflow.id,definition.payload_schema_version]);
  const {rows:[binding]}=await db.query(`SELECT action_key,workflow_id,enabled,max_attempts,timeout_seconds
   FROM pilot.workflow_action_bindings WHERE company_id=$1 AND action_key=$2`,[id,definition.action_key]);
  await audit(db,id,user.id,'workflow.bound',workflow.id);
  return {workflow,binding};
 },201));
 app.get('/api/companies/:company/workflows/bindings',authenticated(async(req,db)=>{
  const id=await company(req,db,true);
  return (await db.query(`SELECT b.action_key,b.workflow_id,b.enabled,b.max_attempts,b.timeout_seconds,w.name,w.path,w.enabled AS workflow_enabled
   FROM pilot.workflow_action_bindings b JOIN pilot.workflows w ON (w.company_id,w.id)=(b.company_id,b.workflow_id)
   WHERE b.company_id=$1 ORDER BY b.action_key`,[id])).rows;
 }));
 app.put('/api/companies/:company/workflows/bindings/:actionKey',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed) throw new Denied(403,'Company administrator required');
  const actionKey=z.string().regex(/^[a-z0-9_]{1,80}$/).parse(req.params.actionKey);
  const input=z.object({
   workflow_id:uuid,
   enabled:z.boolean(),
   max_attempts:z.number().int().min(1).max(5).optional(),
   timeout_seconds:z.number().int().min(30).max(3600).optional(),
  }).parse(req.body);
  const {rows:[row]}=await db.query(`INSERT INTO pilot.workflow_action_bindings(company_id,action_key,workflow_id,enabled,max_attempts,timeout_seconds)
   VALUES($1,$2,$3,$4,coalesce($5,3),coalesce($6,300))
   ON CONFLICT(company_id,action_key) DO UPDATE SET workflow_id=EXCLUDED.workflow_id,enabled=EXCLUDED.enabled,
    max_attempts=coalesce($5,pilot.workflow_action_bindings.max_attempts),
    timeout_seconds=coalesce($6,pilot.workflow_action_bindings.timeout_seconds)
   RETURNING action_key,workflow_id,enabled,max_attempts,timeout_seconds`,
   [id,actionKey,input.workflow_id,input.enabled,input.max_attempts??null,input.timeout_seconds??null]);
  await audit(db,id,user.id,'workflow.bound',input.workflow_id);
  return row;
 }));
 app.post('/api/companies/:company/workflows',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const input=z.object({name:text,path:z.string().regex(/^[A-Za-z0-9_-]{1,120}$/),
   definition_slug:z.string().regex(/^[a-z0-9_]{1,80}$/).optional(),
   definition_version:z.number().int().min(1).max(1000).optional(),
   n8n_workflow_ref:z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/).optional(),
   config:z.record(z.string(),z.unknown()).optional()}).parse(req.body);
  if((input.definition_slug===undefined)!==(input.definition_version===undefined)) throw new Denied(400,'Catalog slug and version are set together');
  const {rows:[workflow]}=await db.query(`INSERT INTO pilot.workflows(company_id,name,path,definition_slug,definition_version,n8n_workflow_ref,config)
   VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING id,name,path,enabled,definition_slug,definition_version`,
   [id,input.name,input.path,input.definition_slug??null,input.definition_version??null,input.n8n_workflow_ref??null,JSON.stringify(input.config??{})]);
  await audit(db,id,user.id,'workflow.registered',workflow.id);
  return workflow;
 },201));
 app.put('/api/companies/:company/workflows/:workflow',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const workflow=uuid.parse(req.params.workflow);
  const input=z.object({
   enabled:z.boolean(),
   n8n_workflow_ref:z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/).nullable().optional(),
   config:z.record(z.string(),z.unknown()).optional(),
  }).parse(req.body);
  const {rows:[row]}=await db.query(`UPDATE pilot.workflows SET enabled=$3,
   n8n_workflow_ref=CASE WHEN $4::boolean THEN $5 ELSE n8n_workflow_ref END,
   config=CASE WHEN $6::boolean THEN $7::jsonb ELSE config END
   WHERE company_id=$1 AND id=$2 RETURNING id,enabled`,
   [id,workflow,input.enabled,input.n8n_workflow_ref!==undefined,input.n8n_workflow_ref??null,input.config!==undefined,JSON.stringify(input.config??{})]);
  if(!row) throw new Denied(404,'Editable workflow unavailable');
  await audit(db,id,user.id,'workflow.configured',workflow);
  return row;
 }));
 app.post('/api/companies/:company/workflows/:workflow/executions',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed) throw new Denied(403,'Company administrator required');
  if(!n8nConfigured()) throw new Denied(503,'Configure the n8n endpoint and signing secrets on the server');
  const workflow=uuid.parse(req.params.workflow);
  const input=z.object({id:uuid,run_id:uuid}).parse(req.body);
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['workflow:'+id+':'+input.id]);
  const {rows:[saved]}=await db.query('SELECT id,workflow_id,run_id,status FROM pilot.workflow_executions WHERE company_id=$1 AND id=$2',[id,input.id]);
  if(saved) {
   if(saved.workflow_id!==workflow||saved.run_id!==input.run_id)throw new Denied(409,'Execution identifier already used');
   return saved;
  }
  const {rows:[row]}=await db.query(`SELECT out_id AS id,out_workflow AS workflow_id,out_run AS run_id,out_status AS status
   FROM pilot.enqueue_workflow_execution($1,$2,'manual_draft_dispatch',$3,$4,NULL,NULL,NULL,NULL,$5,'manual_draft','{}'::jsonb)`,
   [id,input.id,workflow,input.run_id,input.id]);
  if(!row) throw new Denied(403,'Workflow execution was not authorized');
  await audit(db,id,user.id,'workflow.queued',row.id);
  return row;
 },201));
 app.get('/api/companies/:company/operations/assignees',authenticated(async(req,db)=>{
  const id=await company(req,db,true);
  return (await db.query('SELECT * FROM pilot.assignees($1)',[id])).rows;
 }));
 const providerBase='/api/companies/:company/providers/:account';
 app.get(providerBase,authenticated(async(req,db)=>{
  const id=await company(req,db);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed) throw new Denied(403,'Company administrator required');
  return (await db.query(`SELECT id,CASE WHEN state='connected' AND expires_at<=now() THEN 'expired' ELSE state END AS state,
   scopes,expires_at,message,checked_at FROM pilot.provider_checks WHERE company_id=$1 AND account_id=$2 ORDER BY id DESC LIMIT 25`,
   [id,uuid.parse(req.params.account)])).rows;
 }));
 app.post(providerBase,authenticated(async(req,db,user)=>{
  const id=await company(req,db);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed) throw new Denied(403,'Company administrator required');
  const accountId=uuid.parse(req.params.account);
  const action=z.enum(['verify','disconnect']).parse(req.body.action);
  const {rows:[account]}=await db.query('SELECT id,kind,platform,external_id FROM pilot.channel_accounts WHERE company_id=$1 AND id=$2',[id,accountId]);
  if(!account)throw new Denied(404,'Provider account unavailable');
  const result=action==='verify'?await verifyProviderAccount(account):
   {state:'disconnected',scopes:[],expiresAt:null,message:'Disconnected locally. Revoke the credential at the provider and remove it from the server.'};
  await db.query('INSERT INTO pilot.provider_checks(company_id,account_id,state,scopes,expires_at,message) VALUES($1,$2,$3,$4,$5,$6)',
   [id,accountId,result.state,result.scopes,result.expiresAt,result.message]);
  await audit(db,id,user.id,'provider.'+action,accountId);
  return result;
 }));
 app.get(providerBase+'/snapshots',authenticated(async(req,db)=>{
  const id=await company(req,db);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed) throw new Denied(403,'Company administrator required');
  return (await db.query('SELECT id,data,recorded_at FROM pilot.provider_snapshots WHERE company_id=$1 AND account_id=$2 ORDER BY recorded_at DESC LIMIT 10',
   [id,uuid.parse(req.params.account)])).rows;
 }));
 app.post(providerBase+'/snapshots',authenticated(async(req,db,user)=>{
  const id=await company(req,db);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed) throw new Denied(403,'Company administrator required');
  const accountId=uuid.parse(req.params.account);
  const {rows:[account]}=await db.query('SELECT id,kind,platform,external_id FROM pilot.channel_accounts WHERE company_id=$1 AND id=$2',[id,accountId]);
  if(!account)throw new Denied(404,'Provider account unavailable');
  const {rows:[check]}=await db.query('SELECT state,expires_at<=now() AS expired FROM pilot.provider_checks WHERE company_id=$1 AND account_id=$2 ORDER BY id DESC LIMIT 1',[id,accountId]);
  if(check?.state!=='connected'||check.expired)throw new Denied(409,'Verify account read access first');
  const data=await readAdvertisingSnapshot(account);
  if(!data) {
   await audit(db,id,user.id,'provider.snapshot_failed',accountId);
   return {status:'failed',error:'Meta did not return a verified advertising snapshot'};
  }
  const {rows:[snapshot]}=await db.query('INSERT INTO pilot.provider_snapshots(company_id,account_id,data) VALUES($1,$2,$3) RETURNING id,data,recorded_at',[id,accountId,JSON.stringify(data)]);
  await audit(db,id,user.id,'provider.snapshot_synced',accountId);
  return {status:'recorded',snapshot};
 }));
 app.get('/api/companies/:company/operations/sales-summary',authenticated(async(req,db)=>{
  const id=await company(req,db,true);
  return (await db.query(`SELECT currency,count(*)::int AS leads,count(*) FILTER(WHERE stage='won')::int AS won,
   coalesce(sum(value_minor) FILTER(WHERE stage='won'),0)::text AS won_minor FROM pilot.leads WHERE company_id=$1 GROUP BY currency ORDER BY currency`,[id])).rows;
 }));
 app.get('/api/companies/:company/operations/subscription',authenticated(async(req,db)=>{
  const id=await company(req,db);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed) throw new Denied(403,'Company administrator required');
  return {subscription:(await db.query('SELECT s.*,p.label,p.member_limit,p.daily_execution_limit,p.knowledge_bytes FROM pilot.subscriptions s JOIN pilot.plans p ON p.id=s.plan_id WHERE s.company_id=$1',[id])).rows[0],
   usage:(await db.query('SELECT * FROM pilot.subscription_usage($1)',[id])).rows[0],
   history:(await db.query('SELECT event,recorded_at FROM pilot.billing_history WHERE company_id=$1 ORDER BY id DESC LIMIT 50',[id])).rows,
   providerEvents:(await db.query('SELECT provider,event_id,category,state,occurred_at FROM pilot.billing_events WHERE company_id=$1 ORDER BY occurred_at DESC,event_id DESC LIMIT 50',[id])).rows};
 }));
 app.get('/api/companies/:company/operations/catalog.csv',authenticated(async(req,db)=>{
  return exportProducts(db,await company(req,db,true));
 }));
 app.post('/api/companies/:company/operations/catalog.csv',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const csv=z.string().min(1).max(28000).parse(req.body.csv);
  let result;
  try {result=await importProducts(db,id,csv);} catch(error) {
   if(error instanceof Error&&error.message.startsWith('CSV columns'))throw new Denied(400,error.message);
   throw error;
  }
  await audit(db,id,user.id,'catalog.imported',id);
  return result;
 },201));
 app.get('/api/companies/:company/operations/:resource',authenticated(async(req,db)=>{
  const resource=resourceKey.parse(req.params.resource);
  return listRecords(db,await company(req,db,true),resource,listInput.parse(req.query));
 }));
 app.post('/api/companies/:company/operations/:resource',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const resource=resourceKey.parse(req.params.resource);
  const row=await writeRecord(db,id,resource,req.body);
  if(!row) throw new Denied(405,'Creation is unavailable for this record type');
  await audit(db,id,user.id,resource+'.created',row.id);
  return row;
 },201));
 app.put('/api/companies/:company/operations/:resource/:record',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const resource=resourceKey.parse(req.params.resource);
  const row=await writeRecord(db,id,resource,req.body,uuid.parse(req.params.record));
  if(!row) throw new Denied(404,'Editable record unavailable');
  await audit(db,id,user.id,resource+'.updated',row.id);
  return row;
 }));
 app.post('/api/companies/:company/operations/review/:resource/:record',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const resource=z.enum(['social_posts','ad_campaigns','messages']).parse(req.params.resource);
  const record=uuid.parse(req.params.record);
  const action=resource==='social_posts'?'publish':resource==='messages'?'sensitive_message':z.enum(['launch_ads','ad_budget']).parse(req.body.action);
  const {rows:[saved]}=await db.query('SELECT * FROM pilot.'+resource+' WHERE company_id=$1 AND id=$2',[id,record]);
  if(!saved||(resource==='messages'&&saved.kind!=='draft')) throw new Denied(404,'Reviewable draft unavailable');
  const title='Review '+resource+' '+record;
  const proposal=JSON.stringify(saved,null,2);
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['review:'+id+':'+record]);
  const {rows:[pending]}=await db.query(`SELECT r.id FROM pilot.supervisor_runs r JOIN pilot.approval_requests a
   ON (r.company_id,r.id)=(a.company_id,a.run_id) WHERE r.company_id=$1 AND r.task=$2 AND a.action=$3 AND a.proposal=$4 AND a.status='pending' LIMIT 1`,
   [id,title,action,proposal]);
  if(pending)return pending;
  const {rows:[run]}=await db.query(`INSERT INTO pilot.supervisor_runs(company_id,id,actor,task,action,status,output)
   VALUES($1,gen_random_uuid(),$2,$3,$4,'approval_required',$5) RETURNING id`,[id,user.id,title,action,proposal]);
  await db.query('INSERT INTO pilot.approval_requests(company_id,run_id,action,proposal) VALUES($1,$2,$3,$4)',[id,run.id,action,proposal]);
  await audit(db,id,user.id,'review.requested',record);
  return run;
 },201));
 app.post('/api/companies/:company/operations/products/:record/price-review',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const productId=uuid.parse(req.params.record);
  const suggested=quantity.parse(req.body.price_minor);
  const {rows:[product]}=await db.query('SELECT id,name,price_minor,currency FROM pilot.products WHERE company_id=$1 AND id=$2',[id,productId]);
  if(!product) throw new Denied(404,'Product unavailable');
  if(suggested===product.price_minor)throw new Denied(400,'Choose a different selling price');
  const proposal=JSON.stringify({product:product.name,currency:product.currency,previous_minor:product.price_minor,proposed_minor:suggested},null,2);
  const {rows:[run]}=await db.query(`INSERT INTO pilot.supervisor_runs(company_id,id,actor,task,action,status,output)
   VALUES($1,gen_random_uuid(),$2,$3,'product_price','approval_required',$4) RETURNING id`,[id,user.id,'Review selling price for '+product.name,proposal]);
  await db.query('INSERT INTO pilot.price_proposals VALUES($1,$2,$3,$4,$5)',[id,run.id,productId,product.price_minor,suggested]);
  await db.query("INSERT INTO pilot.approval_requests(company_id,run_id,action,proposal) VALUES($1,$2,'product_price',$3)",[id,run.id,proposal]);
  await audit(db,id,user.id,'product.price_requested',productId);
  return run;
 },201));
 app.get('/api/companies/:company/operations/social/:post/delivery',authenticated(async(req,db)=>{
  const id=await company(req,db,true);
  const post=uuid.parse(req.params.post);
  const {rows:[delivery]}=await db.query('SELECT status,scheduled_for,provider_id,error,updated_at FROM pilot.social_deliveries WHERE company_id=$1 AND post_id=$2',[id,post]);
  const {rows:approvals}=await db.query(`SELECT a.run_id FROM pilot.approval_requests a JOIN pilot.supervisor_runs r
   ON (r.company_id,r.id)=(a.company_id,a.run_id)
   WHERE a.company_id=$1 AND a.status='approved' AND a.action='publish' AND r.task=$2 ORDER BY a.decided_at DESC LIMIT 10`,[id,'Review social_posts '+post]);
  return {enabled:socialPublishingEnabled(),delivery,approvals,
   canQueue:(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed};
 }));
 app.post('/api/companies/:company/operations/social/:post/delivery',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  if(!socialPublishingEnabled())throw new Denied(503,'Facebook publishing is disabled on the server');
  const post=uuid.parse(req.params.post);
  const review=uuid.parse(req.body.review);
  const {rows:[result]}=await db.query('SELECT pilot.queue_social($1,$2,$3) AS queued',[id,post,review]);
  if(!result.queued)throw new Denied(409,'Publishing requires an unchanged approved text draft and a verified Facebook Page with publish scopes');
  await audit(db,id,user.id,'social.publish_queued',post);
  return result;
 },201));
 app.post('/api/companies/:company/operations/social/:post/provider-status',authenticated(async(req,db)=>{
  const id=await company(req,db);
  if(!(await db.query('SELECT pilot.can_approve($1) AS allowed',[id])).rows[0].allowed)throw new Denied(403,'Company administrator required');
  const post=uuid.parse(req.params.post);
  const {rows:[record]}=await db.query(`SELECT c.id,c.kind,c.platform,c.external_id,d.provider_id FROM pilot.social_deliveries d
   JOIN pilot.channel_accounts c ON (c.company_id,c.id)=(d.company_id,d.account_id)
   WHERE d.company_id=$1 AND d.post_id=$2 AND d.status='published'`,[id,post]);
  if(!record)throw new Denied(404,'Confirmed provider post unavailable');
  const result=await verifyPublishedPost(record,record.provider_id);
  if(!result)throw new Denied(503,'Meta could not verify the saved post');
  return result;
 }));
 app.post('/api/companies/:company/operations/social/:post/cancel',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const post=uuid.parse(req.params.post);
  const {rows:[record]}=await db.query('SELECT pilot.cancel_social($1,$2) AS cancelled',[id,post]);
  if(!record.cancelled)throw new Denied(409,'Only company administrators can cancel a queued post');
  await audit(db,id,user.id,'social.publish_cancelled',post);
  return record;
 }));
 async function runBusinessDraft(db:PoolClient,id:string,actor:string,agent:'support'|'advertising',prompt:string) {
  const config=(await configuration(db,id)).find(profile=>profile.id===agent);
  if(!config?.enabled) throw new Denied(409,'Enable the requested agent first');
  if(!modelAvailable()) throw new Denied(503,'Configure OpenAI before running the agent');
  const {rows:[execution]}=await db.query(`INSERT INTO pilot.agent_runs(company_id,id,agent,actor,prompt,provider,status,model)
   VALUES($1,gen_random_uuid(),$2,$3,$4,'openai','running',$5) RETURNING id`,[id,agent,actor,prompt,process.env.OPENAI_MODEL]);
  let result;
  try {result=await executeAgent(db,id,agent,{id:execution.id,provider:'openai',prompt},config);}
  catch(error) {
   const message=engineError(error);
   await db.query("UPDATE pilot.agent_runs SET status='failed',error=$3,output=$3,finished_at=now() WHERE company_id=$1 AND id=$2",[id,execution.id,message]);
   return {status:'failed' as const,error:message};
  }
  await db.query("UPDATE pilot.agent_runs SET status='completed',output=$3,tokens=$4,finished_at=now() WHERE company_id=$1 AND id=$2",
   [id,execution.id,result.output,result.tokens]);
  return {status:'completed' as const,output:result.output};
 }
 app.post('/api/companies/:company/operations/advertising/:campaign/analyze',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const campaignId=uuid.parse(req.params.campaign);
  const {rows:[campaign]}=await db.query('SELECT title,objective,targeting,budget_minor,currency FROM pilot.ad_campaigns WHERE company_id=$1 AND id=$2',[id,campaignId]);
  if(!campaign)throw new Denied(404,'Campaign unavailable');
  const {rows:observations}=await db.query(`SELECT observed_on,impressions,clicks,spend_minor,conversions,source FROM pilot.ad_metrics
   WHERE company_id=$1 AND campaign_id=$2 ORDER BY observed_on DESC,id DESC LIMIT 25`,[id,campaignId]);
  return runBusinessDraft(db,id,user.id,'advertising','Analyze actual observations, identify missing metrics, and recommend next steps. '+JSON.stringify({campaign,observations}).slice(0,8000));
 },201));
 app.post('/api/companies/:company/operations/inbox/:conversation/draft',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const conversation=uuid.parse(req.params.conversation);
  const {rows:[source]}=await db.query('SELECT subject FROM pilot.conversations WHERE company_id=$1 AND id=$2',[id,conversation]);
  if(!source) throw new Denied(404,'Conversation unavailable');
  const {rows:messages}=await db.query(`SELECT kind,body FROM pilot.messages WHERE company_id=$1 AND conversation_id=$2 AND kind<>'draft'
   ORDER BY created_at DESC,id DESC LIMIT 10`,[id,conversation]);
  const prompt='Draft a reply using this conversation, with the latest message first. '+JSON.stringify({subject:source.subject,messages}).slice(0,6000);
  const result=await runBusinessDraft(db,id,user.id,'support',prompt);
  if(result.status==='failed')return result;
  const {output}=result;
  const {rows:[draft]}=await db.query("INSERT INTO pilot.messages(company_id,conversation_id,kind,body) VALUES($1,$2,'draft',$3) RETURNING *",[id,conversation,output]);
  await audit(db,id,user.id,'inbox.drafted',draft.id);
  return draft;
 },201));
 app.get('/api/companies/:company/:section',authenticated(async(req,db)=>{
  const id=await company(req,db);
  const section=z.enum(['brands','products','audit']).parse(req.params.section);
  if(section==='audit') await company(req,db,true);
  const fields=section==='products'?'company_id,id,brand_id,sku,name,price_minor,currency,quantity':'*';
  return (await db.query('SELECT '+fields+' FROM pilot.'+section+' WHERE company_id=$1 ORDER BY id DESC LIMIT 200',[id])).rows;
 }));
 app.post('/api/companies/:company/brands',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const {name,voice}=z.object({name:text,voice:text}).parse(req.body);
  const {rows:[brand]}=await db.query('INSERT INTO pilot.brands(company_id,name,voice) VALUES($1,$2,$3) RETURNING *',[id,name,voice]);
  await audit(db,id,user.id,'brand.created',brand.id);
  return brand;
 },201));
 app.post('/api/companies/:company/products',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const p=z.object({brand_id:uuid,sku:text,name:text,price_minor:quantity,currency:z.string().regex(/^[A-Z]{3}$/),quantity}).parse(req.body);
  const {rows:[product]}=await db.query('INSERT INTO pilot.products(company_id,brand_id,sku,name,price_minor,currency,quantity) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[id,p.brand_id,p.sku,p.name,p.price_minor,p.currency,p.quantity]);
  await audit(db,id,user.id,'product.created',product.id);
  return product;
 },201));
 app.patch('/api/companies/:company/products/:product',authenticated(async(req,db,user)=>{
  const id=await company(req,db,true);
  const {rows:[product]}=await db.query('UPDATE pilot.products SET quantity=$1 WHERE company_id=$2 AND id=$3 RETURNING *',[z.object({quantity}).parse(req.body).quantity,id,uuid.parse(req.params.product)]);
  if(!product) throw new Denied(404,'Product unavailable');
  await audit(db,id,user.id,'stock.updated',product.id);
  return product;
 }));
 app.use('/api',(_req,res)=>res.status(404).json({error:'Endpoint unavailable'}));
 app.use((error: unknown,_req:Request,res:Response,_next:NextFunction)=>{
  if(error instanceof Denied) return res.status(error.status).json({error:error.message});
  if(error instanceof DocumentError) return res.status(error.status).json({error:error.message});
  if(error instanceof ModelError) return res.status(503).json({error:error.message});
  if(error instanceof z.ZodError) return res.status(400).json({error:'Check required fields and formats'});
  const code=(error as {code?:string,type?:string}).code;
  if(code==='42501') return res.status(403).json({error:'Insufficient permissions'});
  if(code==='P0001'&&error instanceof Error&&(error.message.startsWith('Company ')||error.message==='Execution identifier already used')) return res.status(409).json({error:error.message});
  if(code==='23505') return res.status(409).json({error:'Record already exists'});
  if(code==='23503') return res.status(400).json({error:'Referenced record unavailable'});
  if((error as {type?:string}).type==='entity.parse.failed') return res.status(400).json({error:'Malformed JSON'});
  if((error as {type?:string}).type==='entity.too.large') return res.status(413).json({error:'Request too large'});
  console.error('Request failed',code ?? (error instanceof Error ? error.name : 'unknown'));
  res.status(500).json({error:'Request failed'});
 });
 return app;
}
