import {z} from 'zod';
import type {PoolClient} from 'pg';
import {agents} from './agents.ts';
import {draft,modelAvailable} from './model.ts';

const topics=['company','count','catalog','stock','low','reorder','movements','agents','workflows','approvals','responsibility','unsupported'] as const;
const specialists=['inventory','sales','marketing','support'] as const;
const language=z.enum(['en','ur','roman']);
const planSchema=z.object({topic:z.enum(topics),language,product:z.string().max(120),
 days:z.number().int().min(1).max(90),agent:z.enum([...specialists,''])});
type Plan=z.infer<typeof planSchema>;
export const assistantInput=z.object({question:z.string().trim().min(1).max(500),mode:z.enum(['lookup','model']).default('lookup')}).strict();
export const assistantModelStatus=()=>modelAvailable()&&process.env.ENABLE_ASSISTANT_MODEL==='1';

export function lookupPlan(question:string):Plan {
 const q=question.normalize('NFKC').toLowerCase();
 const lang=/[\u0600-\u06ff]/u.test(q)?'ur':/\b(mere|paas|kitne|kitna|kya|kaam|dikhao|maal|ka|ne|kam|pichle|din|hain)\b/.test(q)?'roman':'en';
 const agent=(specialists.find(key=>q.includes(key))??(/انوینٹری/.test(q)?'inventory':''));
 let topic:Plan['topic']='unsupported';
 if (/\b(change|delete|publish|refund|send|execute|approve|reject|set|increase|decrease|buy|mutate|update|adjust)\b|kar\s+(do|den)|تبدیل|بھیج|منظور کرو/.test(q)) topic='unsupported';
 else if (/approval|منظوری/.test(q)) topic='approvals';
 else if (/workflow|n8n|ورک فلو/.test(q)) topic='workflows';
 else if (/reorder|دوبارہ منگ|dobara mang/.test(q)) topic='reorder';
 else if (/movement|حرکت|آمد و رفت|stock history/.test(q)) topic='movements';
 else if (/low(?: in)? stock|out.of.stock|کم اسٹاک|اسٹاک کم|kam stock|stock kam/.test(q)) topic='low';
 else if (/responsib|who handles|zimmedar|ذمہ دار/.test(q)) topic='responsibility';
 else if (agent||/agent activity|ایجنٹ/.test(q)) topic=/stock|اسٹاک/.test(q)?'stock':'agents';
 else if (/stock|اسٹاک|quantity|مقدار/.test(q)) topic='stock';
 else if (/how many|kitne|kitni|کتنے|کتنی|product count/.test(q)) topic='count';
 else if (/catalog|products?|sku|مصنوعات|پروڈکٹ/.test(q)) topic='catalog';
 else if (/company|business profile|کمپنی/.test(q)) topic='company';
 const days=Number(q.match(/(\d+)\s*(?:days?|din|دن)/)?.[1]??7);
 return {topic,language:lang,product:'',days:Math.min(90,Math.max(1,days)),agent};
}

export async function modelPlan(question:string):Promise<Plan> {
 const format={type:'json_schema',name:'assistant_read_intent',strict:true,schema:{
  type:'object',additionalProperties:false,required:['topic','language','product','days','agent'],properties:{
   topic:{type:'string',enum:topics},language:{type:'string',enum:['en','ur','roman']},product:{type:'string'},
   days:{type:'integer'},agent:{type:'string',enum:[...specialists,'']},
  }}};
 const {output}=await draft('Classify a read-only business question in English, Urdu or Roman Urdu. Return unsupported for any action or unrelated request. Extract only the requested product name or SKU, or an empty string. Default to 7 days. Never invent company facts or commands.',{question},format);
 return planSchema.parse(JSON.parse(output));
}

const headers={
 company:['Company profile','Company profile','کمپنی کی معلومات'],
 count:['Total products','Kul products','کل مصنوعات'],
 catalog:['Product catalog','Product catalog','مصنوعات کی فہرست'],
 stock:['Current stock','Maujooda stock','موجودہ اسٹاک'],
 low:['At or below reorder threshold','Kam ya khatam stock','کم یا ختم شدہ اسٹاک'],
 reorder:['Recorded reorder recommendations','Record shuda reorder mashwaray','دوبارہ منگوانے کی محفوظ سفارشات'],
 movements:['Stock movements','Stock ki aamad o raft','اسٹاک میں تبدیلیاں'],
 agents:['Recent agent activity','Agents ka haal ka kaam','ایجنٹس کی حالیہ سرگرمی'],
 workflows:['Recent workflow executions','Haal ke workflow runs','حالیہ ورک فلو سرگرمی'],
 approvals:['Pending approvals','Manzoori ke muntazir','زیر التوا منظوریاں'],
 responsibility:['Existing specialist responsibility','Maujooda agent ki zimmedari','موجودہ ایجنٹ کی ذمہ داری'],
 unsupported:['Ask a read-only company question.','Company data ka sirf parhne wala sawal poochhein.','کمپنی کے ریکارڈ سے متعلق سوال پوچھیں۔'],
} satisfies Record<Plan['topic'],string[]>;

export async function readAssistant(db:PoolClient,company:string,question:string,plan:Plan) {
 const sources:Partial<Record<Plan['topic'],string>>={company:'Company profile',count:'Product catalog',catalog:'Product catalog',
  stock:'Product catalog',low:'Product catalog',reorder:'Supervisor decisions',movements:'Stock movement ledger',
  agents:'Agent runs',workflows:'Workflow executions',approvals:'Approval inbox',responsibility:'Existing agent registry'};
 const params=[company];
 let sql:string|undefined;
 switch(plan.topic) {
 case 'company': sql='SELECT name,industry,country FROM pilot.companies WHERE id=$1'; break;
 case 'count': sql='SELECT count(*)::int AS total FROM pilot.products WHERE company_id=$1'; break;
 case 'catalog': sql='SELECT name,sku,quantity FROM pilot.products WHERE company_id=$1 ORDER BY name,sku LIMIT 20'; break;
 case 'stock':
  params.push(question.normalize('NFKC'),plan.product);
  sql=`SELECT name,sku,quantity,low_stock AS threshold FROM pilot.products WHERE company_id=$1 AND
   (lower(sku)=lower($3) OR lower(name)=lower($3) OR strpos(lower($2),lower(sku))>0 OR strpos(lower($2),lower(name))>0)
   ORDER BY length(name) DESC,sku LIMIT 20`; break;
 case 'low': sql='SELECT name,sku,quantity,low_stock AS threshold FROM pilot.products WHERE company_id=$1 AND quantity<=low_stock ORDER BY quantity,sku LIMIT 20'; break;
 case 'reorder': sql=`SELECT result->>'sku' AS sku,result->>'recommended_reorder' AS suggested_units,created_at
  FROM pilot.business_decisions WHERE company_id=$1 AND action='inventory_check' AND result ? 'recommended_reorder' ORDER BY created_at DESC LIMIT 20`; break;
 case 'movements':
  params.push(String(plan.days));
  sql=`SELECT p.name,p.sku,m.quantity-m.previous AS stock_change,m.quantity,m.recorded_at
   FROM pilot.stock_movements m JOIN pilot.products p ON (p.company_id,p.id)=(m.company_id,m.product_id)
   WHERE m.company_id=$1 AND m.recorded_at>=now()-make_interval(days=>$2::int) ORDER BY m.recorded_at DESC,m.id DESC LIMIT 20`; break;
 case 'agents':
  params.push(plan.agent);
  sql=`SELECT agent,status,provider,left(prompt,200) AS task,created_at,finished_at FROM pilot.agent_runs
   WHERE company_id=$1 AND ($2='' OR agent=$2) ORDER BY created_at DESC,id DESC LIMIT 20`; break;
 case 'workflows': sql='SELECT action_key,status,attempt,updated_at FROM pilot.workflow_executions WHERE company_id=$1 ORDER BY updated_at DESC,id DESC LIMIT 20'; break;
 case 'approvals': sql="SELECT action,status,created_at FROM pilot.approval_requests WHERE company_id=$1 AND status='pending' ORDER BY created_at DESC,run_id DESC LIMIT 20"; break;
 }
 const rows=sql?(await db.query<Record<string,unknown>>(sql,params)).rows:plan.topic==='responsibility'?
  agents.filter(([key])=>plan.agent?key===plan.agent:specialists.some(agent=>agent===key))
   .map(([,name,responsibility])=>({name,responsibility})):[];
 const langIndex=plan.language==='ur'?2:plan.language==='roman'?1:0;
 const empty=['No matching records. For a stock lookup, include the product name or SKU.','Koi record nahin mila. Stock ke liye product ka naam ya SKU likhein.','کوئی مماثل ریکارڈ نہیں ملا۔ اسٹاک کے لیے نام یا SKU لکھیں۔'];
 const title=headers[plan.topic][langIndex];
 const notes=plan.topic==='movements'?['Days queried','Din','دن'][langIndex]+' '+plan.days:undefined;
 return {title,message:rows.length||plan.topic==='unsupported'?notes:empty[langIndex],rows,
  topic:plan.topic,source:sources[plan.topic]??null,retrievedAt:new Date().toISOString(),
  language:plan.language,limited:rows.length===20};
}
