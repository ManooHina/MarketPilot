export type ActivityState={
 events:{id:string;kind:string;created_at:string;status:string;finished_at?:string|null;result?:Record<string,unknown>|null}[];
 cycles:{id:string;event_id:string;stage:string;status:string;created_at:string;finished_at?:string|null}[];
 tasks:{id:string;event_id:string|null;agent:string;title:string;status:string;created_at:string;started_at?:string|null;finished_at?:string|null;error?:string|null}[];
 policyEvaluations:{id:string;event_id:string|null;proposed_action:string;verdict:string;reason:string;created_at:string}[];
 workflowExecutions:{id:string;event_id:string|null;action_key:string|null;status:string;updated_at:string;callback_at?:string|null;
  external_ref?:string|null;attempt?:number;awaiting_approval?:boolean;error?:string|null}[];
};
type TimelineRow={id:string;label:string;status:string;time:string;detail?:string|null;order:number};
const stages:Record<string,string>={observe:'Supervisor received event',analyze:'Supervisor analysis',plan:'Supervisor delegation',
 authorize:'Authorization stage',execute:'Business execution stage',verify:'Verification stage',learn:'Learning stage'};
export const human=(text:string)=>text.replaceAll('_',' ');
export function ActivityBadge({status}:{status:string}){
 const tone=['completed','approved','verified','enabled','idle'].includes(status)?'good':
  ['failed','dead_letter','forbidden','rejected','blocked'].includes(status)?'danger':
  ['pending','pending approval','queued','paused','uncertain','limited','not configured'].includes(status)?'warn':'info';
 return <span className={'badge '+tone}>{human(status)}</span>;
}
export function OperationsActivity({event,data}:{event:ActivityState['events'][number];data:ActivityState}) {
 const rows:TimelineRow[]=[{id:'event',label:'Business event detected',status:'recorded',time:event.created_at,detail:human(event.kind),order:0}];
 for(const cycle of data.cycles.filter(row=>row.event_id===event.id)){
  rows.push({id:cycle.id,label:stages[cycle.stage]??human(cycle.stage),status:cycle.status,
   time:cycle.finished_at??cycle.created_at,order:1+Object.keys(stages).indexOf(cycle.stage)});
 }
 for(const evaluation of data.policyEvaluations.filter(row=>row.event_id===event.id)){
  rows.push({id:evaluation.id,label:'Policy Engine · '+human(evaluation.proposed_action),status:evaluation.verdict,time:evaluation.created_at,detail:evaluation.reason,order:5});
 }
 for(const task of data.tasks.filter(row=>row.event_id===event.id)){
  rows.push({id:task.id,label:(task.agent==='inventory'?'Inventory Agent':human(task.agent)+' agent')+' task',status:task.status,
   time:task.finished_at??task.started_at??task.created_at,detail:task.error??task.title,order:8});
 }
 for(const workflow of data.workflowExecutions.filter(row=>row.event_id===event.id)){
  if(workflow.callback_at)rows.push({id:workflow.id+'-callback',label:'Signed n8n callback verified',status:'verified',
   time:workflow.callback_at,detail:workflow.external_ref?'Provider execution '+workflow.external_ref:null,order:9});
  rows.push({id:workflow.id,label:'Workflow execution recorded',status:workflow.awaiting_approval?'pending approval':workflow.status,
   time:workflow.updated_at,detail:workflow.error??human(workflow.action_key??'workflow')+(workflow.attempt?' · '+workflow.attempt+' dispatch attempt(s)':''),order:10});
 }
 if(event.finished_at)rows.push({id:'event-final',label:'Business event result saved',status:event.status,time:event.finished_at,order:7});
 rows.sort((left,right)=>Date.parse(left.time)-Date.parse(right.time)||left.order-right.order);
 return <ol className="operations-timeline">{rows.map(row=><li key={row.id}>
 <div><strong>{row.label}</strong>{row.detail&&<p>{row.detail}</p>}</div><div><ActivityBadge status={row.status}/>
 <time dateTime={row.time}>{new Date(row.time).toLocaleString()}</time></div></li>)}</ol>;
}
