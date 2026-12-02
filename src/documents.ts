import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
export const maxDocumentBytes=2*1024*1024;
let active=0;
export class DocumentError extends Error {
 readonly status:number;
 constructor(status:number,message:string){super(message);this.status=status;}
}
export async function extractDocument(bytes:Buffer,type:'pdf'|'docx'):Promise<string> {
 if(!bytes.length) throw new DocumentError(422,'Document is empty');
 if(bytes.length>maxDocumentBytes) throw new DocumentError(413,'Document exceeds 2 MiB');
 if(active>=2) throw new DocumentError(429,'Document processors are busy');
 const worker=fork(fileURLToPath(new URL('./document-worker.ts',import.meta.url)),[],{
  execArgv:['--max-old-space-size=96'],serialization:'advanced',silent:true,env:{SystemRoot:process.env.SystemRoot},
 });
 worker.stdout?.resume();
 worker.stderr?.resume();
 active++;
 try {
  return await new Promise<string>((resolve,reject)=>{
   let result:{text?:string;error?:string}|undefined;
   const timeout=setTimeout(()=>reject(new DocumentError(422,'Document extraction exceeded the time limit')),10000);
   worker.once('message',data=>{result=data as typeof result;});
   worker.once('error',()=>reject(new DocumentError(422,'Document could not be processed within resource limits')));
   worker.once('close',code=>{
    clearTimeout(timeout);
    if(code===0&&result?.text) resolve(result.text);
    else reject(new DocumentError(422,result?.error??'Document extraction stopped unexpectedly'));
   });
   worker.send({bytes,type},error=>{if(error)reject(new DocumentError(422,'Document could not be sent to the processor'));});
  });
 } finally {
  if(worker.exitCode===null&&worker.signalCode===null) worker.kill();
  active--;
 }
}
