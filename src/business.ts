import {z} from 'zod';
import type {PoolClient} from 'pg';
import {parse} from 'csv-parse/sync';
import {stringify} from 'csv-stringify/sync';

const name=z.string().trim().min(1).max(120);
const details=z.string().trim().max(3000);
const uid=z.uuid();
const optId=uid.nullable();
const amount=z.number().int().min(0).max(2147483647);
const currency=z.string().regex(/^[A-Z]{3}$/);
const media=z.array(z.object({url:z.url({protocol:/^https$/}),label:name})).max(12);
const assignment=z.object({assignee:optId});
const stages=z.enum(['new','qualified','proposal','won','lost']);
const priorities=z.enum(['low','normal','high','urgent']);
const conversation=z.enum(['open','pending','resolved']);
const customer=z.object({name,email:z.email().nullable(),phone:z.string().max(40).nullable(),segment:name,tags:z.array(name).max(20),notes:details});
const catalogDetails=z.object({category_id:optId,supplier_id:optId,barcode:name.nullable(),description:details,low_stock:amount,cost_minor:amount.nullable(),media});
const post=z.object({caption:details,media,scheduled_at:z.iso.datetime().nullable()});
const campaign=z.object({title:name,objective:name,targeting:details,budget_minor:amount,currency});
export const resources={
 categories:{create:z.object({name,parent_id:optId})},
 suppliers:{create:z.object({name,email:z.email()})},
 variants:{create:z.object({product_id:uid,sku:name,barcode:name.nullable(),attributes:z.record(z.string().min(1).max(80),name),quantity:amount}),update:z.object({quantity:amount})},
 purchases:{create:z.object({supplier_id:uid,product_id:uid,quantity:amount.min(1),cost_minor:amount})},
 stock_movements:{},
 products:{update:catalogDetails.extend({name:name.optional(),sku:name.optional(),brand_id:uid.optional()})},
 customers:{create:customer,update:customer},
 pipelines:{create:z.object({name})},
 leads:{create:z.object({customer_id:uid,pipeline_id:uid,title:name,assignee:optId,value_minor:amount,currency}),update:assignment.extend({stage:stages})},
 followups:{create:z.object({lead_id:uid,title:name,due_at:z.iso.datetime()}),update:z.object({completed_at:z.iso.datetime().nullable()})},
 interactions:{create:z.object({customer_id:uid,body:details.min(1)})},
 conversations:{create:z.object({customer_id:uid,subject:name,assignee:optId,priority:priorities}),update:assignment.extend({status:conversation,priority:priorities})},
 messages:{create:z.object({conversation_id:uid,kind:z.enum(['incoming','internal','draft']),body:details.min(1)})},
 channel_accounts:{create:z.object({kind:z.enum(['social','advertising']),platform:z.enum(['facebook','instagram','linkedin','tiktok','google']),label:name,external_id:name})},
 social_posts:{create:post.extend({account_id:uid}),update:post},
 ad_campaigns:{create:campaign.extend({account_id:uid}),update:campaign},
 ad_metrics:{create:z.object({campaign_id:uid,observed_on:z.iso.date(),impressions:amount,clicks:amount,spend_minor:amount,conversions:amount,source:name})},
} satisfies Record<string,{create?:z.ZodType;update?:z.ZodType}>;
export type Resource=keyof typeof resources;
export const resourceKey=z.custom<Resource>(value=>typeof value==='string'&&Object.hasOwn(resources,value));
export const listInput=z.object({q:z.string().trim().max(100).optional(),offset:z.coerce.number().int().min(0).max(100000).default(0),
 category:uid.optional(),stock:z.enum(['low','out']).optional(),parent:uid.optional()});
const sortColumn:Partial<Record<Resource,string>>={stock_movements:'id DESC',products:'name,id',messages:'created_at DESC,id',followups:'due_at,id',social_posts:'scheduled_at NULLS LAST,id',ad_metrics:'observed_on DESC,id'};
const parentColumn:Partial<Record<Resource,string>>={messages:'conversation_id',interactions:'customer_id',variants:'product_id',stock_movements:'product_id',ad_metrics:'campaign_id'};
export async function listRecords(db:PoolClient,company:string,resource:Resource,query:z.infer<typeof listInput>) {
 let search=resource==='products'?' AND ($3::text IS NULL OR strpos(lower(name || sku || coalesce(barcode,\'\')),lower($3))>0) AND ($4::uuid IS NULL OR category_id=$4) AND ($5::text IS NULL OR ($5=\'low\' AND quantity<=low_stock) OR ($5=\'out\' AND quantity=0))':'';
 const params:unknown[]=[company,query.offset];
 if(resource==='products') params.push(query.q||null,query.category||null,query.stock||null);
 if(query.parent&&parentColumn[resource]) {
  params.push(query.parent);
  search+=' AND '+parentColumn[resource]+'=$'+params.length;
 }
 const {rows}=await db.query('SELECT * FROM pilot.'+resource+' WHERE company_id=$1'+search+' ORDER BY '+(sortColumn[resource]??'id')+' OFFSET $2 LIMIT 51',params);
 return {rows:rows.slice(0,50),next:rows.length>50?query.offset+50:null};
}

export async function writeRecord(db:PoolClient,company:string,resource:Resource,body:unknown,id?:string) {
 const entry: {create?:z.ZodType;update?:z.ZodType}=resources[resource];
 const schema=id?entry.update:entry.create;
 if(!schema)return undefined;
 const data=schema.parse(body) as Record<string,unknown>;
 if(resource==='leads'&&id) {
  const {rows:[row]}=await db.query(`UPDATE pilot.leads SET stage=$3,assignee=$4,
   closed_at=CASE WHEN $3 IN ('won','lost') THEN coalesce(closed_at,now()) END WHERE company_id=$1 AND id=$2 RETURNING *`,
   [company,id,data.stage,data.assignee]);
  return row;
 }
 const cols=Object.keys(data);
 const values=cols.map(key=>['attributes','media'].includes(key)?JSON.stringify(data[key]):data[key]);
 const {rows:[row]}=id?await db.query('UPDATE pilot.'+resource+' SET '+cols.map((key,i)=>key+'=$'+(i+3)).join(',')+' WHERE company_id=$1 AND id=$2 RETURNING *',[company,id,...values])
  :await db.query('INSERT INTO pilot.'+resource+'(company_id,'+cols.join(',')+') VALUES('+['$1',...cols.map((_,i)=>'$'+(i+2))].join(',')+') RETURNING *',[company,...values]);
 return row;
}
const csvColumns=['brand_id','sku','name','price_minor','currency','quantity'];
export async function importProducts(db:PoolClient,company:string,source:string) {
 let records:unknown[];
 try {records=parse(source,{columns:header=>{if(header.join(',')!==csvColumns.join(','))throw new Error('header');return header;},bom:true,skip_empty_lines:true,max_record_size:2000});}
 catch {throw new Error('CSV columns must be '+csvColumns.join(', '));}
 const integer=z.string().regex(/^\d+$/).transform(Number).pipe(amount);
 const rows=z.array(z.object({brand_id:uid,sku:name,name,price_minor:integer,currency,quantity:integer})).min(1).max(100).parse(records);
 for(const row of rows)await db.query('INSERT INTO pilot.products(company_id,brand_id,sku,name,price_minor,currency,quantity) VALUES($1,$2,$3,$4,$5,$6,$7)',[company,row.brand_id,row.sku,row.name,row.price_minor,row.currency,row.quantity]);
 return {imported:rows.length};
}
export async function exportProducts(db:PoolClient,company:string) {
 const {rows}=await db.query('SELECT '+csvColumns.join(',')+' FROM pilot.products WHERE company_id=$1 ORDER BY sku LIMIT 10000',[company]);
 return {csv:stringify(rows,{columns:csvColumns,header:true,escape_formulas:true}),count:rows.length,limit:10000};
}
