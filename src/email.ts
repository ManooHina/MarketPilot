import {createHmac,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';

export const emailAvailable=()=>Boolean(process.env.RESEND_API_KEY&&process.env.MARKETPILOT_EMAIL_FROM);
export async function sendInvitation(email:string,code:string,invitation:string) {
 const key=process.env.RESEND_API_KEY;
 const from=process.env.MARKETPILOT_EMAIL_FROM;
 if(!key||!from)throw new Error('Invitation email is unavailable');
 try {
  const response=await fetch('https://api.resend.com/emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
   headers:{Authorization:'Bearer '+key,'Content-Type':'application/json','Idempotency-Key':'marketpilot-invite/'+invitation},
   body:JSON.stringify({from,to:[email],subject:'Your MarketPilot invitation',text:'Sign in using this email address, open Team, and enter your invitation code: '+code})});
  if(response.ok) {
   const result=z.object({id:z.string().min(1).max(150)}).safeParse(await response.json());
   if(result.success)return {status:'accepted',id:result.data.id,error:null};
  } else if(response.status>=400&&response.status<500) {
   await response.body?.cancel();
   return {status:'failed',id:null,error:'Email provider rejected the request (HTTP '+response.status+')'};
  }
 } catch { /* provider may have accepted before the connection closed */ }
 return {status:'uncertain',id:null,error:'Email acceptance could not be confirmed'};
}
export function verifyEmailEvent(raw:Buffer|undefined,id:string|undefined,timestamp:string|undefined,signature:string|undefined) {
 const secret=process.env.RESEND_WEBHOOK_SECRET;
 if(!secret?.startsWith('whsec_')||!raw||!id||!timestamp||!signature||!/^\d{10}$/.test(timestamp)||Math.abs(Date.now()/1000-Number(timestamp))>300)return false;
 const key=Buffer.from(secret.slice(6),'base64');
 if(!key.length)return false;
 const expected=createHmac('sha256',key).update(id+'.'+timestamp+'.').update(raw).digest();
 return signature.split(' ').some(value=>{
  if(!value.startsWith('v1,'))return false;
  const actual=Buffer.from(value.slice(3),'base64');
  return actual.length===expected.length&&timingSafeEqual(actual,expected);
 });
}
