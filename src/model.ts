import { z } from 'zod';
export const modelAvailable = () => Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_MODEL);
export const embeddingModel = () => process.env.OPENAI_EMBEDDING_MODEL ?? 'text-embedding-3-small';

export class ModelError extends Error {
 readonly code: number;
 constructor(message:string, code=0) { super(message); this.code=code; }
}

async function openAI(endpoint:string, body:object) {
 const key=process.env.OPENAI_API_KEY;
 if(!key) throw new ModelError('Configure OPENAI_API_KEY on the server.');
 for(let attempt=1;attempt<=2;attempt++) {
  let response:Response;
  try {
   response=await fetch('https://api.openai.com/v1/'+endpoint,{
    method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    signal:AbortSignal.timeout(10000),body:JSON.stringify(body),
   });
  } catch {
   throw new ModelError('OpenAI connection failed or timed out. The provider outcome is unknown.');
  }
  if(response.ok) {
   try {return await response.json() as unknown;}
   catch {throw new ModelError('OpenAI response could not be read. The provider outcome is unknown.');}
  }
  if(attempt===1 && (response.status===429 || response.status===503)) {
   const retryAfter=response.headers.get('retry-after');
   const delay=retryAfter===null ? 500 : Number(retryAfter)*1000;
   if(Number.isFinite(delay) && delay>=0 && delay<=1500) {
    await new Promise(resolve=>setTimeout(resolve,delay));
    continue;
   }
  }
  const uncertain=response.status===502||response.status===504;
  throw new ModelError('OpenAI request failed (HTTP '+response.status+').'+
   (uncertain?' The provider outcome is unknown.':''),response.status);
 }
 throw new ModelError('OpenAI retry limit reached.');
}

const responseSpec=z.object({
 status:z.literal('completed'),
 output:z.array(z.object({type:z.string(),content:z.array(z.object({type:z.string(),text:z.string().optional()})).optional()})),
 usage:z.object({total_tokens:z.number().int().nonnegative()}),
});

export async function draft(instructions:string,input:object,format?:object) {
 const model=process.env.OPENAI_MODEL;
 if(!model) throw new ModelError('Configure OPENAI_MODEL on the server.');
 const result=responseSpec.safeParse(await openAI('responses',{
  model,store:false,max_output_tokens:1600,instructions,input:JSON.stringify(input),
  ...(format?{text:{format}}:{}),
 }));
 if(!result.success) throw new ModelError('The model did not return a completed response.');
 const output=result.data.output.filter(item=>item.type==='message').flatMap(item=>item.content??[])
  .filter(item=>item.type==='output_text').map(item=>item.text).filter(Boolean).join('\n');
 if(!output) throw new ModelError('The model returned no text.');
 return {output,tokens:result.data.usage.total_tokens};
}

export async function embed(model:string,input:string[]) {
 const schema=z.object({data:z.array(z.object({index:z.number().int().nonnegative(),embedding:z.array(z.number()).length(256)})),
  usage:z.object({total_tokens:z.number().int().nonnegative()})});
 const result=schema.safeParse(await openAI('embeddings',{model,input,dimensions:256,encoding_format:'float'}));
 if(!result.success) throw new ModelError('Invalid embeddings returned.');
 const rows=result.data.data.sort((a,b)=>a.index-b.index);
 if(rows.length!==input.length || rows.some((row,i)=>row.index!==i)) throw new ModelError('Incomplete embeddings returned.');
 return {vectors:rows.map(row=>row.embedding),tokens:result.data.usage.total_tokens};
}
