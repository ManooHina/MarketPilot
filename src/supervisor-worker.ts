import type { Pool } from 'pg';
import { modelAvailable } from './model.ts';
import { advanceSupervisor } from './supervisor.ts';
import { processApprovedWorkflows, processWorkflow, reapWorkflowExecutions } from './automation.ts';
import {processSocialDelivery} from './providers.ts';
import { processBusinessTask } from './orchestration.ts';

type Claim={tenant:string;run:string;submitter:string;operation:string};
const autonomousModelAllowed=()=>process.env.ENABLE_AUTONOMOUS_MODEL_REVIEWS==='1'&&modelAvailable();

export async function processSupervisorStage(pool:Pool) {
 if(!modelAvailable()) return false;
 const {rows:[claim]}=await pool.query<Claim>('SELECT * FROM pilot.claim_supervisor()');
 if(!claim)return false;
 const db=await pool.connect();
 let discard=false;
 try {
  await db.query('BEGIN');
  await db.query("SELECT set_config('pilot.actor',$1,true)",[claim.submitter]);
  const active=await db.query(`SELECT 1 FROM pilot.supervisor_jobs WHERE company_id=$1 AND run_id=$2
   AND lease=$3 AND status='running' AND leased_until>clock_timestamp() FOR UPDATE`,[claim.tenant,claim.run,claim.operation]);
  if(active.rowCount) {
   const {rows:[policy]}=await db.query('SELECT pilot.autonomy_job_allowed($1,$2,$3) AS allowed',[claim.tenant,claim.run,autonomousModelAllowed()]);
   if(!policy.allowed) {
    const message='Autonomous model authorization withdrawn before dispatch';
    await db.query("UPDATE pilot.provider_operations SET status='failed',error=$4,finished_at=now() WHERE (company_id,run_id,operation_key)=($1,$2,$3)",[claim.tenant,claim.run,claim.operation,message]);
    await db.query("UPDATE pilot.supervisor_jobs SET status='cancelled',error=$4,outcome='confirmed',lease=NULL,leased_until=NULL,finished_at=now(),updated_at=now() WHERE (company_id,run_id,lease)=($1,$2,$3)",[claim.tenant,claim.run,claim.operation,message]);
    await db.query('COMMIT');
    return true;
   }
   const run=await advanceSupervisor(db,claim.tenant,claim.run,claim.submitter);
   if(!run) throw new Error('Supervisor job is no longer accessible');
   const status=run.status==='approval_required'?'awaiting_approval':
    ['completed','failed'].includes(run.status)?run.status:'queued';
   const uncertain=run.status==='failed'&&run.error?.includes('provider outcome is unknown');
   await db.query(`UPDATE pilot.provider_operations SET status=$4,error=$5,finished_at=now()
    WHERE (company_id,run_id,operation_key)=($1,$2,$3)`,[claim.tenant,claim.run,claim.operation,
    uncertain?'uncertain':run.status==='failed'?'failed':'completed',run.error]);
   await db.query(`UPDATE pilot.supervisor_jobs SET status=$4,error=$5,outcome=$6,lease=NULL,leased_until=NULL,
    updated_at=now(),finished_at=CASE WHEN $4 IN ('completed','failed') THEN now() END
    WHERE (company_id,run_id,lease)=($1,$2,$3)`,[claim.tenant,claim.run,claim.operation,status,run.error,
     uncertain?'uncertain':status==='failed'||status==='completed'?'confirmed':null]);
  }
  await db.query('COMMIT');
  return true;
 } catch(error) {
  try {await db.query('ROLLBACK');} catch {discard=true;}
  throw error;
 } finally {db.release(discard);}
}

export function startSupervisorWorker(pool:Pool) {
 let stopped=false;
 let nextNotifications=0;
 let timer:ReturnType<typeof setTimeout>|undefined;
 const poll=async()=>{
  let progressed=false;
  try {
   const {rows:[cycle]}=await pool.query('SELECT pilot.run_business_cycle($1) AS progressed',[autonomousModelAllowed()]);
   progressed=cycle.progressed;
  } catch {console.error('Autonomous business cycle failed; its database changes were rolled back');}
  if(Date.now()>=nextNotifications) {
   nextNotifications=Date.now()+60000;
   try {
    await pool.query('SELECT pilot.notify_followups()');
    await reapWorkflowExecutions(pool);
    await pool.query('DELETE FROM pilot.sessions WHERE digest IN (SELECT digest FROM pilot.sessions WHERE expires_at<now() ORDER BY expires_at LIMIT 500)');
   } catch {console.error('Periodic notification or session maintenance failed');}
  }
  try {progressed=(await processBusinessTask(pool))||progressed;}
  catch {console.error('Orchestration task worker failed; PostgreSQL retains the task for retry or failure marking.');}
  try {progressed=(await processApprovedWorkflows(pool))||progressed;}
  catch {console.error('Approved workflow enqueue failed; PostgreSQL retains the approval for a later attempt.');}
  try {await processWorkflow(pool);}
  catch {console.error('Workflow worker could not confirm dispatch. PostgreSQL will recover the record.');}
  try {await processSocialDelivery(pool);}
  catch {console.error('Publishing worker could not confirm dispatch. PostgreSQL will recover the record.');}
  try {progressed=(await processSupervisorStage(pool))||progressed;}
  catch {console.error('Supervisor worker could not confirm a stage. PostgreSQL will recover the lease.');}
  if(!stopped) timer=setTimeout(()=>void poll(),progressed?25:1000).unref();
 };
 timer=setTimeout(()=>void poll(),0).unref();
 return ()=>{stopped=true;clearTimeout(timer);};
}
