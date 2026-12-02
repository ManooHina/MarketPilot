import {z} from 'zod';
import type {Pool} from 'pg';

export type ProviderAccount={id:string;kind:string;platform:string;external_id:string};
type State='disconnected'|'connected'|'error'|'expired';
export type ProviderCheck={state:State;scopes:string[];expiresAt:string|null;message:string};
type Adapter={verify(account:ProviderAccount):Promise<ProviderCheck>};
const state=(value:State,message:string,scopes:string[]=[],expiresAt:string|null=null):ProviderCheck=>({state:value,message,scopes,expiresAt});
const metaToken=(id:string)=>process.env['META_ACCOUNT_TOKEN_'+id.replaceAll('-','').toUpperCase()];
const debug=z.object({data:z.object({app_id:z.string(),is_valid:z.boolean(),profile_id:z.string().optional(),
 expires_at:z.number().nonnegative().optional(),data_access_expires_at:z.number().nonnegative().optional(),scopes:z.array(z.string()).default([])})});

function metaConfig(account:ProviderAccount) {
 const token=metaToken(account.id),app=process.env.META_APP_ACCESS_TOKEN,appId=process.env.META_APP_ID,version=process.env.META_GRAPH_VERSION;
 if(!token||!app||!appId||!version||!/^v\d+\.\d+$/.test(version))return null;
 return {token,app,appId,base:'https://graph.facebook.com/'+version+'/'};
}
async function readGraph(url:URL,token:string) {
 const result=await fetch(url,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(3500)});
 if(!result.ok) {await result.body?.cancel();return null;}
 return result.json() as Promise<unknown>;
}
const meta:Adapter={async verify(account){
 const config=metaConfig(account);
 if(!config)return state('disconnected','Server-side Meta app and account credentials are required');
 const external=account.external_id.replace(/^act_/,'');
 if(!/^\d{1,32}$/.test(external)||(account.kind==='social'&&external!==account.external_id))return state('error','Invalid Meta account ID');
 try {
  const url=new URL('debug_token',config.base);
  url.searchParams.set('input_token',config.token);
  const parsed=debug.safeParse(await readGraph(url,config.app));
  if(!parsed.success)return state('error','Meta could not validate the access token');
  const value=parsed.data.data;
  const expiries=[value.expires_at,value.data_access_expires_at].filter((time):time is number=>Boolean(time));
  const earliest=expiries.length?Math.min(...expiries):null;
  const expires=earliest?new Date(earliest*1000).toISOString():null;
  if(earliest&&earliest<=Date.now()/1000)return state('expired','Meta token or data access expired',value.scopes,expires);
  if(!value.is_valid||value.app_id!==config.appId)return state('error','Access token is invalid for this Meta application');
  const required=account.kind==='advertising'?'ads_read':'pages_read_engagement';
  if(!value.scopes.includes(required))return state('error','Required read scope missing: '+required,value.scopes,expires);
  const expected=account.kind==='advertising'?'act_'+external:external;
  if(account.kind==='social'&&value.profile_id!==expected)return state('error','The token does not identify the selected Facebook Page',value.scopes,expires);
  const profile=new URL(expected,config.base);profile.searchParams.set('fields','id');
  const result=z.object({id:z.string()}).safeParse(await readGraph(profile,config.token));
  if(!result.success||result.data.id!==expected)return state('error','Meta did not confirm the selected account',value.scopes,expires);
  return state('connected','Meta confirmed read access to this account',value.scopes,expires);
 } catch {return state('error','Meta account verification failed');}
}};
const adapters:Record<string,Adapter>={facebook:meta};
export async function verifyProviderAccount(account:ProviderAccount) {
 return adapters[account.platform]?.verify(account)??state('disconnected','A live adapter for this platform is unavailable');
}

const decimal=z.string().regex(/^\d{1,18}(\.\d{1,8})?$/);
export async function readAdvertisingSnapshot(account:ProviderAccount) {
 const config=metaConfig(account);
 if(account.platform!=='facebook'||account.kind!=='advertising'||!config)return null;
 const check=await meta.verify(account);
 if(check.state!=='connected')return null;
 const id='act_'+account.external_id.replace(/^act_/,'');
 const campaigns=new URL(id+'/campaigns',config.base);
 campaigns.searchParams.set('fields','id,name,effective_status,daily_budget,lifetime_budget');
 campaigns.searchParams.set('limit','50');
 const insights=new URL(id+'/insights',config.base);
 insights.searchParams.set('fields','campaign_id,account_currency,impressions,clicks,spend,date_start,date_stop');
 insights.searchParams.set('level','campaign');
 insights.searchParams.set('date_preset','last_7d');
 insights.searchParams.set('limit','50');
 try {
  const [rawCampaigns,rawInsights]=await Promise.all([readGraph(campaigns,config.token),readGraph(insights,config.token)]);
  const campaignData=z.object({data:z.array(z.object({id:z.string(),name:z.string().max(500),effective_status:z.string(),
   daily_budget:decimal.optional(),lifetime_budget:decimal.optional()})).max(50),paging:z.object({next:z.string().optional()}).optional()}).parse(rawCampaigns);
  const insightData=z.object({data:z.array(z.object({campaign_id:z.string(),account_currency:z.string().length(3),
   impressions:decimal.optional(),clicks:decimal.optional(),spend:decimal.optional(),date_start:z.iso.date(),date_stop:z.iso.date()})).max(50),
   paging:z.object({next:z.string().optional()}).optional()}).parse(rawInsights);
  return {campaigns:campaignData.data,insights:insightData.data,truncated:Boolean(campaignData.paging?.next||insightData.paging?.next)};
 } catch{return null;}
}

export const socialPublishingEnabled=()=>process.env.ENABLE_META_PUBLISHING==='1';
export async function processSocialDelivery(pool:Pool) {
 if(!socialPublishingEnabled())return;
 const {rows:[job]}=await pool.query('SELECT * FROM pilot.claim_social()');
 if(!job)return;
 const account:ProviderAccount={id:job.account_id,kind:'social',platform:'facebook',external_id:job.external_id};
 const config=metaConfig(account);
 const check=await meta.verify(account);
 let state='failed',remote:string|null=null,problem:string|null='Verified Page publishing permissions are unavailable';
 if(config&&check.state==='connected'&&['pages_manage_posts','pages_show_list','pages_read_engagement'].every(scope=>check.scopes.includes(scope))) {
  try {
   const response=await fetch(new URL(account.external_id+'/feed',config.base),{method:'POST',redirect:'error',
    signal:AbortSignal.timeout(8000),headers:{Authorization:'Bearer '+config.token,'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({message:job.caption})});
   state='uncertain';problem='Meta did not confirm the post ID';
   if(response.ok) {
    const result=z.object({id:z.string().regex(/^\d+(?:_\d+)?$/)}).safeParse(await response.json());
    if(result.success){remote=result.data.id;state='published';problem=null;}
   } else {
    await response.body?.cancel();
    if(response.status>=400&&response.status<500){state='failed';problem='Meta rejected publishing (HTTP '+response.status+')';}
   }
  } catch {state='uncertain';problem='The publishing outcome could not be confirmed';}
 }
 await pool.query('SELECT pilot.finish_social($1,$2,$3,$4,$5)',[job.tenant,job.post,state,remote,problem]);
}

export async function verifyPublishedPost(account:ProviderAccount,remote:string) {
 const config=metaConfig(account);
 if(!config||!/^\d+(?:_\d+)?$/.test(remote)||(await meta.verify(account)).state!=='connected')return null;
 const post=new URL(remote,config.base);
 post.searchParams.set('fields','id,permalink_url');
 try {
  const result=z.object({id:z.string(),permalink_url:z.url({protocol:/^https$/}).optional()}).safeParse(await readGraph(post,config.token));
  return result.success&&result.data.id===remote?result.data:null;
 } catch{return null;}
}
