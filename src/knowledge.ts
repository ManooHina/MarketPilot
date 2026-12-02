import type { PoolClient } from 'pg';
import { z } from 'zod';
import { embed, embeddingModel } from './model.ts';

export const sourceInput=z.object({title:z.string().trim().min(1).max(150),text:z.string().trim().min(1).max(20000)});

export function chunks(input:string) {
 const parts=Array.from(input.trim());
 const output:string[]=[];
 for(let start=0;start<parts.length;start+=800) {
  const part=parts.slice(start,start+1000).join('').trim();
  if(part) output.push(part);
  if(start+1000>=parts.length) break;
 }
 return output;
}

export async function ingest(db:PoolClient,company:string,input:z.infer<typeof sourceInput>,file?:{name:string;type:string;bytes:number}) {
 const model=embeddingModel();
 const parts=chunks(input.text);
 const {vectors,tokens}=await embed(model,parts);
 const {rows:[source]}=await db.query(`INSERT INTO pilot.knowledge_sources(company_id,title,file_name,file_type,file_bytes)
  VALUES($1,$2,$3,$4,$5) RETURNING id,title,created_at,file_name,file_type,file_bytes`,[company,input.title,file?.name,file?.type,file?.bytes]);
 await db.query(`INSERT INTO pilot.knowledge_chunks(company_id,source_id,position,body,model,embedding)
  SELECT $1,$2,ordinality-1,entry->>'body',$3,ARRAY(SELECT value::real FROM jsonb_array_elements_text(entry->'embedding'))
  FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY AS item(entry,ordinality)`,
  [company,source.id,model,JSON.stringify(parts.map((body,i)=>({body,embedding:vectors[i]})))]);
 return {...source,chunks:parts.length,tokens};
}

function cosine(a:number[],b:number[]) {
 let dot=0, left=0, right=0;
 for(let i=0;i<a.length;i++) {dot+=a[i]*b[i];left+=a[i]*a[i];right+=b[i]*b[i];}
 return left&&right ? dot/Math.sqrt(left*right) : 0;
}
export async function retrieve(db:PoolClient,company:string,task:string) {
 const model=embeddingModel();
 const {rows}=await db.query<{source_id:string;position:number;title:string;body:string;embedding:number[]}>(`
  SELECT c.source_id,c.position,s.title,c.body,c.embedding FROM pilot.knowledge_chunks c
  JOIN pilot.knowledge_sources s ON (s.company_id,s.id)=(c.company_id,c.source_id)
  WHERE c.company_id=$1 AND c.model=$2 AND s.status='active'
  ORDER BY s.created_at DESC,c.source_id,c.position LIMIT 500`,[company,model]);
 if(!rows.length) return {sources:[],tokens:0};
 const {vectors:[query],tokens}=await embed(model,[task]);
 const sources=rows.map(({embedding,...source})=>({...source,score:cosine(query,embedding)}))
  .filter(source=>source.score>0).sort((a,b)=>b.score-a.score).slice(0,5);
 return {sources,tokens};
}
