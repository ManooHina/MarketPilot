import {useEffect,useState} from 'react';
import {BusinessAssistant} from './BusinessAssistant.tsx';
import {ActivityBadge, OperationsActivity, human, type ActivityState} from './OperationsActivity.tsx';

type Settings={enabled:boolean;objective:string;daily_limit:number;stock_target:number;model_reviews:boolean;auto_followups:boolean;
 inactive_lead_days:number;max_open_tasks:number;cycle_token_budget:number;pause_reason:string|null};
type Event={id:string;kind:string;status:string;priority:number;created_at:string;attempts:number;error:string|null;next_attempt:string;action:string|null;reason:string|null;
 policy:string|null;result:Record<string,unknown>|null;supervisor_status:string|null};
type Objective={id:string;title:string;metric_key:string;target_value:number;current_value:number;status:string;priority:number;notes:string};
type Task={id:string;event_id:string|null;agent:string;title:string;status:string;priority:number;created_at:string;finished_at:string|null;error:string|null;result:Record<string,unknown>|null};
type Cycle={id:string;event_id:string;stage:string;status:string;created_at:string;detail:Record<string,unknown>};
type Learning={id:string;adjustment:string;effective:boolean|null;before_metrics:Record<string,unknown>;after_metrics:Record<string,unknown>;created_at:string};
type PolicyEvaluation={id:string;event_id:string|null;agent:string|null;action_class:string;proposed_action:string;verdict:string;reason:string;created_at:string};
interface State extends ActivityState {settings:Settings|null;metrics:{inventory_alerts:number;queued:number;used_today:number;pending_approvals:number;queued_tasks:number;open_tasks:number;
 failed_tasks:number;completed_tasks:number;cycles:number;workflow_queue:number};
 events:Event[];reviews:{result:Record<string,number>;created_at:string}[];objectives:Objective[];tasks:Task[];cycles:Cycle[];learning:Learning[];
 policyEvaluations:PolicyEvaluation[];workflowExecutions:{id:string;event_id:string|null;action_key:string|null;status:string;error:string|null;authorization_verdict:string|null;updated_at:string}[];
 recentApprovals:{run_id:string;action:string;status:string;reason:string|null;created_at:string;decided_at:string|null}[];canConfigure:boolean;modelEnabled:boolean};
type Api=<T>(path:string,method?:string,body?:object)=>Promise<T>;
type Specialist={id:string;name:string;description:string;enabled:boolean};
const defaults:Settings={enabled:false,objective:'',daily_limit:5,stock_target:10,model_reviews:false,auto_followups:false,
 inactive_lead_days:7,max_open_tasks:20,cycle_token_budget:0,pause_reason:null};
export function CommandCenter({api,scope,companyName}:{api:Api;scope:string;companyName:string}){
 const [data,setData]=useState<State>();
 const [settings,setSettings]=useState<Settings>();
 const [objective,setObjective]=useState({title:'',metric_key:'open_leads',target_value:10,priority:3,notes:''});
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const [selectedEvent,setSelectedEvent]=useState('');
 const [synced,setSynced]=useState<number>();
 const [pollError,setPollError]=useState('');
 const path=scope+'/autonomy';
 const [agents,setAgents]=useState<Specialist[]>();
 const [agentsError,setAgentsError]=useState('');
 useEffect(()=>{
  let current=true;
  api<{agents:Specialist[]}>(scope+'/agents').then(result=>{if(current)setAgents(result.agents);})
   .catch(error=>{if(current)setAgentsError((error as Error).message);});
  return()=>{current=false;};
 },[api,scope]);
 useEffect(()=>{
  let current=true;
  let timer:ReturnType<typeof setTimeout>;
  async function load(){
   try {
    const result=await api<State>(path);
    if(current){setData(result);setSettings(previous=>previous??{...defaults,...result.settings});setSynced(Date.now());setPollError('');}
   } catch(e){if(current)setPollError((e as Error).message);}
   finally {if(current)timer=setTimeout(()=>void load(),5000);}
  }
  void load();return()=>{current=false;clearTimeout(timer);};
 },[api,path]);
 async function change(task:()=>Promise<void>){
  setBusy(true);setError('');
  try {await task();setData(await api(path));}
  catch(e){setError((e as Error).message);}
  finally {setBusy(false);}
 }
 const selected=data?.events.find(event=>event.id===selectedEvent)??data?.events[0];
 const agentsActive=agents?.filter(agent=>agent.enabled).length;
 return <>
 <BusinessAssistant key={scope} api={api} scope={scope} companyName={companyName}/>
 {pollError&&<p className="notice" role="alert">{data?'Activity may be stale. '+pollError:pollError}</p>}
 {error&&<p className="error" role="alert">{error}</p>}
 {!data&&!error&&!pollError&&<p role="status">Loading Command Center…</p>}
 {data&&settings&&<>
 <div className="metric-strip command-metrics">{[['Open tasks',data.metrics.open_tasks,data.metrics.queued_tasks+' queued'],
 ['Completed tasks',data.metrics.completed_tasks,'Recorded specialist results'],['Failed tasks',data.metrics.failed_tasks,'Recorded failures'],
 ['Pending approvals',data.metrics.pending_approvals,'Awaiting human review'],['Inventory alerts',data.metrics.inventory_alerts,'At or below reorder threshold'],['Enabled agents',agentsActive??'—','Configured for this company']].map(([label,value,note])=><section key={label}>
 <span>{label}</span><strong>{value}</strong><small>{note}</small></section>)}</div>
 <section className="panel orchestration-panel"><div className="section-heading"><div><h2>Agent orchestration</h2><p>Company Supervisor and enabled specialists</p></div>
 <a className="button-link secondary" href="/agents">Manage AI agents</a></div>
 <div className="orchestration-map">
  <div className="supervisor-node"><span className="product-mark" aria-hidden="true">◇</span><div><strong>Workflow Supervisor</strong><small>{data.metrics.queued} queued events · {data.metrics.workflow_queue??0} queued workflows</small></div>
  <span className={'badge '+(data.settings?.enabled?'good':'neutral')}>{data.settings?.enabled?'Operations active':data.settings?'Paused':'Not configured'}</span></div>
  <div className="orchestration-connector" aria-hidden="true"/>
  <div className="specialist-grid">
   {agents?.filter(agent=>agent.id!=='supervisor'&&(agent.enabled||['inventory','sales','marketing','support','finance','analytics'].includes(agent.id))).map(agent=>{
    const inProgress=data.tasks.some(task=>task.agent===agent.id&&task.status==='running');
    return <article key={agent.id}><ActivityBadge status={inProgress?'processing':agent.enabled?'enabled':'not configured'}/>
    <h3>{agent.name}</h3><p>{agent.description}</p></article>;
   })}
   {agentsError?<p role="alert">{agentsError}</p>:!agents?<p>Loading specialists…</p>:!agents.some(agent=>agent.enabled&&agent.id!=='supervisor')&&<p className="empty-state">No specialist agents enabled for this company.</p>}
  </div>
 </div></section>
 <section className="panel"><div className="section-heading"><div><h2>Live business activity</h2><p>{synced?'Last updated '+new Date(synced).toLocaleTimeString():'Waiting for activity'}</p></div>
 {selected&&<label>Business event<select aria-label="Business event" value={selected.id} onChange={event=>setSelectedEvent(event.target.value)}>
 {data.events.map(event=><option key={event.id} value={event.id}>{human(event.kind)} · {String(event.result?.sku??new Date(event.created_at).toLocaleString())}</option>)}</select></label>}</div>
 {selected?<OperationsActivity event={selected} data={data}/>:<p className="empty-state">No recorded business events for this company.</p>}</section>
 <section className="panel"><div className="section-heading"><div><h2>Approvals and alerts</h2><p>{data.metrics.pending_approvals} pending approvals · {data.metrics.inventory_alerts} inventory alerts</p></div>
 <a className="button-link secondary" href="/agents">Open approval inbox</a></div>
 {data.recentApprovals.length===0&&<p>No recorded approval decisions or requests.</p>}
 {data.recentApprovals.map(item=><p key={item.run_id}><ActivityBadge status={item.status}/> {human(item.action)} · {new Date(item.decided_at??item.created_at).toLocaleString()} {item.reason??''}</p>)}
 {data.policyEvaluations.filter(item=>item.verdict==='forbidden').slice(0,5).map(item=><p key={item.id}><ActivityBadge status="forbidden"/> {human(item.proposed_action)} · {item.reason}</p>)}
 {data.workflowExecutions.filter(item=>['failed','uncertain','dead_letter'].includes(item.status)).slice(0,5).map(item=><p key={item.id}><ActivityBadge status={item.status}/> {human(item.action_key??'Workflow')} · {item.error??'No error details recorded'}</p>)}
 </section>
 <details className="panel settings-panel" open={!data.settings}><summary>Company objective and limits</summary>
 {data.canConfigure?<form onSubmit={event=>{
  event.preventDefault();void change(async()=>setSettings(await api<Settings>(path,'PUT',settings)));
 }}>
 <label>Business objective<textarea required maxLength={1000} value={settings.objective} onChange={event=>setSettings({...settings,objective:event.target.value})}/></label>
 <label>Daily decisions (UTC)<input type="number" min={1} max={25} required value={settings.daily_limit} onChange={event=>setSettings({...settings,daily_limit:Number(event.target.value)})}/></label>
 <label>Inventory target<input type="number" min={0} max={10000} required value={settings.stock_target} onChange={event=>setSettings({...settings,stock_target:Number(event.target.value)})}/></label>
 <label>Inactive lead days<input type="number" min={1} max={90} required value={settings.inactive_lead_days} onChange={event=>setSettings({...settings,inactive_lead_days:Number(event.target.value)})}/></label>
 <label>Max open tasks<input type="number" min={1} max={100} required value={settings.max_open_tasks} onChange={event=>setSettings({...settings,max_open_tasks:Number(event.target.value)})}/></label>
 <label>Cycle token budget<input type="number" min={0} max={100000} required value={settings.cycle_token_budget} onChange={event=>setSettings({...settings,cycle_token_budget:Number(event.target.value)})}/></label>
 {!settings.enabled&&<label>Pause reason<input maxLength={500} value={settings.pause_reason??''} onChange={event=>setSettings({...settings,pause_reason:event.target.value||null})}/></label>}
 <label><span><input type="checkbox" checked={settings.enabled} onChange={event=>setSettings({...settings,enabled:event.target.checked,
  pause_reason:event.target.checked?null:settings.pause_reason})}/> Run background operations</span></label>
 <label><span><input type="checkbox" checked={settings.auto_followups} onChange={event=>setSettings({...settings,auto_followups:event.target.checked})}/> Create internal follow-up tasks for assigned new leads</span></label>
 <label><span><input type="checkbox" checked={settings.model_reviews} onChange={event=>setSettings({...settings,model_reviews:event.target.checked})}/> Authorize model-assisted daily reviews</span></label>
 <button disabled={busy}>Save autonomy settings</button></form>:<p>{data.settings?.objective??'An administrator has not configured an objective.'}</p>}
 {data.settings?.pause_reason&&!data.settings.enabled&&<p className="muted">Paused: {data.settings.pause_reason}</p>}
 <p>{data.modelEnabled?'Server allows model-assisted reviews when enabled for this company.':'Local event processing is available. Model-assisted reviews are disabled at the server.'}</p>
 </details>
 {data.canConfigure&&<section className="panel"><h2>Persistent business objectives</h2>
 <form onSubmit={event=>{event.preventDefault();void change(async()=>{
  await api(scope+'/objectives','POST',objective);setObjective({title:'',metric_key:'open_leads',target_value:10,priority:3,notes:''});
 });}}>
 <label>Title<input required maxLength={200} value={objective.title} onChange={e=>setObjective({...objective,title:e.target.value})}/></label>
 <label>Metric<select value={objective.metric_key} onChange={e=>setObjective({...objective,metric_key:e.target.value})}>
  {['open_leads','won_leads','inventory_alerts','open_conversations','pending_approvals','customers','custom'].map(key=><option key={key} value={key}>{key.replaceAll('_',' ')}</option>)}
 </select></label>
 <label>Target<input type="number" min={0} required value={objective.target_value} onChange={e=>setObjective({...objective,target_value:Number(e.target.value)})}/></label>
 <label>Priority<input type="number" min={1} max={5} required value={objective.priority} onChange={e=>setObjective({...objective,priority:Number(e.target.value)})}/></label>
 <label>Notes<input maxLength={1000} value={objective.notes} onChange={e=>setObjective({...objective,notes:e.target.value})}/></label>
 <button disabled={busy}>Add objective</button></form>
 {data.objectives.map(item=><details key={item.id}><summary>{item.title} · {item.status} · {item.current_value}/{item.target_value} {item.metric_key.replaceAll('_',' ')}</summary>
 <p>Priority {item.priority}{item.notes?' · '+item.notes:''}</p>
 {data.canConfigure&&item.status==='active'&&<button disabled={busy} onClick={()=>void change(async()=>{await api(scope+'/objectives/'+item.id,'PATCH',{status:'paused'});})}>Pause objective</button>}
 {data.canConfigure&&<button disabled={busy} onClick={()=>void change(async()=>{await api(scope+'/objectives/'+item.id,'DELETE');})}>Delete objective</button>}
 </details>)}
 {!data.objectives.length&&<p>No persistent objectives yet.</p>}
 </section>}
 {data.reviews[0]&&<section className="panel"><h2>Latest verified business review</h2>
 <p>{new Date(data.reviews[0].created_at).toLocaleString()}{data.reviews[1]?' compared with '+new Date(data.reviews[1].created_at).toLocaleString():''}</p>
 <dl>{Object.entries(data.reviews[0].result).map(([key,value])=>{
  const previous=data.reviews[1]?.result[key];
  const delta=typeof previous==='number'?value-previous:null;
  return <div key={key}><dt>{key.replaceAll('_',' ')}</dt><dd>{value}{delta!==null?' ('+(delta>0?'+':'')+delta+')':''}</dd></div>;
 })}</dl></section>}
 <section className="panel"><h2>Orchestration tasks</h2>
 {!data.tasks.length&&<p>No specialist tasks recorded yet.</p>}
 {data.tasks.map(task=><details key={task.id}><summary>{agents?.find(agent=>agent.id===task.agent)?.name??task.agent} <span className={'badge '+(task.status==='completed'?'good':task.status==='failed'?'danger':'info')}>{task.status}</span> <small>Priority {task.priority}</small></summary>
 <p>{task.title}</p>
 <p>{new Date(task.created_at).toLocaleString()}{task.finished_at?' · finished '+new Date(task.finished_at).toLocaleString():''}</p>
 {task.error&&<p className="error">{task.error}</p>}
 {task.result&&<dl>{Object.entries(task.result).map(([key,value])=><div key={key}><dt>{key.replaceAll('_',' ')}</dt><dd>{typeof value==='object'?JSON.stringify(value):String(value)}</dd></div>)}</dl>}
 {['pending','ready','paused'].includes(task.status)&&data.canConfigure&&<button disabled={busy} onClick={()=>void change(async()=>{await api(path+'/tasks/'+task.id+'/cancel','POST',{});})}>Cancel task</button>}
 </details>)}</section>
 <section className="panel"><h2>Lifecycle stages</h2>
 {!data.cycles.length&&<p>No orchestration cycles yet.</p>}
 {data.cycles.slice(0,20).map(cycle=><p key={cycle.id}>{cycle.stage} · {cycle.status} · {new Date(cycle.created_at).toLocaleString()}</p>)}
 </section>
 <section className="panel"><h2>Policy evaluation history</h2>
 {!data.policyEvaluations?.length&&<p>No policy evaluations yet.</p>}
 {data.policyEvaluations?.slice(0,20).map(item=><details key={item.id}><summary>{item.proposed_action} · {item.verdict.replaceAll('_',' ')}</summary>
 <p>{new Date(item.created_at).toLocaleString()}{item.agent?' · '+item.agent:''}</p><p>{item.reason}</p>
 </details>)}
 </section>
 <section className="panel"><h2>Workflow executions</h2>
 {!data.workflowExecutions?.length&&<p>No workflow executions recorded.</p>}
 {data.workflowExecutions?.map(item=><p key={item.id}>{item.action_key??'workflow'} · {item.status}{item.authorization_verdict?' · '+item.authorization_verdict.replaceAll('_',' '):''}{item.error?' · '+item.error:''}</p>)}
 </section>
 {!!data.learning.length&&<section className="panel"><h2>Learning records</h2>
 {data.learning.map(item=><details key={item.id}><summary>{item.adjustment.slice(0,80)} · {item.effective===null?'unevaluated':item.effective?'improved or stable':'regressed'}</summary>
 <p>{new Date(item.created_at).toLocaleString()}</p>
 <pre>{JSON.stringify({before:item.before_metrics,after:item.after_metrics},null,2)}</pre>
 </details>)}</section>}
 <section className="panel"><h2>Events and decisions</h2>{!data.events.length&&<p>No company events recorded yet.</p>}
 {data.events.map(event=><details key={event.id}><summary>{event.kind.replaceAll('_',' ')} · {event.status} · Priority {event.priority}</summary>
 <p>{new Date(event.created_at).toLocaleString()} {event.policy?' · '+event.policy.replaceAll('_',' '):''}</p>
 {event.reason&&<p>{event.reason}</p>}
 {event.error&&<p className="error">{event.error} · {event.attempts} attempts{event.status==='queued'?' · retry after '+new Date(event.next_attempt).toLocaleString():''}</p>}
 {event.result&&<dl>{Object.entries(event.result).map(([key,value])=><div key={key}><dt>{key.replaceAll('_',' ')}</dt><dd>{typeof value==='boolean'?(value?'Yes':'No'):String(value)}</dd></div>)}</dl>}
 {event.supervisor_status&&<p>Supervisor job · {event.supervisor_status.replaceAll('_',' ')}</p>}
 {event.status==='queued'&&data.canConfigure&&<button disabled={busy} onClick={()=>void change(async()=>{await api(path+'/events/'+event.id+'/cancel','POST',{});})}>Cancel queued event</button>}
 </details>)}</section>
 </>}
 </>;
}
