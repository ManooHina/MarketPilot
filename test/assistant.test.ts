import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {createApp} from '../src/api.ts';

test('assistant reads authorized PostgreSQL records and reports unavailable model and API failures',async t=>{
 const pool=new Pool({connectionString:process.env.DATABASE_URL});
 const owner=new Pool({connectionString:process.env.TEST_OWNER_DATABASE_URL});
 const server=createApp(pool).listen(0,'127.0.0.1');
 t.after(async()=>{server.close();await pool.end();await owner.end();});
 await once(server,'listening');
 const address=server.address();
 assert.ok(address&&typeof address==='object');
 const base='http://127.0.0.1:'+address.port+'/api';
 async function request(path:string,status:number,method='GET',body?:object,cookie?:string){
  const response=await fetch(base+path,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{})},body:body?JSON.stringify(body):undefined});
  const data=await response.json();
  assert.equal(response.status,status,JSON.stringify(data));
  return {data,cookie:response.headers.get('set-cookie')?.split(';')[0]};
 }
 async function create(name:string){
  const credentials={email:randomUUID()+'@example.com',password:'Synthetic assistant test!'};
  await request('/register',201,'POST',credentials);
  const {cookie}=await request('/login',200,'POST',credentials);
  const {data}=await request('/companies',201,'POST',{name,industry:'Retail',country:'Pakistan'},cookie);
  return {path:'/companies/'+data.id,id:data.id,cookie,email:credentials.email};
 }
 const alice=await create('Assistant fixture');
 const bob=await create('Empty assistant fixture');
 const brand=(await request(alice.path+'/brands',201,'POST',{name:'Fixture',voice:'Practical'},alice.cookie)).data;
 const product=(await request(alice.path+'/products',201,'POST',{brand_id:brand.id,name:'Laptop',sku:'LAP-TEST',quantity:12,price_minor:1000,currency:'PKR'},alice.cookie)).data;
 await request(alice.path+'/products/'+product.id,200,'PATCH',{quantity:2},alice.cookie);
 const ask=async(question:string)=>(await request(alice.path+'/assistant',200,'POST',{question},alice.cookie)).data;
 const {rows:[record]}=await owner.query('SELECT quantity,low_stock FROM pilot.products WHERE company_id=$1 AND id=$2',[alice.id,product.id]);
 assert.equal((await ask('Mere paas kitne products hain?')).rows[0].total,1);
 assert.equal((await ask('کتنی مصنوعات ہیں؟')).rows[0].total,1);
 assert.equal((await ask('Show company information')).rows[0].name,'Assistant fixture');
 assert.equal((await ask('Show product catalog')).rows[0].sku,'LAP-TEST');
 assert.deepEqual((await ask('Laptop ka current stock kitna hai?')).rows,[{name:'Laptop',sku:'LAP-TEST',quantity:record.quantity,threshold:record.low_stock}]);
 assert.equal((await ask('Which products are low in stock?')).rows[0].quantity,record.quantity);
 assert.equal((await ask('Show me the last 7 days of stock movements.')).rows[0].stock_change,-10);
 assert.equal((await ask('Laptop ka stock 50 units kar do')).topic,'unsupported');
 assert.equal((await ask('Who handles inventory?')).rows[0].name,'Inventory Manager');
 await request(alice.path+'/operations/products/'+product.id+'/price-review',201,'POST',{price_minor:1200},alice.cookie);
 assert.equal((await ask('Show pending approvals.')).rows[0].action,'product_price');
 await request(alice.path+'/agents/inventory',200,'PUT',{enabled:true,instructions:'Use catalog counts',catalog_access:true},alice.cookie);
 await request(alice.path+'/agents/inventory/runs',201,'POST',{id:randomUUID(),provider:'local',prompt:'Review stock'},alice.cookie);
 assert.equal((await ask('Inventory Manager ne last kya kaam kiya?')).rows[0].task,'Review stock');
 assert.deepEqual((await ask('Show workflow execution history')).rows,[]);
 assert.deepEqual((await ask('Which products need reordering?')).rows,[]);
 assert.equal((await request(bob.path+'/assistant',200,'POST',{question:'Show product catalog'},bob.cookie)).data.rows.length,0);
 await request(alice.path+'/assistant',401,'POST',{question:'Which products are low in stock?'});
 await request(alice.path+'/assistant',404,'POST',{question:'Which products are low in stock?'},bob.cookie);
 await owner.query("INSERT INTO pilot.memberships SELECT $1,id,'analyst' FROM pilot.users WHERE email=$2",[alice.id,bob.email]);
 assert.equal((await request(alice.path+'/assistant',200,'POST',{question:'Product count'},bob.cookie)).data.rows[0].total,1);
 await request(alice.path+'/assistant',403,'POST',{question:'Show pending approvals'},bob.cookie);
 await request(alice.path+'/assistant',400,'POST',{question:'Stock',companyId:bob.id},alice.cookie);
 const modelKeys=['OPENAI_API_KEY','OPENAI_MODEL','ENABLE_ASSISTANT_MODEL'];
 const previous=modelKeys.map(key=>process.env[key]);
 t.after(()=>modelKeys.forEach((key,i)=>{if(previous[i]===undefined)delete process.env[key];else process.env[key]=previous[i];}));
 for(const key of modelKeys)delete process.env[key];
 assert.equal((await request(alice.path+'/assistant',200,'GET',undefined,alice.cookie)).data.modelConfigured,false);
 await request(alice.path+'/assistant',503,'POST',{question:'Stock',mode:'model'},alice.cookie);
 const {rows:[audit]}=await owner.query("SELECT count(*)::int AS total FROM pilot.audit WHERE company_id=$1 AND action LIKE 'assistant.lookup.%'",[alice.id]);
 assert.ok(audit.total>=9);
 process.env.OPENAI_API_KEY='test-transport-only';
 process.env.OPENAI_MODEL='test-model';
 process.env.ENABLE_ASSISTANT_MODEL='1';
 const realFetch=globalThis.fetch;
 let providerCalls=0;
 const transport=t.mock.method(globalThis,'fetch',async(...args:Parameters<typeof fetch>)=>{
  if(String(args[0])!=='https://api.openai.com/v1/responses')return realFetch(...args);
  providerCalls++;
  const body=JSON.parse(String(args[1]?.body));
  assert.deepEqual(JSON.parse(body.input),{question:'Find Laptop'});
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',
   text:providerCalls===1?JSON.stringify({topic:'stock',language:'en',product:'Laptop',days:7,agent:''}):'invalid response'}]}],
   usage:{total_tokens:12}});
 });
 try {
  const answer=await request(alice.path+'/assistant',200,'POST',{question:'Find Laptop',mode:'model'},alice.cookie);
  assert.equal(answer.data.rows[0].quantity,record.quantity);
  assert.equal(answer.data.mode,'model');
  await request(alice.path+'/assistant',502,'POST',{question:'Find Laptop',mode:'model'},alice.cookie);
  assert.equal(providerCalls,2);
 } finally {transport.mock.restore();}
 const connect=pool.connect.bind(pool);
 pool.connect=(()=>Promise.reject(new Error('synthetic connection failure'))) as typeof pool.connect;
 try {
  const failure=await request(alice.path+'/assistant',500,'POST',{question:'Stock'},alice.cookie);
  assert.equal(failure.data.error,'Request failed');
 } finally {pool.connect=connect;}
});
