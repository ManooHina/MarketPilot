import { useEffect, useState } from 'react';

type Request = <T>(path:string,method?:string,body?:object)=>Promise<T>;
type RunSummary = {id:string;task:string;status:string;can_cancel:boolean};
type Run = {id:string;task:string;output:string|null;error:string|null;tokens:number;
 job:{status:string;attempts:number;current_stage:string|null;current_step:number|null;error:string|null;outcome:string|null};
 operations:{operation_key:string;stage:string;step:number|null;status:string;error:string|null}[];
 steps:{position:number;agent:string;task:string;dependencies:number[];status:string;output:string|null;error:string|null}[]};
type Source = {id:string;title:string;file_type:string|null;file_bytes:number|null};
type Approval = {run_id:string;action:string;proposal:string;status:string;reason:string|null;decided_at:string|null;decided_by:string|null};
const running=['queued','running'];
const actions=[['draft','Internal draft'],['publish','Publish social content'],['launch_ads','Launch advertisements'],['ad_budget','Change advertising budget'],['product_price','Change product price'],['refund','Issue refund'],['sensitive_message','Send sensitive message'],['destructive','Destructive action'],['financial','Financial commitment']];

export function EngineWorkspace({scope,api,modelAvailable,embeddingsAvailable}:{scope:string;api:Request;modelAvailable:boolean;embeddingsAvailable:boolean}) {
 const [section,setSection]=useState('supervisor');
 const [run,setRun]=useState<Run>();
 const [runs,setRuns]=useState<RunSummary[]>([]);
 const [sources,setSources]=useState<Source[]>([]);
 const [approvals,setApprovals]=useState<{canDecide:boolean;requests:Approval[]}>();
 const [version,reload]=useState(0);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [sourceText,setSourceText]=useState('');
 const [document,setDocument]=useState<File>();
 const supervisor=scope+'/supervisor';
 useEffect(()=>{
  let current=true;
  async function load(){
   try {
    if(section==='supervisor') {const data=await api<RunSummary[]>(supervisor);if(current)setRuns(data);}
    if(section==='knowledge') {const data=await api<Source[]>(scope+'/knowledge');if(current)setSources(data);}
    if(section==='approvals') {const data=await api<{canDecide:boolean;requests:Approval[]}>(scope+'/approvals');if(current)setApprovals(data);}
   } catch(error){if(current)setError((error as Error).message);}
  }
  void load();
  return()=>{current=false;};
 },[section,scope,supervisor,version,api]);
 useEffect(()=>{
  if(section!=='supervisor')return;
  let current=true;
  let timer:ReturnType<typeof setTimeout>;
  const selected=run?.id;
  async function monitor(){
   try {
    const history=await api<RunSummary[]>(supervisor);
    if(current)setRuns(history);
    if(selected&&current) {
     const details=await api<Run>(supervisor+'/'+selected);
     if(current)setRun(details);
    }
   } catch(error){if(current)setError((error as Error).message);}
   finally {if(current)timer=setTimeout(()=>void monitor(),2000);}
  }
  timer=setTimeout(()=>void monitor(),2000);
  return()=>{current=false;clearTimeout(timer);};
 },[api,section,run?.id,supervisor]);
 async function action(operation:()=>Promise<void>) {
  setError('');setBusy(true);
  try {await operation();reload(value=>value+1);} catch(error){setError((error as Error).message);} finally{setBusy(false);}
 }
 return <section className="panel">
 <h2>Agent operations</h2>
 <div className="controls">{[['supervisor','Supervisor'],['knowledge','Knowledge base'],['approvals','Approval inbox']].map(([key,label])=><button type="button" key={key} className="secondary" aria-pressed={section===key} onClick={()=>{setError('');setSection(key);}}>{label}</button>)}</div>
 {error&&<p className="error" role="alert">{error}</p>}
 {section==='supervisor'&&<>
 <h3>Workflow Supervisor</h3>
 <p>{modelAvailable?'OpenAI drafts configured. Model requests may incur provider usage.':'Set OPENAI_API_KEY and OPENAI_MODEL on the server to enable AI execution.'}</p>
 <form onSubmit={event=>{
  event.preventDefault();const fields=new FormData(event.currentTarget);
  void action(async()=>{const data=await api<Run>(supervisor,'POST',{id:crypto.randomUUID(),task:fields.get('task'),action:fields.get('action')});setRun(data);});
 }}>
 <label>Supervisor task<textarea name="task" maxLength={2000} required/></label><label>Requested action<select name="action">{actions.map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
 <button disabled={busy||!modelAvailable}>Submit task</button>
 </form>
 <h3>Supervisor history</h3>
 {runs.length===0&&<p>No Supervisor tasks yet.</p>}
 {runs.map(item=><p key={item.id}><button className="secondary" disabled={busy} onClick={()=>void action(async()=>setRun(await api(supervisor+'/'+item.id)))}>{item.task}</button> · {item.status.replaceAll('_',' ')}</p>)}
 {run&&<div aria-live="polite"><h3>Selected task</h3><p>{run.task} · {run.job.status.replaceAll('_',' ')} · {run.tokens} tokens</p>
 <p>{run.job.attempts} stage attempts{run.job.current_stage?' · '+run.job.current_stage:''}{run.job.current_step===null?'':' · Step '+(run.job.current_step+1)}</p>
 {running.includes(run.job.status)&&<p>{modelAvailable?'Execution continues on the server while you are away.':'Execution waits for the server’s OpenAI configuration.'}</p>}
 {run.job.outcome==='uncertain'&&<p>Provider outcome uncertain. The worker paused further calls for this run.</p>}
 {(run.job.error||run.error)&&<p className="error">{run.job.error||run.error}</p>}
 <button className="secondary" disabled={busy} onClick={()=>void action(async()=>setRun(await api(supervisor+'/'+run.id)))}>Refresh status</button>
 {run.job.status==='queued'&&runs.find(item=>item.id===run.id)?.can_cancel&&<button disabled={busy} onClick={()=>void action(async()=>setRun(await api(supervisor+'/'+run.id+'/cancel','POST',{})))}>Cancel queued task</button>}
 <ol>{run.steps.map(step=><li key={step.position}><details><summary>{step.agent} · {step.status}</summary><p>{step.task}</p>
 {step.dependencies.length>0&&<p>Depends on steps {step.dependencies.map(i=>i+1).join(', ')}</p>}
 {step.output&&<p className="agent-output">{step.output}</p>}{step.error&&<p className="error">{step.error}</p>}</details></li>)}</ol>
 {run.operations.length>0&&<details><summary>Provider operation history</summary>
 {run.operations.map(operation=><p key={operation.operation_key}>{operation.stage}{operation.step===null?'':' · Step '+(operation.step+1)} · {operation.status}{operation.error?' · '+operation.error:''}</p>)}</details>}
 {run.output&&<p className="agent-output">{run.output}</p>}</div>}
 </>}
 {section==='knowledge'&&<>
 <h3>Company knowledge</h3><p>{embeddingsAvailable?'Embedding service configured. Sources are sent to OpenAI for indexing.':'Set OPENAI_API_KEY on the server to index company knowledge.'}</p>
 <form onSubmit={event=>{
  event.preventDefault();const form=event.currentTarget;const fields=new FormData(form);
  void action(async()=>{
   if(document) {
    const reply=await fetch('/api'+scope+'/knowledge/document',{method:'POST',headers:{
     'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(document.name),
    },body:document});
    if(!reply.ok) throw new Error((await reply.json()).error);
   } else await api(scope+'/knowledge','POST',{title:fields.get('title'),text:sourceText});
   setDocument(undefined);setSourceText('');form.reset();
  });
 }}>
 <label>Source title<input name="title" maxLength={150} required={!document} disabled={Boolean(document)}/></label>
 <label>Knowledge file<input type="file" accept=".txt,.md,.csv,.pdf,.docx" onChange={async event=>{
  const file=event.currentTarget.files?.[0];setDocument(undefined);if(!file)return;
  if(/\.(pdf|docx)$/i.test(file.name)) {
   if(file.size>2*1024*1024){setError('Choose a PDF or DOCX file under 2 MiB.');return;}
   setError('');setDocument(file);return;
  }
  if(file.size>20000){setError('Choose a text file under 20 KB.');return;}
  try {setError('');setSourceText(await file.text());}catch {setError('Could not read the text file.');}
 }}/></label>
 <label>Source text<textarea required={!document} disabled={Boolean(document)} value={sourceText} onChange={event=>setSourceText(event.target.value)} maxLength={20000}/></label>
 <button disabled={busy||!embeddingsAvailable}>Index source</button></form>
 {sources.length?sources.map(item=><p key={item.id}>{item.title}{item.file_type?' · '+item.file_type.toUpperCase()+' · '+item.file_bytes+' bytes':''}</p>):<p>No indexed sources yet.</p>}
 </>}
 {section==='approvals'&&<>
 <h3>Approval inbox</h3><p>Decisions are recorded for review. Provider execution is unavailable.</p>
 {approvals?.requests.length===0&&<p>No approval requests yet.</p>}
 {approvals?.requests.map(item=><details key={item.run_id}><summary>{actions.find(([key])=>key===item.action)?.[1]} · {item.status.replaceAll('_',' ')}</summary>
 <p className="agent-output">{item.proposal}</p>
 {item.decided_at&&<p>{new Date(item.decided_at).toLocaleString()} · {item.decided_by} {item.reason}</p>}
 {item.status==='pending'&&approvals.canDecide&&<form onSubmit={event=>{
  event.preventDefault();const fields=new FormData(event.currentTarget);
  void action(async()=>{await api(scope+'/approvals/'+item.run_id,'PUT',Object.fromEntries(fields));});
 }}><label>Decision<select name="status"><option value="approved">Approve</option><option value="rejected">Reject</option><option value="changes_requested">Request changes</option></select></label>
 <label>Reason (required for rejection or changes)<input name="reason" maxLength={1000}/></label><button disabled={busy}>Record decision</button></form>}
 </details>)}</>}
 </section>;
}
