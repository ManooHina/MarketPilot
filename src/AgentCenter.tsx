import { useEffect, useState } from 'react';
import { EngineWorkspace } from './EngineWorkspace.tsx';

type Agent = {id:string;name:string;description:string;enabled:boolean;instructions:string;catalog_access:boolean;knowledge_access:boolean;crm_access:boolean;finance_access:boolean;tools:string[]};
type Run = {id:string;agent:string;prompt:string;provider:string;status:string;output:string|null};
type Center = {agents:Agent[];history:Run[];modelAvailable:boolean;embeddingsAvailable:boolean;metrics:{completed:number;failed:number;tokens:string;average_ms:number|null}};
type Request = <T>(path:string,method?:string,body?:object)=>Promise<T>;

export function AgentCenter({scope,api}:{scope:string;api:Request}) {
 const [center,setCenter]=useState<Center>();
 const [selection,setSelection]=useState('inventory');
 const [version,refresh]=useState(0);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [result,setResult]=useState<Run>();
 const [filter,setFilter]=useState('all');
 const path=scope+'/agents';
 useEffect(()=>{
  let current=true;
  api<Center>(path).then(data=>{if(current)setCenter(data);}).catch(error=>{if(current)setError(error.message);});
  return()=>{current=false;};
 },[api,path,version]);
 const agent=center?.agents.find(item=>item.id===selection);
 async function submit(task:()=>Promise<void>) {
  setError('');setBusy(true);
  try {await task();refresh(v=>v+1);} catch(error) {setError((error as Error).message);} finally {setBusy(false);}
 }
 return <>
 {error&&<p className="error" role="alert">{error}</p>}
 {!center&&!error&&<p>Loading agents…</p>}
 {center&&<>
 <div className="cards">
 {[
  ['Total agents',center.agents.length],['Active agents',center.agents.filter(a=>a.enabled).length],
  ['Completed runs',center.metrics.completed],['Failed runs',center.metrics.failed],['Model tokens',center.metrics.tokens],
  ['Average run time',center.metrics.average_ms===null?'—':center.metrics.average_ms+' ms'],
 ].map(([label,value])=><section className="panel" key={label}><p className="muted">{label}</p><strong>{value}</strong></section>)}
 </div>
 <section className="panel"><h2>Configuration and permissions</h2>
 <label>Agent<select value={selection} disabled={busy} onChange={event=>{setSelection(event.target.value);setResult(undefined);}}>
 {center.agents.map(a=><option key={a.id} value={a.id}>{a.name}{a.enabled?' · Active':''}</option>)}
 </select></label>
 {agent&&<><p>{agent.description}</p><p className="muted">Tools: {(agent.tools??[]).join(', ')||'none'}</p><form key={agent.id} onSubmit={event=>{
  event.preventDefault();
  const data=new FormData(event.currentTarget);
  void submit(async()=>{await api(path+'/'+agent.id,'PUT',{enabled:data.has('enabled'),catalog_access:data.has('catalog'),knowledge_access:data.has('knowledge'),crm_access:data.has('crm'),finance_access:data.has('finance'),instructions:data.get('instructions')});});
 }}>
 <label><span><input type="checkbox" name="enabled" defaultChecked={agent.enabled}/> Enabled</span></label>
 <label><span><input type="checkbox" name="catalog" defaultChecked={agent.catalog_access}/> Read company catalog</span></label>
 <label><span><input type="checkbox" name="knowledge" defaultChecked={agent.knowledge_access}/> Retrieve company knowledge</span></label>
 <label><span><input type="checkbox" name="crm" defaultChecked={agent.crm_access}/> Read CRM records</span></label>
 <label><span><input type="checkbox" name="finance" defaultChecked={agent.finance_access}/> Read finance observations</span></label>
 <label>Company instructions<textarea name="instructions" defaultValue={agent.instructions} maxLength={2000}/></label>
 <button disabled={busy}>Save configuration</button></form></>}
 </section>
 <section className="panel"><h2>Agent playground</h2>
 {agent?.enabled?<form key={agent.id} onSubmit={event=>{
  event.preventDefault();
  const data=new FormData(event.currentTarget);
  setResult(undefined);
  void submit(async()=>{setResult(await api<Run>(path+'/'+agent.id+'/runs','POST',{id:crypto.randomUUID(),prompt:data.get('prompt'),provider:data.get('provider')}));});
 }}>
 <label>Task<textarea name="prompt" maxLength={2000} required/></label>
 <label>Execution mode<select name="provider"><option value="local">Local catalog check</option>{center.modelAvailable&&agent.id!=='supervisor'&&<option value="openai">OpenAI draft</option>}</select></label>
 <button disabled={busy}>Run agent</button></form>:<p>Enable the selected agent to run a test.</p>}
 {result&&<><h3>{result.status==='completed'?'Run result':'Run failed'}</h3><p className="agent-output">{result.output}</p></>}
 </section>
 <section className="panel"><h2>Execution history</h2>
 <label>Run status<select value={filter} onChange={event=>setFilter(event.target.value)}><option value="all">All runs</option><option value="failed">Failed runs</option><option value="completed">Completed runs</option></select></label>
 {center.history.filter(run=>filter==='all'||run.status===filter).map(run=><details key={run.id}>
 <summary>{center.agents.find(agent=>agent.id===run.agent)?.name} · {run.status} · {run.provider}</summary>
 <p>{run.prompt}</p><p className="agent-output">{run.output}</p></details>)}
 {!center.history.some(run=>filter==='all'||run.status===filter)&&<p>No matching runs.</p>}
 </section><EngineWorkspace scope={scope} api={api} modelAvailable={center.modelAvailable} embeddingsAvailable={center.embeddingsAvailable}/></>}
 </>;
}
