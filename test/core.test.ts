import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {createApp} from '../src/api.ts';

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
 assert.equal((await pool.query('SELECT * FROM pilot.products')).rowCount,0);
 await request('/logout',204,'POST',{},a.cookie);
 await request('/me',401,'GET',undefined,a.cookie);
});
