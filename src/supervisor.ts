import type { PoolClient } from 'pg';
import { z } from 'zod';
import { configuration, executeAgent } from './agents.ts';
import { draft, ModelError } from './model.ts';

export const sensitiveActions=['publish','launch_ads','ad_budget','product_price','refund','sensitive_message','destructive','financial'] as const;
export const supervisorInput=z.object({id:z.uuid(),task:z.string().trim().min(1).max(2000),action:z.enum(['draft',...sensitiveActions])});
export const decisionInput=z.object({
 status:z.enum(['approved','rejected','changes_requested']),reason:z.string().trim().max(1000),
}).refine(value=>value.status==='approved'||value.reason.length>0);
const planSchema=z.object({
 action:z.enum(sensitiveActions).nullable(),
 steps:z.array(z.object({agent:z.string(),task:z.string().min(1).max(600),dependencies:z.array(z.number().int().nonnegative()).max(4)})).min(1).max(5),
});
const planFormat={
 type:'json_schema',name:'supervisor_plan',strict:true, schema:{
  type:'object',additionalProperties:false,required:['action','steps'],properties:{
   action:{type:['string','null'],enum:[...sensitiveActions,null]},
   steps:{type:'array',items:{type:'object',additionalProperties:false,required:['agent','task','dependencies'],
    properties:{agent:{type:'string'},task:{type:'string'},dependencies:{type:'array',items:{type:'integer'}}},
   }},
  },
 },
};
export const engineError=(error:unknown)=>error instanceof ModelError ? error.message : 'Execution failed or returned an invalid plan.';
type Step={position:number;agent:string;task:string;dependencies:number[];status:string;output:string|null;context_access:number};

export async function readSupervisor(db:PoolClient,company:string,id:string) {
 const {rows:[run]}=await db.query('SELECT * FROM pilot.supervisor_runs WHERE company_id=$1 AND id=$2',[company,id]);
 if(!run)return null;
 const {rows:steps}=await db.query<Step>('SELECT * FROM pilot.supervisor_steps WHERE company_id=$1 AND run_id=$2 ORDER BY position',[company,id]);
 const {rows:[approval]}=await db.query('SELECT * FROM pilot.approval_requests WHERE company_id=$1 AND run_id=$2',[company,id]);
 const {rows:[job]}=await db.query(`SELECT status,attempts,current_stage,current_step,error,outcome,started_at,updated_at,finished_at
  FROM pilot.supervisor_jobs WHERE company_id=$1 AND run_id=$2`,[company,id]);
 const {rows:operations}=await db.query(`SELECT operation_key,provider,stage,step,status,error,started_at,finished_at
  FROM pilot.provider_operations WHERE company_id=$1 AND run_id=$2 ORDER BY started_at`,[company,id]);
 return {...run,steps,approval,job,operations};
}

export async function advanceSupervisor(db:PoolClient,company:string,id:string,actor:string) {
 const {rows:[{locked}]}=await db.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS locked",['supervisor:'+company+':'+id]);
 const run=await readSupervisor(db,company,id);
 if(!run || run.actor!==actor) return null;
 if(!locked || !['planning','executing','synthesizing'].includes(run.status)) return run;
 let step:Step|undefined;
 let tokens=0;
 try {
  const profiles=await configuration(db,company);
  if(!profiles.find(agent=>agent.id==='supervisor')?.enabled) throw new ModelError('The Workflow Supervisor is disabled.');
  const available=profiles.filter(agent=>agent.id!=='supervisor'&&agent.enabled);
  if(run.status==='planning') {
   if(!available.length) throw new ModelError('Enable at least one specialist before submitting a Supervisor task.');
   const reply=await draft('Plan 1 to 5 specialist tasks. Use only enabled agent IDs. Dependencies are unique zero-based indices of earlier tasks. Set action to a sensitive action when the user requests an external or financial action, or null for internal drafts. Do not claim to execute actions.',
    {task:run.task,requestedAction:run.action,enabled:available.map(({id,description})=>({id,description}))},planFormat);
   tokens=reply.tokens;
   const plan=planSchema.parse(JSON.parse(reply.output));
   plan.steps.forEach((item,index)=>{
    if(!available.some(agent=>agent.id===item.agent) || item.dependencies.some(dep=>dep>=index) || new Set(item.dependencies).size!==item.dependencies.length)
     throw new ModelError('The Supervisor returned an unauthorized agent or invalid dependency.');
   });
   for(const [index,item] of plan.steps.entries()) await db.query(
    'INSERT INTO pilot.supervisor_steps(company_id,run_id,position,agent,task,dependencies) VALUES($1,$2,$3,$4,$5,$6)',
    [company,id,index,item.agent,item.task,item.dependencies]);
   await db.query("UPDATE pilot.supervisor_runs SET status='executing',suggested_action=$3,tokens=tokens+$4,updated_at=now() WHERE company_id=$1 AND id=$2",[company,id,plan.action,tokens]);
  } else if(run.status==='executing') {
   step=run.steps.find((item:Step)=>item.status==='pending');
   if(!step) throw new ModelError('No runnable step was found.');
   const profile=available.find(agent=>agent.id===step!.agent);
   if(!profile) throw new ModelError('The assigned specialist is disabled.');
   const dependencies=step.dependencies.map(dep=>run.steps[dep] as Step);
   if(dependencies.some(dep=>dep.status!=='completed')) throw new ModelError('A prerequisite did not complete.');
   const access=(profile.catalog_access?1:0)|(profile.knowledge_access?2:0);
   const inherited=dependencies.reduce((bits,dep)=>bits|dep.context_access,0);
   if((access&inherited)!==inherited) throw new ModelError('The specialist lacks a dependency’s data permissions.');
   const {output,tokens:used}=await executeAgent(db,company,step.agent,{id,prompt:step.task,provider:'openai'},profile,
    dependencies.map(({agent,task,output})=>({agent,task,output:output?.slice(0,2400)})));
   tokens=used;
   await db.query("UPDATE pilot.supervisor_steps SET status='completed',output=$4,tokens=$5,context_access=$6,finished_at=now() WHERE company_id=$1 AND run_id=$2 AND position=$3",[company,id,step.position,output,tokens,access]);
   const next=run.steps.some((item:Step)=>item.position!==step!.position&&item.status==='pending')?'executing':'synthesizing';
   await db.query('UPDATE pilot.supervisor_runs SET status=$3,tokens=tokens+$4,updated_at=now() WHERE company_id=$1 AND id=$2',[company,id,next,tokens]);
  } else {
   const reply=await draft('Combine the specialist drafts into one internal response. Compare inconsistencies and identify unsupported claims. All external actions are proposals awaiting review. State which inputs are missing.',
    {task:run.task,action:run.action,results:run.steps.map(({agent,output}:Step)=>({agent,output:output?.slice(0,3000)}))});
   tokens=reply.tokens;
   const action=run.action==='draft'?run.suggested_action:run.action;
   if(action) await db.query('INSERT INTO pilot.approval_requests(company_id,run_id,action,proposal) VALUES($1,$2,$3,$4)',[company,id,action,reply.output]);
   await db.query('UPDATE pilot.supervisor_runs SET status=$3,output=$4,tokens=tokens+$5,updated_at=now() WHERE company_id=$1 AND id=$2',
    [company,id,action?'approval_required':'completed',reply.output,tokens]);
  }
 } catch(error) {
  const message=engineError(error);
  if(step) await db.query("UPDATE pilot.supervisor_steps SET status='failed',error=$4,finished_at=now() WHERE company_id=$1 AND run_id=$2 AND position=$3",[company,id,step.position,message]);
  await db.query("UPDATE pilot.supervisor_runs SET status='failed',error=$3,tokens=tokens+$4,updated_at=now() WHERE company_id=$1 AND id=$2",[company,id,message,tokens]);
 }
 return readSupervisor(db,company,id);
}
