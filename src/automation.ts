import {createHmac,timingSafeEqual} from 'node:crypto';
import type {Pool} from 'pg';
import {z} from 'zod';
export const callbackInput=z.object({company:z.uuid(),execution:z.uuid(),status:z.enum(['completed','failed']),error:z.string().max(300).optional()});
export function verifyCallback(timestamp:string|undefined,signature:string|undefined,raw:Buffer|undefined) {
 const key=process.env.N8N_CALLBACK_SECRET;
 if(!key||!raw||!timestamp||!/^\d{10}$/.test(timestamp)||!signature||!/^[a-f0-9]{64}$/i.test(signature)||Math.abs(Date.now()/1000-Number(timestamp))>300)return false;
 const provided=Buffer.from(signature,'hex');
 const expected=createHmac('sha256',key).update(timestamp+'.').update(raw).digest();
 return provided.length===expected.length&&timingSafeEqual(provided,expected);
}
function config() {
 const secret=process.env.N8N_OUTBOUND_SECRET;
 const base=process.env.N8N_WEBHOOK_BASE_URL;
 if(!secret||!base||!process.env.N8N_CALLBACK_SECRET)return null;
 try {
  const url=new URL(base);
  if(url.username||url.password||url.search||url.hash)return null;
  if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))return null;
  if(!url.pathname.endsWith('/'))url.pathname+='/';
  return {url,secret};
 } catch{return null;}
}
export const n8nConfigured=()=>Boolean(config());
type Health={state:'disconnected'|'connected'|'error';message:string;checkedAt:string|null};
let cached:{url:string;expires:number;result:Promise<Health>}|undefined;
export function n8nHealth():Promise<Health> {
 const connection=config();
 if(!connection)return Promise.resolve({state:'disconnected',message:'Configure the webhook endpoint and signing secrets',checkedAt:null});
 let url:URL;
 try {url=new URL(process.env.N8N_HEALTH_URL??'/healthz/readiness',connection.url);}
 catch {return Promise.resolve({state:'error',message:'Invalid readiness URL',checkedAt:null});}
 if(url.origin!==connection.url.origin||url.username||url.password||url.search||url.hash)
  return Promise.resolve({state:'error',message:'Readiness URL must be on the webhook origin',checkedAt:null});
 if(cached?.url===url.href&&cached.expires>Date.now())return cached.result;
 const result=(async():Promise<Health>=>{
  let message='Instance readiness request failed';
  for(let attempt=0;attempt<2;attempt++) {
   try {
    const reply=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(1500)});
    await reply.body?.cancel();
    if(reply.status===200)return {state:'connected',message:'Instance ready; workflow authentication is verified separately',checkedAt:new Date().toISOString()};
    message='Readiness returned HTTP '+reply.status;
    if(reply.status<500)break;
   } catch { /* retry a failed read-only check once */ }
  }
  return {state:'error',message,checkedAt:new Date().toISOString()};
 })();
 cached={url:url.href,expires:Date.now()+15000,result};
 return result;
}
export async function processWorkflow(pool:Pool) {
 const connection=config();
 if(!connection)return;
 const {rows:[job]}=await pool.query('SELECT * FROM pilot.claim_workflow()');
 if(!job)return;
 const body=JSON.stringify({company:job.company,execution:job.execution,supervisor:job.supervisor});
 const timestamp=String(Math.floor(Date.now()/1000));
 let status='uncertain',err:string|null='Dispatch outcome could not be confirmed';
 try {
  for(let attempt=0;attempt<2;attempt++) {
   const reply=await fetch(new URL(job.path,connection.url),{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{'Content-Type':'application/json','Idempotency-Key':job.execution,'X-Pilot-Timestamp':timestamp,
     'X-Pilot-Signature':createHmac('sha256',connection.secret).update(timestamp+'.'+body).digest('hex')},body});
   const retryAfter=reply.headers.get('retry-after');
   await reply.body?.cancel();
   if(reply.status===429&&attempt===0&&retryAfter!==null&&/^\d+$/.test(retryAfter)&&Number(retryAfter)<=2) {
    await new Promise(resolve=>setTimeout(resolve,Number(retryAfter)*1000));
    continue;
   }
   if(reply.ok){status='accepted';err=null;}
   else if(reply.status>=400&&reply.status<500){status='failed';err='Webhook rejected dispatch (HTTP '+reply.status+')';}
   break;
  }
 } catch { /* preserve the uncertain outcome without sending again */ }
 await pool.query('SELECT pilot.finish_workflow($1,$2,$3,$4)',[job.company,job.execution,status,err]);
}
