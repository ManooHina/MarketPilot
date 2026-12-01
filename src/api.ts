import express, { type Request, type Response, type NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import { Pool, type PoolClient } from 'pg';
import { promisify } from 'node:util';
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { z } from 'zod';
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
 app.use(express.json({ limit: '32kb' }));
 app.use('/api', (req,res,next) => {
  res.set('Cache-Control','no-store');
  res.set('X-Content-Type-Options','nosniff');
  if (!['GET','HEAD'].includes(req.method) && (!req.is('application/json') || req.get('sec-fetch-site') === 'cross-site'))
   return next(new Denied(415,'Same-site JSON request required'));
  next();
 });
 const cookie = secure ? '__Host-pilot' : 'pilot';
 const options = { httpOnly:true, sameSite:'strict' as const, secure, path:'/' };
 const token = (req: Request) => req.headers.cookie?.split(';').map(v=>v.trim()).find(v=>v.startsWith(cookie+'='))?.slice(cookie.length+1);
 app.get('/api/health', (_req,res)=>res.json({status:'ok'}));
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
 app.get('/api/me',authenticated(async(_req,_db,user)=>user));
 app.get('/api/companies',authenticated(async(_req,db)=>(await db.query('SELECT * FROM pilot.companies ORDER BY name,id')).rows));
 app.post('/api/companies',authenticated(async(req,db)=>{
  const {name,industry,country}=z.object({name:text,industry:text,country:text}).parse(req.body);
  return (await db.query('SELECT pilot.onboard($1,$2,$3) AS id',[name,industry,country])).rows[0];
 },201));
 app.get('/api/companies/:company/:section',authenticated(async(req,db)=>{
  const id=await company(req,db);
  const section=z.enum(['brands','products','audit']).parse(req.params.section);
  if(section==='audit') await company(req,db,true);
  return (await db.query('SELECT * FROM pilot.'+section+' WHERE company_id=$1 ORDER BY id DESC LIMIT 200',[id])).rows;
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
  if(error instanceof z.ZodError) return res.status(400).json({error:'Check required fields and formats'});
  const code=(error as {code?:string,type?:string}).code;
  if(code==='23505') return res.status(409).json({error:'Record already exists'});
  if(code==='23503') return res.status(400).json({error:'Referenced record unavailable'});
  if((error as {type?:string}).type==='entity.parse.failed') return res.status(400).json({error:'Malformed JSON'});
  if((error as {type?:string}).type==='entity.too.large') return res.status(413).json({error:'Request too large'});
  console.error('Request failed',code ?? (error instanceof Error ? error.name : 'unknown'));
  res.status(500).json({error:'Request failed'});
 });
 return app;
}
