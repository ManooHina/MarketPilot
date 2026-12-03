import {useEffect,useState} from 'react';

type Command={
 autonomy:{enabled:boolean;objective:string;daily_limit:number;pause_reason:string|null;updated_at:string}|null;
 metrics:Record<string,number>;
 objectives:{title:string;metric_key:string;target_value:number;current_value:number;status:string}[];
 decisions:{action:string;policy:string;reason:string;created_at:string}[];
 nextEvents:{kind:string;priority:number;created_at:string;status:string}[];
 workflowExecutions:{id:string;action_key:string|null;status:string;error:string|null;updated_at:string}[];
 subscription:{plan:string;status:string}|null;
 canConfigure:boolean;
};
type Api=<T>(path:string,method?:string,body?:object)=>Promise<T>;

export function BusinessOverview({api,scope,onOpenCommand}:{api:Api;scope:string;onOpenCommand:()=>void}){
 const [data,setData]=useState<Command>();
 const [error,setError]=useState('');
 useEffect(()=>{
  let current=true;
  let timer:ReturnType<typeof setTimeout>;
  async function load(){
   try{
    const result=await api<Command>(scope+'/command');
    if(current){setData(result);setError('');}
   }catch(e){if(current)setError((e as Error).message);}
   finally{if(current)timer=setTimeout(()=>void load(),8000);}
  }
  void load();return()=>{current=false;clearTimeout(timer);};
 },[api,scope]);
 if(error)return <p className="error" role="alert">{error}</p>;
 if(!data)return <p>Loading business command center…</p>;
 const cards:[string,string|number][]=[
  ['Autonomy',data.autonomy?.enabled?'Running':(data.autonomy?'Paused':'Not configured')],
  ['Open leads',data.metrics.open_leads],
  ['Won leads',data.metrics.won_leads],
  ['Customers',data.metrics.customers],
  ['Inventory alerts',data.metrics.inventory_alerts],
  ['Support open',data.metrics.open_conversations],
  ['Pending approvals',data.metrics.pending_approvals],
  ['Active tasks',data.metrics.active_tasks],
  ['Failed tasks',data.metrics.failed_tasks],
  ['Queued events',data.metrics.queued_events],
  ['Workflow queue',data.metrics.workflow_queue??0],
  ['Agent runs (24h)',data.metrics.agent_runs_24h],
  ['Plan',data.subscription?`${data.subscription.plan} · ${data.subscription.status}`:'—'],
 ];
 return <>
 <div className="cards">{cards.map(([label,value])=><section className="panel" key={label}><p className="muted">{label}</p><strong>{value}</strong></section>)}</div>
 <section className="panel">
  <h2>Business status</h2>
  {data.autonomy?<p><b>{data.autonomy.enabled?'Autonomous operations are active.':'Autonomous operations are paused.'}</b> {data.autonomy.objective}</p>
   :<p>Configure autonomy in Command Center to activate background operations.</p>}
  {data.autonomy?.pause_reason&&!data.autonomy.enabled&&<p className="muted">Pause reason: {data.autonomy.pause_reason}</p>}
  <button className="secondary" onClick={onOpenCommand}>Open Command Center</button>
 </section>
 <section className="panel"><h2>Goals and progress</h2>
 {!data.objectives.length&&<p>No active objectives recorded.</p>}
 {data.objectives.map(item=><p key={item.title}><b>{item.title}</b> · {item.current_value}/{item.target_value} {item.metric_key.replaceAll('_',' ')}</p>)}
 </section>
 <section className="panel"><h2>Supervisor decisions</h2>
 {!data.decisions.length&&<p>No decisions recorded yet.</p>}
 {data.decisions.map((item,index)=><p key={index}>{item.action.replaceAll('_',' ')} · {item.policy.replaceAll('_',' ')} · {new Date(item.created_at).toLocaleString()}<br/><span className="muted">{item.reason}</span></p>)}
 </section>
 <section className="panel"><h2>Next scheduled or queued activities</h2>
 {!data.nextEvents.length&&<p>No queued business events.</p>}
 {data.nextEvents.map((item,index)=><p key={index}>{item.kind.replaceAll('_',' ')} · priority {item.priority} · {new Date(item.created_at).toLocaleString()}</p>)}
 </section>
 <section className="panel"><h2>Workflow executions</h2>
 {!data.workflowExecutions?.length&&<p>No workflow executions recorded.</p>}
 {data.workflowExecutions?.map(item=><p key={item.id}>{item.action_key??'workflow'} · {item.status}{item.error?' · '+item.error:''}</p>)}
 </section>
 <section className="panel"><h2>Problems requiring attention</h2>
 <ul>
  {data.metrics.pending_approvals>0&&<li>{data.metrics.pending_approvals} approval request(s) waiting.</li>}
  {data.metrics.failed_tasks>0&&<li>{data.metrics.failed_tasks} failed orchestration task(s).</li>}
  {(data.metrics.workflow_queue??0)>0&&<li>{data.metrics.workflow_queue} workflow execution(s) still open.</li>}
  {data.metrics.inventory_alerts>0&&<li>{data.metrics.inventory_alerts} inventory alert(s).</li>}
  {data.metrics.open_conversations>0&&<li>{data.metrics.open_conversations} unresolved conversation(s).</li>}
  {!data.metrics.pending_approvals&&!data.metrics.failed_tasks&&!data.metrics.inventory_alerts&&!data.metrics.open_conversations&&<li>No blocking issues in verified company records.</li>}
 </ul>
 </section>
 </>;
}
