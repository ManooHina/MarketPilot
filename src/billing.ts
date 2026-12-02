import {createHmac,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
const eventSchema=z.object({id:z.string().max(150),type:z.string(),livemode:z.boolean(),created:z.number().int().nonnegative(),
 data:z.object({object:z.object({id:z.string().max(150),customer:z.string().max(150).nullable(),status:z.string().max(50).optional(),
 subscription:z.string().max(150).nullable().optional(),parent:z.object({subscription_details:z.object({subscription:z.string().max(150)}).nullable().optional()}).nullable().optional()})})});
export function stripeMessage(raw:Buffer|undefined,signature:string|undefined) {
 const secret=process.env.STRIPE_WEBHOOK_SECRET;
 if(!secret||!raw||!signature)return null;
 const fields=signature.split(',');
 const timestamp=fields.find(field=>field.startsWith('t='))?.slice(2);
 if(!timestamp||!/^\d{10}$/.test(timestamp)||Math.abs(Date.now()/1000-Number(timestamp))>300)return null;
 const digest=createHmac('sha256',secret).update(timestamp+'.').update(raw).digest();
 if(!fields.some(field=>/^v1=[0-9a-f]{64}$/i.test(field)&&timingSafeEqual(Buffer.from(field.slice(3),'hex'),digest)))return null;
 return true;
}
export function parseBillingEvent(body:unknown) {
 const envelope=z.object({type:z.string()}).parse(body);
 const lifecycle=['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted','customer.subscription.paused','customer.subscription.resumed'];
 if(!lifecycle.includes(envelope.type)&&!['invoice.paid','invoice.payment_failed'].includes(envelope.type))return null;
 const event=eventSchema.parse(body);
 const object=event.data.object;
 if(!object.customer)return null;
 const subscription=lifecycle.includes(event.type)?object.id:object.parent?.subscription_details?.subscription??object.subscription;
 if(!subscription)return null;
 const state=lifecycle.includes(event.type)?object.status:event.type==='invoice.paid'?'paid':'payment_failed';
 if(!state)return null;
 return ['stripe',event.id,object.customer,subscription,event.livemode,lifecycle.includes(event.type)?'subscription':'invoice',state,object.id,new Date(event.created*1000)];
}
