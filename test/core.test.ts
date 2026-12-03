import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHmac,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {Pool} from 'pg';
import {createApp} from '../src/api.ts';
import {processSupervisorStage} from '../src/supervisor-worker.ts';
import {processWorkflow} from '../src/automation.ts';
import {agents as agentCatalog} from '../src/agents.ts';
import {processBusinessTask} from '../src/orchestration.ts';
import {classifyProposedAction,evaluatePolicy} from '../src/policy.ts';
import {pdfFixture,docxFixture,blankPdf} from './document-fixtures.ts';

test('authentication, tenant isolation, catalog integrity, role checks and audit',async t=>{
 assert.ok(process.env.DATABASE_URL && process.env.TEST_OWNER_DATABASE_URL,'Configure the isolated test database connections');
 const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1});
 const owner=new Pool({connectionString:process.env.TEST_OWNER_DATABASE_URL});
 const server=createApp(pool).listen(0,'127.0.0.1');
 t.after(async()=>{server.close();await pool.end();await owner.end();});
 await once(server,'listening');
 const address=server.address();
 assert.ok(address && typeof address!=='string');
 const port=address.port;
 async function request(path:string,status:number,method='GET',body?:object,cookie?:string){
  const res=await fetch('http://127.0.0.1:' +port+'/api'+path,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{})},body:body?JSON.stringify(body):undefined});
  const data=res.status===204?null:await res.json();
  assert.equal(res.status,status,JSON.stringify(data));
  return {data,cookie:res.headers.get('set-cookie')?.split(';')[0]};
 }
 async function account(name:string){
  const email=name+'+'+randomUUID()+'@example.com';
  const password='Fixture password 2026!';
  await request('/register',201,'POST',{email,password});
  const login=await request('/login',200,'POST',{email,password});
  assert.ok(login.cookie);
  return {email,cookie:login.cookie};
 }
 await request('/companies',401);
 const a=await account('alpine');
 const b=await account('beacon');
 const analyst=await account('analyst');
 const admin=await account('platform');
 await request('/login',401,'POST',{email:a.email,password:'Wrong fixture password'});
 const first=(await request('/companies',201,'POST',{name:'Alpine Outfitters',industry:'Outdoor retail',country:'Pakistan'},a.cookie)).data.id;
 const second=(await request('/companies',201,'POST',{name:'Beacon Coffee',industry:'Specialty coffee',country:'Pakistan'},b.cookie)).data.id;
 await owner.query("INSERT INTO pilot.memberships SELECT $1,id,'analyst' FROM pilot.users WHERE email=$2",[first,analyst.email]);
 await owner.query('UPDATE pilot.users SET super_admin=true WHERE email=$1',[admin.email]);
 assert.deepEqual((await request('/companies',200,'GET',undefined,a.cookie)).data.map((x:{id:string})=>x.id),[first]);
 assert.equal((await request('/companies',200,'GET',undefined,admin.cookie)).data.filter((x:{id:string})=>[first,second].includes(x.id)).length,2);
 const root='/companies/'+first;
 const other='/companies/'+second;
 const brand=(await request(root+'/brands',201,'POST',{name:'Alpine Trail',voice:'Practical'},a.cookie)).data;
 await request(root+'/brands',404,'GET',undefined,b.cookie);
 await request(root+'/brands',403,'POST',{name:'Unauthorized',voice:'Practical'},analyst.cookie);
 const item={brand_id:brand.id,sku:'TRAIL-1',name:'Trail pack',price_minor:14999,currency:'PKR',quantity:9};
 await request(other+'/products',400,'POST',item,b.cookie);
 const product=(await request(root+'/products',201,'POST',item,a.cookie)).data;
 await request(root+'/products',409,'POST',item,a.cookie);
 await request(root+'/products/'+product.id,400,'PATCH',{quantity:-1},a.cookie);
 await request(other+'/products/'+product.id,404,'PATCH',{quantity:0},b.cookie);
 await request(root+'/products/'+product.id,403,'PATCH',{quantity:0},analyst.cookie);
 assert.equal((await request(root+'/products/'+product.id,200,'PATCH',{quantity:4},a.cookie)).data.quantity,4);
 assert.equal((await request(root+'/products',200,'GET',undefined,analyst.cookie)).data[0].quantity,4);
 assert.deepEqual((await request(root+'/audit',200,'GET',undefined,a.cookie)).data.map((x:{action:string})=>x.action),['stock.updated','product.created','brand.created','company.created']);
 await request(root+'/audit',403,'GET',undefined,analyst.cookie);
 const agents=root+'/agents';
 const config={enabled:true,instructions:'Audit stock',catalog_access:true};
 const task={id:randomUUID(),prompt:'Which SKUs have low stock?',provider:'local'};
 assert.equal((await request(agents,200,'GET',undefined,a.cookie)).data.agents.length,agentCatalog.length);
 await request(agents,404,'GET',undefined,b.cookie);
 await request(agents+'/inventory',403,'PUT',config,analyst.cookie);
 await request(agents+'/inventory/runs',409,'POST',task,a.cookie);
 await request(agents+'/inventory',200,'PUT',config,a.cookie);
 const run=(await request(agents+'/inventory/runs',201,'POST',task,a.cookie)).data;
 assert.equal(run.status,'completed');
 assert.match(run.output,/TRAIL-1.*stock 4/);
 assert.equal(run.tokens,0);
 const replay=(await request(agents+'/inventory/runs',201,'POST',task,a.cookie)).data;
 assert.equal(replay.id,run.id);
 await request(agents+'/inventory/runs',409,'POST',{...task,prompt:'Different task'},a.cookie);
 const otherAgents=other+'/agents';
 await request(otherAgents+'/inventory',200,'PUT',config,b.cookie);
 const otherRun=(await request(otherAgents+'/inventory/runs',201,'POST',task,b.cookie)).data;
 assert.doesNotMatch(otherRun.output,/TRAIL-1/);
 const summary=(await request(agents,200,'GET',undefined,a.cookie)).data;
 assert.equal(summary.metrics.completed,1);
 assert.equal(summary.history.length,1);
 await request(agents+'/inventory',200,'PUT',{...config,catalog_access:false},a.cookie);
 const restrictedRun=(await request(agents+'/inventory/runs',201,'POST',{...task,id:randomUUID()},a.cookie)).data;
 assert.match(restrictedRun.output,/Catalog or operational data access disabled/);
 assert.doesNotMatch(restrictedRun.output,/TRAIL-1/);
 assert.equal((await pool.query('SELECT * FROM pilot.products')).rowCount,0);
 assert.equal((await pool.query('SELECT * FROM pilot.agent_runs')).rowCount,0);
 const previousKey=process.env.OPENAI_API_KEY;
 const previousModel=process.env.OPENAI_MODEL;
 const previousEmbedding=process.env.OPENAI_EMBEDDING_MODEL;
 const originalFetch=globalThis.fetch;
 t.after(()=>{
  globalThis.fetch=originalFetch;
  for(const [key,value] of Object.entries({OPENAI_API_KEY:previousKey,OPENAI_MODEL:previousModel,OPENAI_EMBEDDING_MODEL:previousEmbedding}))
   if(value===undefined) delete process.env[key]; else process.env[key]=value;
 });
 delete process.env.OPENAI_API_KEY;
 delete process.env.OPENAI_MODEL;
 const workflow=root+'/supervisor';
 const knowledge=root+'/knowledge';
 const job={id:randomUUID(),task:'Draft a social launch proposal',action:'publish'};
 await request(workflow,503,'POST',job,a.cookie);
 const failedDirect=(await request(agents+'/inventory/runs',201,'POST',{...task,id:randomUUID(),provider:'openai'},a.cookie)).data;
 assert.equal(failedDirect.status,'failed');
 assert.match(failedDirect.error,/OPENAI_MODEL/);
 assert.ok(failedDirect.finished_at);
 process.env.OPENAI_API_KEY='fixture-key';
 process.env.OPENAI_MODEL='fixture-model';
 process.env.OPENAI_EMBEDDING_MODEL='fixture-embedding';
 let rateLimited=false;
 let badPlan=false;
 let failSpecialist=false;
 let alwaysThrottled=false;
 let throttledAttempts=0;
 let specialistRequests=0;
 const modelInputs:Record<string,unknown>[]=[];
 globalThis.fetch=async (url,options)=>{
  if(typeof url!=='string'||!url.startsWith('https://api.openai.com/v1/'))return originalFetch(url,options);
  const payload=JSON.parse(String(options?.body));
  if(url.endsWith('/embeddings')) {
   return Response.json({data:payload.input.map((_:string,index:number)=>({index,embedding:[1,...Array(255).fill(0)]})),usage:{total_tokens:2}});
  }
  const input=JSON.parse(payload.input);
  modelInputs.push(input);
  let output='Approved-for-review draft only';
  if(payload.text?.format?.name==='supervisor_plan') {
   if(alwaysThrottled){throttledAttempts++;return new Response(null,{status:429,headers:{'retry-after':'0'}});}
   if(!rateLimited){rateLimited=true;return new Response(null,{status:429,headers:{'retry-after':'0'}});}
   output=JSON.stringify({action:'publish',steps:[
    {agent:badPlan?'competitor':'marketing',task:'Draft the strategy',dependencies:[]},
    {agent:'social',task:'Draft the post',dependencies:[0]},
   ]});
  } else if(input.company) {
   specialistRequests++;
   if(failSpecialist)return new Response(null,{status:400});
   output='Verified draft from the specialist';
  }
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:output}]}],usage:{total_tokens:14}});
 };
 await request(knowledge,201,'POST',{title:'Alpine guidelines',text:'Alpine-only policy and guidance.'},a.cookie);
 await request(other+'/knowledge',201,'POST',{title:'Beacon secret',text:'Beacon-private information.'},b.cookie);
 assert.deepEqual((await request(knowledge,200,'GET',undefined,a.cookie)).data.map((s:{title:string})=>s.title),['Alpine guidelines']);
 assert.equal((await pool.query('SELECT * FROM pilot.knowledge_chunks')).rowCount,0);
 await request(knowledge,404,'GET',undefined,b.cookie);
 async function upload(path:string,bytes:Buffer,name:string,status:number,cookie:string) {
  const result=await fetch('http://127.0.0.1:'+port+'/api'+path+'/document',{method:'POST',
   headers:{'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name),Cookie:cookie},
   body:Uint8Array.from(bytes)});
  const data=await result.json();
  assert.equal(result.status,status,JSON.stringify(data));
  return data;
 }
 const pdfSource=await upload(knowledge,pdfFixture,'alpine.pdf',201,a.cookie);
 assert.equal(pdfSource.file_type,'pdf');
 assert.equal(pdfSource.file_bytes,pdfFixture.length);
 const wordSource=await upload(other+'/knowledge',docxFixture,'beacon.docx',201,b.cookie);
 assert.equal(wordSource.file_type,'docx');
 await upload(knowledge,docxFixture,'forbidden.docx',404,b.cookie);
 await upload(knowledge,blankPdf,'blank.pdf',422,a.cookie);
 await upload(knowledge,Buffer.from('broken'),'broken.pdf',422,a.cookie);
 await upload(knowledge,Buffer.alloc(2*1024*1024+1),'oversize.pdf',413,a.cookie);
 for(const name of ['supervisor','marketing','social'])
  await request(agents+'/'+name,200,'PUT',{...config,knowledge_access:true},a.cookie);
 // Keep Supervisor claims company-scoped for this fixture (other acceptance jobs may be queued).
 await owner.query(`UPDATE pilot.supervisor_jobs SET status='cancelled',outcome='confirmed',finished_at=now(),updated_at=now(),lease=NULL,leased_until=NULL
  WHERE company_id<>$1 AND status IN ('queued','running')`,[first]);
 const queued=(await request(workflow,201,'POST',job,a.cookie)).data;
 assert.equal(queued.status,'planning');
 assert.equal(queued.job.status,'queued');
 await request(workflow,201,'POST',job,a.cookie);
 await request(workflow,409,'POST',{...job,task:'Conflicting task'},a.cookie);
 await request(workflow+'/'+job.id,404,'GET',undefined,b.cookie);
 await request(workflow+'/'+job.id,403,'GET',undefined,analyst.cookie);
 const read=(id:string)=>request(workflow+'/'+id,200,'GET',undefined,a.cookie);
 const advance=async(id:string)=>{await processSupervisorStage(pool);return read(id);};
 assert.equal((await advance(job.id)).data.status,'executing');
 assert.ok(rateLimited);
 assert.equal((await advance(job.id)).data.steps[0].status,'completed');
 assert.equal((await advance(job.id)).data.status,'synthesizing');
 const proposal=(await advance(job.id)).data;
 assert.equal(proposal.status,'approval_required');
 assert.equal(proposal.job.status,'awaiting_approval');
 assert.equal(proposal.operations.length,4);
 assert.equal(proposal.approval.status,'pending');
 assert.equal(specialistRequests,2);
 assert.match(JSON.stringify(modelInputs),/Alpine-only policy/);
 assert.match(JSON.stringify(modelInputs),/Alpine PDF verified fixture/);
 assert.doesNotMatch(JSON.stringify(modelInputs),/Beacon-private/);
 assert.doesNotMatch(JSON.stringify(modelInputs),/Beacon DOCX confidential fixture/);
 assert.equal(modelInputs.filter(input=>Array.isArray(input.dependencies)&&input.dependencies.length===1).length,1);
 await request(root+'/approvals/'+job.id,404,'PUT',{status:'approved',reason:''},b.cookie);
 await request(root+'/approvals/'+job.id,403,'PUT',{status:'approved',reason:''},analyst.cookie);
 const reviewed=(await request(root+'/approvals/'+job.id,200,'PUT',{status:'changes_requested',reason:'Revise the draft'},a.cookie)).data;
 assert.equal(reviewed.status,'changes_requested');
 assert.ok(reviewed.decided_by && reviewed.decided_at);
 await request(root+'/approvals/'+job.id,409,'PUT',{status:'approved',reason:''},a.cookie);
 assert.equal((await advance(job.id)).data.approval.status,'changes_requested');
 assert.equal((await read(job.id)).data.job.status,'cancelled');
 badPlan=true;
 const invalid={...job,id:randomUUID()};
 await request(workflow,201,'POST',invalid,a.cookie);
 assert.match((await advance(invalid.id)).data.error,/unauthorized agent/);
 badPlan=false;
 failSpecialist=true;
 const broken={...job,id:randomUUID()};
 await request(workflow,201,'POST',broken,a.cookie);
 await advance(broken.id);
 const brokenStatus=(await advance(broken.id)).data;
 assert.equal(brokenStatus.status,'failed');
 assert.match(brokenStatus.steps[0].error,/HTTP 400/);
 assert.equal(brokenStatus.steps[1].status,'pending');
 failSpecialist=false;
 await request(agents+'/social',200,'PUT',{...config,knowledge_access:false},a.cookie);
 const restrictedDependency={...job,id:randomUUID()};
 await request(workflow,201,'POST',restrictedDependency,a.cookie);
 await advance(restrictedDependency.id);
 await advance(restrictedDependency.id);
 const beforeBlocked=specialistRequests;
 const deniedDependency=(await advance(restrictedDependency.id)).data;
 assert.match(deniedDependency.error,/data permissions/);
 assert.equal(specialistRequests,beforeBlocked);
 alwaysThrottled=true;
 const throttled={...job,id:randomUUID()};
 await request(workflow,201,'POST',throttled,a.cookie);
 assert.match((await advance(throttled.id)).data.error,/HTTP 429/);
 assert.equal(throttledAttempts,2);
 alwaysThrottled=false;
 await request(agents+'/social',200,'PUT',{...config,knowledge_access:true},a.cookie);
 const unattended={...job,id:randomUUID()};
 await request(workflow,201,'POST',unattended,a.cookie);
 const partial=(await advance(unattended.id)).data;
 assert.equal(partial.job.status,'queued');
 assert.equal(partial.operations.length,1);
 const firstStage=(await advance(unattended.id)).data;
 assert.equal(firstStage.steps[0].status,'completed');
 const restarted=spawn(process.execPath,['--import','./test/worker-provider-fixture.ts','src/server.ts'],{
  env:{...process.env,PORT:'0',BIND_HOST:'127.0.0.1'},stdio:['ignore','ignore','pipe'],
 });
 let restartedError='';
 restarted.stderr?.on('data',chunk=>{restartedError+=String(chunk);});
 try {
  // A fresh Express process picks up the committed stage without browser writes.
  for(let n=0;n<100;n++) {
   assert.equal(restarted.exitCode,null,restartedError);
   const {rows:[row]}=await owner.query('SELECT status FROM pilot.supervisor_jobs WHERE company_id=$1 AND run_id=$2',[first,unattended.id]);
   if(row.status==='awaiting_approval')break;
   await new Promise(resolve=>setTimeout(resolve,30));
  }
  const recovered=(await read(unattended.id)).data;
  assert.equal(recovered.job.status,'awaiting_approval');
  assert.equal(recovered.steps[0].output,firstStage.steps[0].output);
  assert.equal(recovered.operations.length,4);
  assert.match(recovered.output,/restarted fixture process/);
 } finally {
  if(restarted.exitCode===null&&restarted.signalCode===null) {
   const exited=once(restarted,'exit');
   restarted.kill();
   await exited;
  }
 }
 await request(root+'/approvals/'+unattended.id,200,'PUT',{status:'approved',reason:''},a.cookie);
 assert.equal((await read(unattended.id)).data.job.status,'completed');
 const abandoned={...job,id:randomUUID()};
 await request(workflow,201,'POST',abandoned,a.cookie);
 const {rows:[claim]}=await pool.query('SELECT * FROM pilot.claim_supervisor()');
 assert.equal(claim.run,abandoned.id);
 await owner.query("UPDATE pilot.supervisor_jobs SET leased_until=now()-interval '1 second' WHERE company_id=$1 AND run_id=$2",[first,abandoned.id]);
 const beforeRecovery=modelInputs.length;
 await processSupervisorStage(pool);
 const stale=(await read(abandoned.id)).data;
 assert.equal(stale.job.status,'failed');
 assert.equal(stale.job.outcome,'uncertain');
 assert.equal(stale.operations[0].status,'uncertain');
 assert.equal(modelInputs.length,beforeRecovery);
 const cancellable={...job,id:randomUUID()};
 await request(workflow,201,'POST',cancellable,a.cookie);
 const cancelled=(await request(workflow+'/'+cancellable.id+'/cancel',200,'POST',{},a.cookie)).data;
 assert.equal(cancelled.job.status,'cancelled');
 assert.equal((await pool.query('SELECT * FROM pilot.supervisor_jobs')).rowCount,0);
 const team=root+'/team';
 const bAsMember=(await request(team+'/invitations',201,'POST',{email:b.email,role:'member'},a.cookie)).data;
 await request('/invitations/accept',404,'POST',{code:bAsMember.code},analyst.cookie);
 await request('/invitations/accept',200,'POST',{code:bAsMember.code},b.cookie);
 await request('/invitations/accept',404,'POST',{code:bAsMember.code},b.cookie);
 assert.equal((await request('/companies',200,'GET',undefined,b.cookie)).data.length,2);
 await request(team,403,'GET',undefined,b.cookie);
 const ops=root+'/operations/';
 await request(ops+'customers',403,'GET',undefined,b.cookie);
 const members=(await request(team,200,'GET',undefined,a.cookie)).data.members;
 assert.equal(members.find((m:{email:string})=>m.email===a.email).role,'company_owner');
 const bid=members.find((m:{email:string})=>m.email===b.email).user_id;
 await request(team+'/members/'+bid,200,'PUT',{role:'manager'},a.cookie);
 await request(ops+'customers',200,'GET',undefined,b.cookie);
 await request(team+'/invitations',403,'POST',{email:'no@example.test',role:'company_admin'},b.cookie);
 await request(agents+'/support',403,'PUT',config,b.cookie);
 const revoked=(await request(team+'/invitations',201,'POST',{email:b.email,role:'member'},a.cookie)).data;
 await request(team+'/invitations/'+revoked.id+'/revoke',200,'POST',{},a.cookie);
 await request('/invitations/accept',404,'POST',{code:revoked.code},b.cookie);
 await request(team+'/members/'+bid,200,'PUT',{role:null},a.cookie);
 await request(ops+'customers',404,'GET',undefined,b.cookie);
 const add=async(type:string,data:object)=> (await request(ops+type,201,'POST',data,a.cookie)).data;
 const category=await add('categories',{name:'Packs',parent_id:null});
 const child=await add('categories',{name:'Travel',parent_id:category.id});
 const supplier=await add('suppliers',{name:'Warehouse supplier',email:'supply@example.test'});
 await request(ops+'products/'+product.id,200,'PUT',{category_id:child.id,supplier_id:supplier.id,barcode:'10001',
  description:'Verified fabric',low_stock:8,cost_minor:1000,media:[{url:'https://example.test/pack.png',label:'Pack'}]},a.cookie);
 assert.equal((await request(ops+'products?q=trail&stock=low&category='+child.id,200,'GET',undefined,a.cookie)).data.rows[0].id,product.id);
 const variant=await add('variants',{product_id:product.id,sku:'TRAIL-V1',barcode:null,attributes:{color:'Forest'},quantity:2});
 await request(ops+'variants/'+variant.id,200,'PUT',{quantity:1},a.cookie);
 await add('purchases',{supplier_id:supplier.id,product_id:product.id,quantity:5,cost_minor:1000});
 assert.ok((await request(ops+'stock_movements',200,'GET',undefined,a.cookie)).data.rows.some((r:{variant_id:string})=>r.variant_id===variant.id));
 const csvHeader='brand_id,sku,name,price_minor,currency,quantity\n';
 await request(ops+'catalog.csv',201,'POST',{csv:csvHeader+brand.id+',CSV-PACK,Imported,3000,PKR,2'},a.cookie);
 await request(ops+'catalog.csv',409,'POST',{csv:csvHeader+brand.id+',ROLLBACK,Temporary,1,PKR,1\n'+brand.id+',CSV-PACK,Duplicate,1,PKR,1'},a.cookie);
 const csv=(await request(ops+'catalog.csv',200,'GET',undefined,a.cookie)).data.csv;
 assert.match(csv,/CSV-PACK/);
 assert.doesNotMatch(csv,/ROLLBACK/);
 const priceReview=await add('products/'+product.id+'/price-review',{price_minor:16000});
 const stalePrice=await add('products/'+product.id+'/price-review',{price_minor:17000});
 assert.equal((await request(ops+'products?q=trail',200,'GET',undefined,a.cookie)).data.rows[0].price_minor,14999);
 await request(root+'/approvals/'+priceReview.id,200,'PUT',{status:'approved',reason:''},a.cookie);
 await request(root+'/approvals/'+stalePrice.id,409,'PUT',{status:'approved',reason:''},a.cookie);
 assert.equal((await request(ops+'products?q=trail',200,'GET',undefined,a.cookie)).data.rows[0].price_minor,16000);
 const customer=await add('customers',{name:'Local Buyer',email:'buyer@example.test',phone:null,segment:'Retail',tags:['returning'],notes:''});
 await request(other+'/operations/interactions',400,'POST',{customer_id:customer.id,body:'Cross-tenant'},b.cookie);
 const pipeline=await add('pipelines',{name:'Retail pipeline'});
 const lead=await add('leads',{customer_id:customer.id,pipeline_id:pipeline.id,title:'Backpack order',assignee:null,value_minor:7000,currency:'PKR'});
 await request(ops+'leads/'+lead.id,200,'PUT',{stage:'won',assignee:null},a.cookie);
 assert.equal((await request(ops+'sales-summary',200,'GET',undefined,a.cookie)).data[0].won_minor,'7000');
 const followup=await add('followups',{lead_id:lead.id,title:'Check delivery',due_at:new Date().toISOString()});
 await request(ops+'followups/'+followup.id,200,'PUT',{completed_at:new Date().toISOString()},a.cookie);
 const conversation=await add('conversations',{customer_id:customer.id,subject:'Shipping question',assignee:null,priority:'normal'});
 await add('messages',{conversation_id:conversation.id,kind:'incoming',body:'Where is my order?'});
 await request(agents+'/support',200,'PUT',config,a.cookie);
 const reply=await add('inbox/'+conversation.id+'/draft',{});
 assert.equal(reply.kind,'draft');
 const messageReview=await add('review/messages/'+reply.id,{});
 assert.equal((await read(messageReview.id)).data.job.status,'awaiting_approval');
 const social=await add('channel_accounts',{kind:'social',platform:'instagram',label:'Brand page',external_id:'social-fixture'});
 const post=await add('social_posts',{account_id:social.id,caption:'Local draft',media:[],scheduled_at:new Date().toISOString()});
 assert.equal(post.status,'draft');
 const postReview=await add('review/social_posts/'+post.id,{});
 assert.equal((await add('review/social_posts/'+post.id,{})).id,postReview.id);
 const adAccount=await add('channel_accounts',{kind:'advertising',platform:'google',label:'Ad account',external_id:'ads-fixture'});
 const campaign=await add('ad_campaigns',{account_id:adAccount.id,title:'Awareness',objective:'Reach',targeting:'Adults',budget_minor:500,currency:'PKR'});
 await add('ad_metrics',{campaign_id:campaign.id,observed_on:'2026-12-01',impressions:400,clicks:5,spend_minor:0,conversions:0,source:'Manual fixture'});
 await request(agents+'/advertising',200,'PUT',config,a.cookie);
 assert.match((await add('advertising/'+campaign.id+'/analyze',{})).output,/Verified draft/);
 assert.match(JSON.stringify(modelInputs.at(-1)),/Manual fixture/);
 const campaignReview=await add('review/ad_campaigns/'+campaign.id,{action:'launch_ads'});
 assert.equal((await read(campaignReview.id)).data.approval.action,'launch_ads');
 const subscription=(await request(ops+'subscription',200,'GET',undefined,a.cookie)).data;
 assert.equal(subscription.subscription.plan_id,'foundation');
 assert.equal(subscription.history[0].event,'Foundation provisioned (no charge)');
 assert.ok(Number(subscription.usage.executions)>0);
 await request(ops+'subscription',403,'GET',undefined,analyst.cookie);
 const workflows=root+'/workflows';
 const mapping=(await request(workflows,201,'POST',{name:'Internal draft archive',path:'archive-fixture'},a.cookie)).data;
 await request(workflows+'/'+mapping.id,200,'PUT',{enabled:true},a.cookie);
 const execution={id:randomUUID(),run_id:campaignReview.id};
 await request(workflows+'/'+mapping.id+'/executions',503,'POST',execution,a.cookie);
 const workflowEnvironment=['N8N_WEBHOOK_BASE_URL','N8N_OUTBOUND_SECRET','N8N_CALLBACK_SECRET'] as const;
 const originalWorkflowEnv=workflowEnvironment.map(key=>process.env[key]);
 t.after(()=>workflowEnvironment.forEach((key,index)=>{const value=originalWorkflowEnv[index];if(value===undefined)delete process.env[key];else process.env[key]=value;}));
 process.env.N8N_WEBHOOK_BASE_URL='https://workflow.example.test/webhook/';
 process.env.N8N_OUTBOUND_SECRET='fixture-outbound-secret';
 process.env.N8N_CALLBACK_SECRET='fixture-callback-secret';
 await request(workflows+'/'+mapping.id+'/executions',403,'POST',execution,a.cookie);
 const draftRun=(await owner.query(`INSERT INTO pilot.supervisor_runs(company_id,id,actor,task,action,status)
  SELECT $1,gen_random_uuid(),id,'Approved internal fixture','draft','completed' FROM pilot.users WHERE email=$2 RETURNING id`,[first,a.email])).rows[0].id;
 await owner.query("UPDATE pilot.supervisor_jobs SET status='completed' WHERE company_id=$1 AND run_id=$2",[first,draftRun]);
 const dispatch={...execution,run_id:draftRun};
 await request(workflows+'/'+mapping.id+'/executions',201,'POST',dispatch,a.cookie);
 await request(workflows+'/'+mapping.id+'/executions',201,'POST',dispatch,a.cookie);
 const modelFixture=globalThis.fetch;
 let workflowAttempts=0;
 globalThis.fetch=async(url,options)=>{
  if(String(url)==='https://workflow.example.test/healthz/readiness')return new Response(null,{status:200});
  if(String(url)==='https://workflow.example.test/webhook/archive-fixture') {
   const headers=new Headers(options?.headers);
   const body=String(options?.body);
   assert.equal(headers.get('idempotency-key'),dispatch.id);
   assert.equal(headers.get('x-pilot-signature'),createHmac('sha256','fixture-outbound-secret').update(headers.get('x-pilot-timestamp')+'.'+body).digest('hex'));
   workflowAttempts++;
   return workflowAttempts===1?new Response(null,{status:429,headers:{'retry-after':'0'}}):new Response(null,{status:202});
  }
  return modelFixture(url,options);
 };
 await processWorkflow(pool);
 assert.equal(workflowAttempts,2);
 const delivery=JSON.stringify({company:first,execution:dispatch.id,status:'completed',nonce:'fixture-nonce-0001'});
 const timestamp=String(Math.floor(Date.now()/1000));
 async function notify(signature:string) {
  return fetch('http://127.0.0.1:'+port+'/api/workflows/callback',{method:'POST',body:delivery,headers:{
   'Content-Type':'application/json','X-Pilot-Timestamp':timestamp,'X-Pilot-Signature':signature}});
 }
 assert.equal((await notify('0'.repeat(64))).status,401);
 assert.equal((await notify(createHmac('sha256','fixture-callback-secret').update(timestamp+'.'+delivery).digest('hex'))).status,204);
 assert.equal((await notify(createHmac('sha256','fixture-callback-secret').update(timestamp+'.'+delivery).digest('hex'))).status,409);
 const verifiedWorkflow=(await request(workflows,200,'GET',undefined,a.cookie)).data;
 assert.equal(verifiedWorkflow.executions[0].status,'completed');
 assert.equal(verifiedWorkflow.connection.state,'connected');
 assert.equal((await pool.query('SELECT * FROM pilot.workflow_executions')).rowCount,0);
 const ownerId=members.find((m:{email:string})=>m.email===a.email).user_id;
 await request(ops+'leads/'+lead.id,200,'PUT',{stage:'qualified',assignee:ownerId},a.cookie);
 await add('followups',{lead_id:lead.id,title:'Due reminder',due_at:new Date(Date.now()-5000).toISOString()});
 await request(ops+'conversations/'+conversation.id,200,'PUT',{status:'open',priority:'high',assignee:ownerId},a.cookie);
 await add('messages',{conversation_id:conversation.id,kind:'incoming',body:'Additional customer reply'});
 await pool.query('SELECT pilot.notify_followups()');
 await pool.query('SELECT pilot.notify_followups()');
 const notifications=(await request('/notifications',200,'GET',undefined,a.cookie)).data;
 assert.equal(notifications.filter((entry:{kind:string})=>entry.kind==='followup').length,1);
 assert.equal(notifications.filter((entry:{kind:string})=>entry.kind==='customer_reply').length,1);
 assert.deepEqual((await request('/notifications',200,'GET',undefined,b.cookie)).data,[]);
 await request(root+'/notifications/'+notifications[0].id,404,'PUT',{},b.cookie);
 await request(root+'/notifications/'+notifications[0].id,200,'PUT',{},a.cookie);

 const facebook=await add('channel_accounts',{kind:'social',platform:'facebook',label:'Meta Page',external_id:'1234'});
 const accountPath=root+'/providers/'+facebook.id;
 await request(accountPath,404,'GET',undefined,b.cookie);
 assert.equal((await request(accountPath,200,'POST',{action:'verify'},a.cookie)).data.state,'disconnected');
 const tokenName='META_ACCOUNT_TOKEN_'+facebook.id.replaceAll('-','').toUpperCase();
 const settings={RESEND_API_KEY:'fixture-resend-key',MARKETPILOT_EMAIL_FROM:'sender@example.test',
  RESEND_WEBHOOK_SECRET:'whsec_'+Buffer.from('fixture-signing-key').toString('base64'),
  META_APP_ACCESS_TOKEN:'fixture-app-key',META_APP_ID:'fixture-app',META_GRAPH_VERSION:'v27.0',[tokenName]:'fixture-meta-account'};
 const priorSettings=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
 t.after(()=>Object.entries(priorSettings).forEach(([key,value])=>{if(value===undefined)delete process.env[key];else process.env[key]=value;}));
 Object.assign(process.env,settings);
 const transports=globalThis.fetch;
 let emailCalls=0;
 let metaScope='pages_read_engagement';
 globalThis.fetch=async(url,options)=>{
  const address=String(url);
  if(address==='https://api.resend.com/emails') {
   emailCalls++;
   assert.match(new Headers(options?.headers).get('idempotency-key')??'',/^marketpilot-invite\//);
   return Response.json({id:'fixture-mail-'+first});
  }
  if(address.startsWith('https://graph.facebook.com/v27.0/debug_token?'))
   return Response.json({data:{app_id:'fixture-app',is_valid:true,profile_id:'1234',scopes:[metaScope]}});
  if(address.startsWith('https://graph.facebook.com/v27.0/1234?'))return Response.json({id:'1234'});
  return transports(url,options);
 };
 assert.equal((await request(accountPath,200,'POST',{action:'verify'},a.cookie)).data.state,'connected');
 metaScope='other';
 assert.equal((await request(accountPath,200,'POST',{action:'verify'},a.cookie)).data.state,'error');
 await request(accountPath,200,'POST',{action:'disconnect'},a.cookie);
 assert.equal((await request(accountPath,200,'GET',undefined,a.cookie)).data[0].state,'disconnected');
 const emailInvite=(await request(team+'/invitations',201,'POST',{email:'delivery@example.test',role:'member'},a.cookie)).data;
 const emailPath=team+'/invitations/'+emailInvite.id+'/email';
 await request(emailPath,404,'POST',{code:'0'.repeat(64)},a.cookie);
 assert.equal((await request(emailPath,200,'POST',{code:emailInvite.code},a.cookie)).data.status,'accepted');
 await request(emailPath,200,'POST',{code:emailInvite.code},a.cookie);
 assert.equal(emailCalls,1);
 const webhook=JSON.stringify({type:'email.delivered',data:{email_id:'fixture-mail-'+first}});
 const signedData=createHmac('sha256','fixture-signing-key').update('fixture-id.'+timestamp+'.'+webhook).digest('base64');
 const callback=await fetch('http://127.0.0.1:'+port+'/api/email/callback',{method:'POST',body:webhook,
  headers:{'Content-Type':'application/json','svix-id':'fixture-id','svix-timestamp':timestamp,'svix-signature':'v1,'+signedData}});
 assert.equal(callback.status,204);
 assert.equal((await request(team,200,'GET',undefined,a.cookie)).data.invitations.find((row:{id:string})=>row.id===emailInvite.id).delivery_status,'delivered');
 const metaAds=await add('channel_accounts',{kind:'advertising',platform:'facebook',label:'Meta Ads Fixture',external_id:'act_4567'});
 const adsToken='META_ACCOUNT_TOKEN_'+metaAds.id.replaceAll('-','').toUpperCase();
 const previousAdsToken=process.env[adsToken];
 const previousStripeSecret=process.env.STRIPE_WEBHOOK_SECRET;
 t.after(()=>{
  if(previousAdsToken===undefined)delete process.env[adsToken];else process.env[adsToken]=previousAdsToken;
  if(previousStripeSecret===undefined)delete process.env.STRIPE_WEBHOOK_SECRET;else process.env.STRIPE_WEBHOOK_SECRET=previousStripeSecret;
 });
 process.env[adsToken]='fixture-meta-ads';
 process.env.STRIPE_WEBHOOK_SECRET='fixture-stripe';
 const emailAndMeta=globalThis.fetch;
 globalThis.fetch=async(url,options)=>{
  const address=String(url);
  if(address.includes('/debug_token?input_token=fixture-meta-ads'))return Response.json({data:{app_id:'fixture-app',is_valid:true,scopes:['ads_read']}});
  if(address.includes('/act_4567/campaigns?'))return Response.json({data:[{id:'camp-a',name:'Reported campaign',effective_status:'PAUSED',daily_budget:'1500'}]});
  if(address.includes('/act_4567/insights?'))return Response.json({data:[{campaign_id:'camp-a',account_currency:'USD',impressions:'30',clicks:'2',spend:'1.50',date_start:'2026-11-24',date_stop:'2026-11-30'}]});
  if(address.includes('/act_4567?'))return Response.json({id:'act_4567'});
  return emailAndMeta(url,options);
 };
 const adsPath=root+'/providers/'+metaAds.id;
 await request(adsPath+'/snapshots',409,'POST',{},a.cookie);
 await request(adsPath,200,'POST',{action:'verify'},a.cookie);
 const snapshot=(await request(adsPath+'/snapshots',200,'POST',{},a.cookie)).data.snapshot;
 assert.equal(snapshot.data.campaigns[0].daily_budget,'1500');
 assert.equal(snapshot.data.insights[0].spend,'1.50');
 await request(adsPath+'/snapshots',404,'GET',undefined,b.cookie);
 const billingCustomer='cus_'+first;
 const billingSubscription='sub_'+first;
 await owner.query("INSERT INTO pilot.billing_links VALUES($1,'stripe',$2,$3,false)",[first,billingCustomer,billingSubscription]);
 const billingBody=JSON.stringify({id:'evt_fixture',livemode:false,type:'invoice.payment_failed',created:Number(timestamp),
  data:{object:{id:'in_fixture',customer:billingCustomer,parent:{subscription_details:{subscription:billingSubscription}}}}});
 const sendBilling=(sig:string)=>fetch('http://127.0.0.1:'+port+'/api/billing/stripe',{method:'POST',body:billingBody,
  headers:{'Content-Type':'application/json','Stripe-Signature':'t='+timestamp+',v1='+sig}});
 assert.equal((await sendBilling('0'.repeat(64))).status,401);
 const stripeSig=createHmac('sha256','fixture-stripe').update(timestamp+'.'+billingBody).digest('hex');
 assert.equal((await sendBilling(stripeSig)).status,204);
 assert.equal((await sendBilling(stripeSig)).status,204);
 const billingEvents=(await request(ops+'subscription',200,'GET',undefined,a.cookie)).data.providerEvents;
 assert.equal(billingEvents.length,1);
 assert.equal(billingEvents[0].state,'payment_failed');
 assert.deepEqual((await request(other+'/operations/subscription',200,'GET',undefined,b.cookie)).data.providerEvents,[]);
 const publishingFlag=process.env.ENABLE_META_PUBLISHING;
 t.after(()=>{if(publishingFlag===undefined)delete process.env.ENABLE_META_PUBLISHING;else process.env.ENABLE_META_PUBLISHING=publishingFlag;});
 const facebookDraft=await add('social_posts',{account_id:facebook.id,caption:'Approved text fixture',media:[],scheduled_at:null});
 const facebookReview=await add('review/social_posts/'+facebookDraft.id,{});
 const deliveryPath=ops+'social/'+facebookDraft.id+'/delivery';
 delete process.env.ENABLE_META_PUBLISHING;
 await request(deliveryPath,503,'POST',{review:facebookReview.id},a.cookie);
 process.env.ENABLE_META_PUBLISHING='1';
 await request(deliveryPath,409,'POST',{review:facebookReview.id},a.cookie);
 await request(root+'/approvals/'+facebookReview.id,200,'PUT',{status:'approved',reason:''},a.cookie);
 await request(deliveryPath,409,'POST',{review:facebookReview.id},a.cookie);
 await owner.query("INSERT INTO pilot.provider_checks(company_id,account_id,state,scopes,message) VALUES($1,$2,'connected',ARRAY['pages_manage_posts','pages_show_list','pages_read_engagement'],'Queue policy fixture')",[first,facebook.id]);
 await request(ops+'social_posts/'+facebookDraft.id,200,'PUT',{caption:'Edited after approval',media:[],scheduled_at:null},a.cookie);
 await request(deliveryPath,409,'POST',{review:facebookReview.id},a.cookie);
 await request(ops+'social_posts/'+facebookDraft.id,200,'PUT',{caption:'Approved text fixture',media:[],scheduled_at:null},a.cookie);
 await request(deliveryPath,201,'POST',{review:facebookReview.id},a.cookie);
 assert.equal((await request(deliveryPath,200,'GET',undefined,a.cookie)).data.delivery.status,'queued');
 await request(deliveryPath,409,'POST',{review:facebookReview.id},a.cookie);
 await request(other+'/operations/social/'+facebookDraft.id+'/delivery',409,'POST',{review:facebookReview.id},b.cookie);
 const {rows:[socialLease]}=await pool.query('SELECT * FROM pilot.claim_social()');
 assert.equal(socialLease.post,facebookDraft.id);
 await owner.query("UPDATE pilot.social_deliveries SET started_at=now()-interval '61 seconds' WHERE company_id=$1 AND post_id=$2",[first,facebookDraft.id]);
 assert.equal((await pool.query('SELECT * FROM pilot.claim_social()')).rowCount,0);
 assert.equal((await request(deliveryPath,200,'GET',undefined,a.cookie)).data.delivery.status,'uncertain');
 const autonomy=root+'/autonomy';
 const policy={enabled:false,objective:'Maintain verified stock and follow up on assigned leads',daily_limit:1,
  stock_target:20,auto_followups:true,model_reviews:false,inactive_lead_days:7,max_open_tasks:20,cycle_token_budget:0};
 await request(autonomy,404,'GET',undefined,b.cookie);
 await request(autonomy,403,'PUT',policy,analyst.cookie);
 await request(autonomy,200,'PUT',policy,a.cookie);
 await request(root+'/products/'+product.id,200,'PATCH',{quantity:0},a.cookie);
 await request(root+'/products/'+product.id,200,'PATCH',{quantity:0},a.cookie);
 const autoLead=await add('leads',{customer_id:customer.id,pipeline_id:pipeline.id,title:'Autonomous lead',assignee:ownerId,value_minor:100,currency:'PKR'});
 const cycle=async(model=false)=>(await pool.query('SELECT pilot.run_business_cycle($1) AS progressed',[model])).rows[0].progressed;
 // Isolate from other companies left enabled by parallel/previous acceptance runs.
 await owner.query('UPDATE pilot.business_autonomy SET enabled=false WHERE company_id<>$1',[first]);
 assert.equal(await cycle(),false);
 assert.equal((await request(autonomy,200,'GET',undefined,a.cookie)).data.metrics.queued,2);
 await request(autonomy,200,'PUT',{...policy,enabled:true},a.cookie);
 assert.equal(await cycle(),true);
 assert.equal(await cycle(),false);
 const postCycle=(await request(autonomy,200,'GET',undefined,a.cookie)).data;
 assert.ok(Array.isArray(postCycle.tasks));
 assert.ok(Array.isArray(postCycle.cycles));
 const limitedAutonomy=(await request(autonomy,200,'GET',undefined,a.cookie)).data;
 assert.equal(limitedAutonomy.metrics.used_today,1);
 assert.equal(limitedAutonomy.events.find((event:{kind:string})=>event.kind==='low_stock').result.recommended_reorder,20);
 await request(autonomy,200,'PUT',{...policy,daily_limit:8},a.cookie);
 assert.equal(await cycle(),false);
 await add('customers',{name:'Cancelled event fixture',email:null,phone:null,segment:'Retail',tags:[],notes:''});
 const cancellableEvent=(await request(autonomy,200,'GET',undefined,a.cookie)).data.events.find(
  (event:{kind:string;status:string})=>event.kind==='customer_created'&&event.status==='queued');
 await request(autonomy+'/events/'+cancellableEvent.id+'/cancel',200,'POST',{},a.cookie);
 await request(autonomy,200,'PUT',{...policy,enabled:true,daily_limit:8},a.cookie);
 assert.equal(await cycle(),true);
 assert.equal(await cycle(),true);
 assert.equal(await cycle(),false);
 const completedAutonomy=(await request(autonomy,200,'GET',undefined,a.cookie)).data;
 assert.equal(completedAutonomy.events.filter((event:{kind:string})=>event.kind==='daily_review').length,1);
 const leadDecision=completedAutonomy.events.find((event:{kind:string})=>event.kind==='lead_created');
 assert.equal(leadDecision.policy,'limited');
 assert.equal((await owner.query('SELECT lead_id FROM pilot.followups WHERE company_id=$1 AND id=$2',[first,leadDecision.result.followup_id])).rows[0].lead_id,autoLead.id);
 assert.equal((await pool.query('SELECT * FROM pilot.business_decisions')).rowCount,0);
 assert.ok(completedAutonomy.tasks.length>=1);
 assert.equal(classifyProposedAction('inventory_check'),'automatic');
 assert.equal(classifyProposedAction('publish'),'approval_required');
 assert.equal(classifyProposedAction('bypass_policy'),'forbidden');
 assert.equal(evaluatePolicy({companyId:first,actor:ownerId,agent:null,actionClass:'refund',proposedAction:'refund',triggeringEvent:null}).verdict,'approval_required');
 const objective=(await request(root+'/objectives',200,'POST',{title:'Reduce open leads',metric_key:'open_leads',target_value:0,priority:2,notes:'Verified count only'},a.cookie)).data;
 assert.equal(objective.metric_key,'open_leads');
 await request(root+'/objectives/'+objective.id,200,'PATCH',{status:'paused'},a.cookie);
 const policyRow=(await request(root+'/policy/evaluate',200,'POST',{action_class:'ad_budget',proposed_action:'Increase Meta budget',agent:'advertising'},a.cookie)).data;
 assert.equal(policyRow.verdict,'approval_required');
 const emitted=(await request(autonomy+'/events',200,'POST',{kind:'manual_signal',event_key:'manual:'+randomUUID(),priority:2,subject:null},a.cookie)).data;
 assert.ok(emitted.id);
 assert.equal(await cycle(),true);
 assert.equal(await processBusinessTask(pool),true);
 const command=(await request(root+'/command',200,'GET',undefined,a.cookie)).data;
 assert.ok(command.metrics.customers>=1);
 assert.ok(Array.isArray(command.decisions));
 await request(root+'/command',404,'GET',undefined,b.cookie);
 await add('customers',{name:'Retry fixture',email:null,phone:null,segment:'Retail',tags:[],notes:''});
 const retryFixture=await owner.connect();
 try {
  await retryFixture.query('BEGIN');
  // An isolated constraint forces the decision write to fail after event processing starts.
  await retryFixture.query(`ALTER TABLE pilot.business_decisions ADD CONSTRAINT fixture_retry_guard CHECK(company_id<>'${first}') NOT VALID`);
  for(let attempt=1;attempt<=3;attempt++){
   assert.equal((await retryFixture.query('SELECT pilot.run_business_cycle(false) AS worked')).rows[0].worked,true);
   const {rows:[event]}=await retryFixture.query(`SELECT status,attempts,error FROM pilot.business_events
    WHERE company_id=$1 AND attempts>0 AND error IS NOT NULL ORDER BY created_at DESC LIMIT 1`,[first]);
   assert.equal(event.attempts,attempt);
   assert.equal(event.status,attempt===3?'failed':'queued');
   assert.match(event.error,/23514/);
   await retryFixture.query('UPDATE pilot.business_events SET next_attempt=now() WHERE company_id=$1 AND error IS NOT NULL',[first]);
  }
 } finally {await retryFixture.query('ROLLBACK');retryFixture.release();}
 await request(autonomy,200,'PUT',policy,a.cookie);
 const otherAutonomy=other+'/autonomy';
 for(const specialist of ['supervisor','marketing'])await request(other+'/agents/'+specialist,200,'PUT',config,b.cookie);
 await request(otherAutonomy,200,'PUT',{...policy,enabled:true,model_reviews:true},b.cookie);
 assert.equal(await cycle(true),true);
 const delegated=(await request(otherAutonomy,200,'GET',undefined,b.cookie)).data.events[0];
 assert.equal(delegated.supervisor_status,'queued');
 await request(otherAutonomy,200,'PUT',{...policy,model_reviews:false},b.cookie);
 const priorProviderRequests=modelInputs.length;
 await processSupervisorStage(pool);
 assert.equal((await request(otherAutonomy,200,'GET',undefined,b.cookie)).data.events[0].supervisor_status,'cancelled');
 assert.equal(modelInputs.length,priorProviderRequests);
 const limitedPlan='fixture-'+randomUUID();
 await owner.query("INSERT INTO pilot.plans VALUES($1,'Limited test',1,1,1)",[limitedPlan]);
 await owner.query('UPDATE pilot.subscriptions SET plan_id=$2 WHERE company_id=$1',[first,limitedPlan]);
 const overMember=(await request(team+'/invitations',201,'POST',{email:b.email,role:'member'},a.cookie)).data;
 await request('/invitations/accept',409,'POST',{code:overMember.code},b.cookie);
 await request(agents+'/inventory/runs',409,'POST',{...task,id:randomUUID()},a.cookie);
 assert.equal((await request(ops+'subscription',200,'GET',undefined,a.cookie)).data.subscription.plan_id,limitedPlan);
 await request('/logout',204,'POST',{},a.cookie);
 await request('/me',401,'GET',undefined,a.cookie);
});
