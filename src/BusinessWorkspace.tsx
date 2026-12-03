import {useEffect,useState} from 'react';
type Api=<T>(path:string, method?:string,body?:object)=>Promise<T>;
type Row=Record<string,unknown>&{id:string};
type Field=[string,string,string?,string?];
const text=(key:string,label:string,type?:string,fallback?:string):Field=>[key,label,type,fallback];
const ref=(key:string,label:string,table:string,optional=false):Field=>[key,label,(optional?'optional:':'ref:')+table];
const items=(...entries:string[])=>entries.join('|');
const num=(key:string,label:string)=>text(key,label,'number','0');
const money=text('currency','Currency','text','USD');
const media=text('media','Media (JSON array of HTTPS URLs and labels)','json','[]');
const assignee=ref('assignee','Assignee','assignees',true);
const record=(label:string,fields?:Field[],edit?:Field[])=>({label,fields,edit});
const catalogFields=[text('name','Product name'),text('sku','SKU'),ref('category_id','Category','categories',true),ref('supplier_id','Supplier','suppliers',true),text('barcode','Barcode','nullable'),
 text('description','Description','textarea'),num('low_stock','Low-stock threshold'),text('cost_minor','Cost (minor units)','optional-number'),media];
const customerFields=[text('name','Name'),text('email','Email','email'),text('phone','Phone','nullable'),text('segment','Segment','text','General'),
 text('tags','Tags (comma-separated)','tags'),text('notes','Notes','textarea')];
const postFields=[text('caption','Caption','textarea'),media,text('scheduled_at','Scheduled for','date-optional')];
const campaignFields=[text('title','Campaign name'),text('objective','Objective'),text('targeting','Targeting','textarea'),num('budget_minor','Budget (minor units)'),money];
const definitions:Record<string,ReturnType<typeof record>>={
 products:record('Product details',undefined,catalogFields),
 categories:record('Categories',[text('name','Name'),ref('parent_id','Parent category','categories',true)]),
 suppliers:record('Suppliers',[text('name','Name'),text('email','Email','email-required')]),
 variants:record('Variants',[ref('product_id','Product','products'),text('sku','SKU'),text('barcode','Barcode','nullable'),text('attributes','Attributes (JSON object)','json','{}'),num('quantity','Stock')],[num('quantity','Stock')]),
 purchases:record('Purchase records',[ref('supplier_id','Supplier','suppliers'),ref('product_id','Product','products'),num('quantity','Quantity'),num('cost_minor','Unit cost (minor units)')]),
 stock_movements:record('Stock history'),
 customers:record('Customers',customerFields,customerFields),
 pipelines:record('Pipelines',[text('name','Name')]),
 leads:record('Leads',[ref('customer_id','Customer','customers'),ref('pipeline_id','Pipeline','pipelines'),text('title','Lead title'),assignee,num('value_minor','Value (minor units)'),money],
  [text('stage','Stage',items('new','qualified','proposal','won','lost')),assignee]),
 followups:record('Follow-ups',[ref('lead_id','Lead','leads'),text('title','Task'),text('due_at','Due date','date-required')],[text('completed_at','Completed at','date-optional')]),
 interactions:record('Interactions',[ref('customer_id','Customer','customers'),text('body','Interaction notes','textarea')]),
 conversations:record('Conversations',[ref('customer_id','Customer','customers'),text('subject','Subject'),assignee,text('priority','Priority',items('normal','low','high','urgent'))],
  [text('status','Status',items('open','pending','resolved')),text('priority','Priority',items('normal','low','high','urgent')),assignee]),
 messages:record('Conversation messages',[ref('conversation_id','Conversation','conversations'),text('kind','Type',items('incoming','internal','draft')),text('body','Message','textarea')]),
 channel_accounts:record('Account records',[text('kind','Purpose',items('social','advertising')),text('platform','Platform',items('facebook','instagram','linkedin','tiktok','google')),text('label','Label'),text('external_id','Provider account ID')]),
 social_posts:record('Content calendar',[ref('account_id','Social account','channel_accounts'),...postFields],postFields),
 ad_campaigns:record('Campaign drafts',[ref('account_id','Advertising account','channel_accounts'),...campaignFields],campaignFields),
 ad_metrics:record('Recorded performance',[ref('campaign_id','Campaign','ad_campaigns'),text('observed_on','Observed on','day'),num('impressions','Impressions'),num('clicks','Clicks'),num('spend_minor','Spend (minor units)'),num('conversions','Conversions'),text('source','Data source')]),
};
const groups:Record<string,string[]>={
 '/catalog':['products','categories','variants','suppliers','purchases','stock_movements'],
 '/crm':['customers','pipelines','leads','followups','interactions'],
 '/inbox':['conversations','messages'],
 '/social':['channel_accounts','social_posts'],
 '/advertising':['ad_campaigns','channel_accounts','ad_metrics'],
};
const describe=(row:Row)=>String(row.name??row.title??row.subject??row.label??row.sku??row.body??row.caption??row.id);
const roles=[['member','Member'],['manager','Manager'],['company_admin','Administrator']];
function fieldsToObject(form:FormData,fields:Field[]) {
 return Object.fromEntries(fields.map(([key,,type])=>{
  const value=String(form.get(key)??'');
  return [key,type==='number'?Number(value):type==='optional-number'?value?Number(value):null:
   type==='json'?JSON.parse(value):type==='tags'?value.split(',').map(v=>v.trim()).filter(Boolean):
   type?.startsWith('date-')?value?new Date(value).toISOString():null:
   type==='nullable'||type==='email'||type?.startsWith('optional:')?value||null:value];
 }));
}
function FormFields({fields,row,options}:{fields:Field[];row?:Row;options:Record<string,Row[]>}) {
 return fields.map(([key,label,type='text',fallback=''])=>{
  const stored=row?.[key];
  const value=stored==null?fallback:type==='json'?JSON.stringify(stored):type==='tags'&&Array.isArray(stored)?stored.join(', '):
   type.startsWith('date-')?String(stored).slice(0,16):String(stored);
  const kind=type.split(':')[0];
  const source=type.split(':')[1];
  return <label key={key}>{label}{kind==='ref'||kind==='optional'?<select name={key} defaultValue={value} required={kind==='ref'}>
   <option value="">{kind==='ref'?'Select…':'None'}</option>{(options[source]??[]).map(item=><option key={item.id} value={item.id}>{describe(item)}</option>)}</select>
   :type.includes('|')?<select name={key} defaultValue={value||type.split('|')[0]}>{type.split('|').map(item=><option key={item}>{item}</option>)}</select>
   :type==='textarea'||type==='json'||type==='tags'?<textarea name={key} defaultValue={value}/>
   :<input name={key} defaultValue={value} required={['text','number','email-required','date-required','day'].includes(type)}
    type={type.includes('number')?'number':type.startsWith('date-')?'datetime-local':type==='day'?'date':type.startsWith('email')?'email':'text'}/>}</label>;
 });
}

export function Operations({page,scope,api}:{page:string;scope:string;api:Api}) {
 const types=groups[page];
 const [resource,setResource]=useState(types[0]);
 const [rows,setRows]=useState<Row[]>([]);
 const [options,setOptions]=useState<Record<string,Row[]>>({});
 const [selected,setSelected]=useState<Row>();
 const [version,refresh]=useState(0);
 const [offset,setOffset]=useState(0);
 const [next,setNext]=useState<number|null>(null);
 const [query,setQuery]=useState('');
 const [stock,setStock]=useState('');
 const [category,setCategory]=useState('');
 const [parent,setParent]=useState('');
 const [sales,setSales]=useState<{currency:string;leads:number;won:number;won_minor:string}[]>([]);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [analysis,setAnalysis]=useState('');
 const [providerHistory,setProviderHistory]=useState<{id:string;state:string;message:string;checked_at:string}[]>([]);
 const [snapshot,setSnapshot]=useState<{recorded_at:string;data:{campaigns:unknown[];insights:unknown[];truncated:boolean}}>();
 const [busy,setBusy]=useState(false);
 const base=scope+'/operations/';
 const {fields,edit}=definitions[resource];
 const activeFields=selected?edit:fields;
 useEffect(()=>{
  let current=true;
  const params=new URLSearchParams({offset:String(offset),q:query,...(stock?{stock}:{}),...(category?{category}:{}),...(parent?{parent}:{})});
  const references=[...new Set([...(fields??[]),...(edit??[])].map(f=>f[2]?.split(':')[1]).filter(Boolean).concat(resource==='products'?['categories']:[]))] as string[];
  async function load() {
   try {
    const [data,choices,summary]=await Promise.all([api<{rows:Row[];next:number|null}>(base+resource+'?'+params),
     Promise.all(references.map(async key=>{
      if(key==='assignees') {
       const people=await api<{user_id:string;email:string}[]>(base+key);
       return [key,people.map(p=>({id:p.user_id,name:p.email}))] as const;
      }
      const response=await api<{rows:Row[]}>(base+key);
      return [key,response.rows.filter(row=>key!=='channel_accounts'||(resource==='social_posts'?row.kind==='social':row.kind==='advertising'))] as const;
     })), page==='/crm'?api<typeof sales>(base+'sales-summary'):Promise.resolve([])]);
    if(current){setRows(data.rows);setNext(data.next);setOptions(Object.fromEntries(choices));setSales(summary);}
   } catch(e){if(current){setRows([]);setError((e as Error).message);}}
  }
  void load();return()=>{current=false;};
 },[api,base,resource,fields,edit,version,offset,query,stock,category,parent,page]);
 async function run(task:()=>Promise<void>){
  setBusy(true);setError('');setNotice('');
  try {await task();refresh(v=>v+1);} catch(error){setError((error as Error).message);}finally{setBusy(false);}
 }
 return <>
 <section className="panel"><div className="controls">{types.map(type=><button key={type} className="secondary" aria-pressed={resource===type} onClick={()=>{
  setResource(type);setSelected(undefined);setRows([]);setOffset(0);setNext(null);setError('');setNotice('');setAnalysis('');setParent('');setProviderHistory([]);setSnapshot(undefined);
 }}>{definitions[type].label}</button>)}</div>
 {error&&<p role="alert" className="error">{error}</p>}{notice&&<p role="status">{notice}</p>}
 {analysis&&<div><h2>Campaign analysis</h2><p className="agent-output">{analysis}</p></div>}
 {providerHistory.length>0&&<div><h2>Account connection history</h2>{providerHistory.map(check=><p key={check.id}>{check.state} · {check.message} · {new Date(check.checked_at).toLocaleString()}</p>)}</div>}
 {snapshot&&<details open><summary>Read-only advertising snapshot · {new Date(snapshot.recorded_at).toLocaleString()}</summary>
 {snapshot.data.truncated&&<p>Provider results contain additional pages.</p>}
 <pre className="agent-output">{JSON.stringify(snapshot.data,null,2)}</pre></details>}
 {page==='/crm'&&sales.map(row=><p key={row.currency}>{row.currency} · {row.won}/{row.leads} leads won · {row.won_minor} minor units converted</p>)}
 {resource==='products'&&<div className="controls"><label>Search<input value={query} onChange={e=>{setQuery(e.target.value);setOffset(0);}}/></label>
 <label>Stock<select value={stock} onChange={e=>{setStock(e.target.value);setOffset(0);}}><option value="">All</option><option value="low">Low</option><option value="out">Out</option></select></label>
 <label>Category<select value={category} onChange={e=>{setCategory(e.target.value);setOffset(0);}}><option value="">All</option>{options.categories?.map(row=><option key={row.id} value={row.id}>{describe(row)}</option>)}</select></label></div>}
 {page==='/catalog'&&resource==='products'&&<form onSubmit={event=>{
  event.preventDefault();const data=new FormData(event.currentTarget);const file=data.get('csv') as File;
  void run(async()=>{if(file.size>28000)throw new Error('CSV upload limit is 28 KB');const result=await api<{imported:number}>(base+'catalog.csv','POST',{csv:await file.text()});setNotice('Imported '+result.imported+' products.');});
 }}><label>Bulk CSV import<input name="csv" type="file" accept=".csv" required/></label><button disabled={busy}>Import</button>
 <button type="button" className="secondary" disabled={busy} onClick={()=>void run(async()=>{
  const data=await api<{csv:string}>(base+'catalog.csv');
  const url=URL.createObjectURL(new Blob([data.csv],{type:'text/csv'}));
  const link=document.createElement('a');link.href=url;link.download='marketpilot-catalog.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 })}>Export CSV</button></form>}
 {resource==='messages'&&<label>Conversation history<select value={parent} onChange={e=>{setParent(e.target.value);setOffset(0);}}>
 <option value="">All conversations</option>{options.conversations?.map(item=><option key={item.id} value={item.id}>{describe(item)}</option>)}</select></label>}
 {activeFields&&<form key={resource+(selected?.id??'new')+parent} onSubmit={event=>{
  event.preventDefault();const form=new FormData(event.currentTarget);const element=event.currentTarget;
  void run(async()=>{await api(base+resource+(selected?'/'+selected.id:''),selected?'PUT':'POST',fieldsToObject(form,activeFields));setSelected(undefined);element.reset();});
 }}><FormFields fields={activeFields} row={selected??(resource==='messages'&&parent?{id:'new',conversation_id:parent}:undefined)} options={options}/><button disabled={busy}>{selected?'Save changes':'Create record'}</button>
 {selected&&<button type="button" className="secondary" onClick={()=>setSelected(undefined)}>Cancel edit</button>}</form>}
 </section>
 <section className="panel"><h2>{definitions[resource].label}</h2>{rows.length===0&&<p>No matching records.</p>}
 {rows.map(row=><details key={row.id}><summary>{describe(row)}
 {resource==='followups'&&!row.completed_at&&typeof row.due_at==='string'?(Date.parse(row.due_at)<=Date.now()?' · Overdue':' · Due '+new Date(row.due_at).toLocaleString()):''}
 </summary>
 <dl>{Object.entries(row).filter(([key])=>!['company_id','id','context_access'].includes(key)).map(([key,value])=><div key={key}><dt>{key.replaceAll('_',' ')}</dt><dd>{value===null?'—':typeof value==='object'?JSON.stringify(value):String(value)}</dd></div>)}
 {resource==='products'&&typeof row.cost_minor==='number'&&typeof row.price_minor==='number'&&<div><dt>Gross profit (minor units)</dt><dd>{row.price_minor-row.cost_minor} {String(row.currency)}{row.price_minor>0?' · '+((row.price_minor-row.cost_minor)/row.price_minor*100).toFixed(1)+'% margin':''}</dd></div>}</dl>
 {edit&&<button className="secondary" type="button" onClick={()=>setSelected(row)}>Edit</button>}
 {resource==='channel_accounts'&&<><p>Local account ID {row.id}</p><div className="controls">
 {['verify','disconnect','history'].map(action=><button key={action} disabled={busy} className="secondary" onClick={()=>void run(async()=>{
  const path=scope+'/providers/'+row.id;
  if(action!=='history') await api(path,'POST',{action});
  setProviderHistory(await api(path));
 })}>{action==='verify'?'Verify read access':action==='disconnect'?'Disconnect locally':'Connection history'}</button>)}
 {row.platform==='facebook'&&row.kind==='advertising'&&<><button disabled={busy} className="secondary" onClick={()=>void run(async()=>{
  const reply=await api<{snapshot?:NonNullable<typeof snapshot>;error?:string}>(scope+'/providers/'+row.id+'/snapshots','POST',{});
  if(!reply.snapshot)throw new Error(reply.error??'Advertising snapshot failed');
  setSnapshot(reply.snapshot);
 })}>Sync read-only reports</button><button disabled={busy} className="secondary" onClick={()=>void run(async()=>{
  const reports=await api<NonNullable<typeof snapshot>[]>(scope+'/providers/'+row.id+'/snapshots');
  setSnapshot(reports[0]);if(!reports.length)setNotice('No provider snapshots recorded.');
 })}>Latest provider report</button></>}
 </div></>}
 {resource==='products'&&<form onSubmit={event=>{
  event.preventDefault();const values=new FormData(event.currentTarget);
  void run(async()=>{await api(base+'products/'+row.id+'/price-review','POST',{price_minor:Number(values.get('price'))});setNotice('Price proposal saved in AI Agents → Approval inbox.');});
 }}><label>Proposed selling price (minor units)<input required type="number" min="0" name="price" /></label><button disabled={busy}>Request price approval</button></form>}
 {resource==='ad_campaigns'&&<button disabled={busy} className="secondary" onClick={()=>void run(async()=>{
  const result=await api<{output?:string;error?:string}>(base+'advertising/'+row.id+'/analyze','POST',{});
  if(!result.output)throw new Error(result.error??'Campaign analysis failed');setAnalysis(result.output);
 })}>Analyze recorded performance</button>}
 {resource==='social_posts'&&<SocialDelivery base={base+'social/'+row.id} api={api}/>}
 {resource==='conversations'&&<button disabled={busy} type="button" onClick={()=>void run(async()=>{
  const result=await api<{status?:string;error?:string}>(base+'inbox/'+row.id+'/draft','POST',{});
  if(result.status==='failed')throw new Error(result.error);setNotice('Reply draft saved under Conversation messages.');
 })}>Draft reply with AI</button>}
 {(resource==='social_posts'||resource==='ad_campaigns'||(resource==='messages'&&row.kind==='draft'))&&<div className="controls">
 {(resource==='ad_campaigns'?['launch_ads','ad_budget']:['review']).map(action=><button key={action} disabled={busy} type="button" onClick={()=>void run(async()=>{
  await api(base+'review/'+resource+'/'+row.id,'POST',{action});setNotice('Request saved in AI Agents → Approval inbox.');
 })}>{action==='ad_budget'?'Request budget review':'Request approval'}</button>)}</div>}
 </details>)}
 <div className="controls">{offset>0&&<button onClick={()=>setOffset(Math.max(0,offset-50))}>Previous page</button>}{next!==null&&<button onClick={()=>setOffset(next)}>Next page</button>}</div>
 </section></>;
}

function SocialDelivery({base,api}:{base:string;api:Api}){
 type Delivery={enabled:boolean;canQueue:boolean;delivery?:{status:string;scheduled_for:string;provider_id:string|null;error:string|null};approvals:{run_id:string}[]};
 const [data,setData]=useState<Delivery>();
 const [error,setError]=useState('');
 const [permalink,setPermalink]=useState('');
 const [busy,setBusy]=useState(false);
 async function act(path?:string,body:object={}) {
  setBusy(true);setError('');
  try {
   if(path==='provider-status') {
    const remote=await api<{id:string;permalink_url?:string}>(base+'/'+path,'POST',body);
    setPermalink(remote.permalink_url??'Confirmed provider ID '+remote.id);
   } else if(path) await api(base+'/'+path,'POST',body);
   setData(await api(base+'/delivery'));
  } catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 return <div><button className="secondary" disabled={busy} onClick={()=>void act()}>Publishing status</button>
 {error&&<p role="alert" className="error">{error}</p>}
 {data?.delivery&&<p>{data.delivery.status} · {new Date(data.delivery.scheduled_for).toLocaleString()} {data.delivery.provider_id} {data.delivery.error}</p>}
 {data&&!data.delivery&&!data.enabled&&<p>Server publishing is disabled.</p>}
 {data?.canQueue&&data.delivery?.status==='queued'&&<button disabled={busy} onClick={()=>void act('cancel')}>Cancel queued post</button>}
 {data?.canQueue&&data.delivery?.status==='published'&&<button disabled={busy} onClick={()=>void act('provider-status')}>Verify provider post</button>}
 {permalink&&<p>{permalink}</p>}
 {data?.enabled&&data.canQueue&&!data.delivery&&data.approvals.length>0&&<form onSubmit={event=>{
  event.preventDefault();
  if(!window.confirm('Queue this approved draft for publishing to its Facebook Page?'))return;
  const values=new FormData(event.currentTarget);
  void act('delivery',{review:values.get('review')});
 }}><label>Approved review<select name="review">{data.approvals.map(review=><option key={review.run_id}>{review.run_id}</option>)}</select></label>
 <button disabled={busy}>Queue approved Facebook post</button></form>}</div>;
}

export function Team({scope,api,onAccepted}:{scope:string;api:Api;onAccepted:(id:string)=>void}){
 const [data,setData]=useState<{emailAvailable:boolean;members:{user_id:string;email:string;role:string}[];invitations:{id:string;email:string;role:string;revoked_at:string|null;accepted_at:string|null;expires_at:string;delivery_status:string|null;delivery_error:string|null}[]}>();
 const [code,setCode]=useState('');
 const [invitationId,setInvitationId]=useState('');
 const [error,setError]=useState('');
 const [version,refresh]=useState(0);
 const [busy,setBusy]=useState(false);
 useEffect(()=>{let current=true;if(scope)api<typeof data>(scope+'/team').then(result=>{if(current)setData(result);}).catch(e=>{if(current)setError(e.message);});return()=>{current=false;};},[scope,api,version]);
 async function run(job:()=>Promise<void>){setError('');setBusy(true);try{await job();refresh(v=>v+1);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <><section className="panel"><h2>Accept an invitation</h2><form onSubmit={event=>{
  event.preventDefault();const element=event.currentTarget;const fields=new FormData(element);
  void run(async()=>{const invitation=await api<{company_id:string}>('/invitations/accept','POST',{code:String(fields.get('code')).trim()});onAccepted(invitation.company_id);element.reset();});
 }}><label>Invitation code<input name="code" required maxLength={64} minLength={64}/></label><button disabled={busy}>Join company</button></form>{error&&<p role="alert" className="error">{error}</p>}</section>
 {data&&<section className="panel"><h2>Invite a member</h2><form onSubmit={event=>{
  event.preventDefault();const values=Object.fromEntries(new FormData(event.currentTarget));
  void run(async()=>{const invite=await api<{id:string;code:string}>(scope+'/team/invitations','POST',values);setCode(invite.code);setInvitationId(invite.id);});
 }}><label>Email<input name="email" required type="email"/></label><label>Role<select name="role">{roles.map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label><button disabled={busy}>Create invitation</button></form>
 {code&&<p>Share this code privately with the invited person. <code>{code}</code></p>}
 {code&&data.emailAvailable&&<button disabled={busy} onClick={()=>void run(async()=>{await api(scope+'/team/invitations/'+invitationId+'/email','POST',{code});})}>Send invitation email</button>}
 {data.invitations.map(invite=><p key={invite.id}>{invite.email} · {invite.role} · {invite.accepted_at?'Accepted':invite.revoked_at?'Revoked':'Expires '+new Date(invite.expires_at).toLocaleDateString()}
 {invite.delivery_status?' · Email '+invite.delivery_status:''}{invite.delivery_error?' · '+invite.delivery_error:''}
 {!invite.accepted_at&&!invite.revoked_at&&<button disabled={busy} className="secondary" onClick={()=>void run(async()=>{await api(scope+'/team/invitations/'+invite.id+'/revoke','POST',{});})}>Revoke</button>}</p>)}
 <h2>Company members</h2>{data.members.map(member=><div key={member.user_id}><p>{member.email} · {member.role.replaceAll('_',' ')}</p>
 {member.role!=='company_owner'&&<form onSubmit={event=>{
  event.preventDefault();const value=String(new FormData(event.currentTarget).get('role'));
  if(!value&&!window.confirm('Remove this company membership?'))return;
  void run(async()=>{await api(scope+'/team/members/'+member.user_id,'PUT',{role:value||null});});
 }}><label>Role for {member.email}<select name="role" defaultValue={roles.some(([key])=>key===member.role)?member.role:'member'}>
 {roles.map(([key,label])=><option key={key} value={key}>{label}</option>)}<option value="">Remove membership</option></select></label>
 <button disabled={busy}>Update member</button></form>}</div>)}
 </section>}</>;
}

export function Workflows({scope,api}:{scope:string;api:Api}){
 type Workflow={id:string;name:string;path:string;enabled:boolean;definition_slug:string|null;definition_version:number|null;n8n_workflow_ref:string|null};
 type Binding={action_key:string;workflow_id:string;enabled:boolean;max_attempts:number;timeout_seconds:number};
 type CatalogEntry={slug:string;version:number;category:string;title:string;action_key:string;default_path:string;min_verdict:string};
 type Execution={id:string;workflow_id:string;status:string;error:string|null;action_key:string|null;authorization_verdict:string|null;event_id:string|null;external_ref:string|null;updated_at:string};
 type State={configured:boolean;connection:{state:string;message:string;checkedAt:string|null};canManage:boolean;workflows:Workflow[];bindings:Binding[];catalog:CatalogEntry[];runs:{id:string;task:string}[];executions:Execution[]};
 const [state,setState]=useState<State>();
 const [error,setError]=useState('');
 const [version,reload]=useState(0);
 const [busy,setBusy]=useState(false);
 const [catalogSlug,setCatalogSlug]=useState('');
 const [pendingApprovals,setPendingApprovals]=useState<number>();
 const base=scope+'/workflows';
 useEffect(()=>{
  let current=true;
  api<State>(base).then(data=>{if(current){setState(data);setCatalogSlug(previous=>previous||data.catalog[0]?.slug||'');}}).catch(e=>{if(current)setError(e.message);});
  api<{metrics:{pending_approvals:number}}>(scope+'/autonomy').then(data=>{if(current)setPendingApprovals(data.metrics.pending_approvals);})
   .catch(()=>{if(current)setPendingApprovals(undefined);});
  return()=>{current=false;};
 },[api,base,scope,version]);
 async function run(operation:()=>Promise<void>){
  setBusy(true);setError('');
  try {await operation();reload(v=>v+1);} catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 return <>
 {error&&<p className="error" role="alert">{error}</p>}
 {!state&&!error&&<p role="status">Loading automation…</p>}
 {state&&<>
 <div className="metric-strip"><section><span>Registered workflows</span><strong>{state.workflows.length}</strong><small>Company configuration</small></section>
 <section><span>Enabled bindings</span><strong>{state.bindings.filter(binding=>binding.enabled).length}</strong><small>Action mappings</small></section>
 <section><span>Completed executions</span><strong>{state.executions.filter(entry=>entry.status==='completed').length}</strong><small>Among recent executions</small></section>
 <section><span>Failed or dead letter</span><strong>{state.executions.filter(entry=>['failed','dead_letter'].includes(entry.status)).length}</strong><small>Among recent executions</small></section>
 <section><span>Pending approvals</span><strong>{pendingApprovals??'—'}</strong><small>Company-wide</small></section></div>
 <section className="panel"><div className="section-heading"><div><h2>Connection and configuration</h2><p>{state.connection.message}</p></div>
 <span className={'badge '+(state.connection.state==='connected'?'good':state.connection.state==='error'?'danger':'neutral')}>{state.connection.state}</span></div>
 <button className="secondary" onClick={()=>reload(v=>v+1)}>Refresh execution history</button>
 {state.canManage&&<>
 <form onSubmit={event=>{event.preventDefault();
  void run(async()=>{await api(base+'/bindings/from-catalog','POST',{definition_slug:catalogSlug});});
 }}>
 <h2>Catalog</h2>
 <label>Workflow template<select value={catalogSlug} onChange={event=>setCatalogSlug(event.target.value)}>
  {state.catalog.map(entry=><option key={entry.slug} value={entry.slug}>{entry.title} · {entry.action_key} · {entry.min_verdict.replaceAll('_',' ')}</option>)}
 </select></label>
 <button disabled={busy||!catalogSlug}>Add disabled binding</button>
 </form>
 <form onSubmit={event=>{
  event.preventDefault();const form=event.currentTarget;const data=Object.fromEntries(new FormData(form));
  void run(async()=>{await api(base,'POST',data);form.reset();});
 }}>
 <label>Name<input name="name" required maxLength={120}/></label>
 <label>Webhook path segment<input name="path" required pattern="[A-Za-z0-9_-]+" maxLength={120}/></label>
 <button disabled={busy}>Register workflow</button></form></>}
 <h2>Company bindings</h2>
 {!state.bindings.length&&<p className="empty-state">No workflows are bound to company actions.</p>}
 {state.bindings?.map(binding=><p key={binding.action_key}><span className={'badge '+(binding.enabled?'good':'neutral')}>{binding.enabled?'Enabled':'Disabled'}</span> {binding.action_key.replaceAll('_',' ')} · {state.workflows.find(workflow=>workflow.id===binding.workflow_id)?.name} · {binding.max_attempts} attempts · {binding.timeout_seconds}s timeout
  {state.canManage&&<button disabled={busy} className="secondary" onClick={()=>void run(async()=>{await api(base+'/bindings/'+binding.action_key,'PUT',{workflow_id:binding.workflow_id,enabled:!binding.enabled});})}>{binding.enabled?'Disable binding':'Enable binding'}</button>}
 </p>)}
 {state.workflows.map(workflow=><details key={workflow.id}><summary>{workflow.name} · {workflow.enabled?'Enabled':'Disabled'}</summary>
 <p>{workflow.path}{workflow.definition_slug?' · '+workflow.definition_slug+' v'+workflow.definition_version:''}</p>
 {state.canManage&&workflow.n8n_workflow_ref&&<p>n8n reference {workflow.n8n_workflow_ref}</p>}
 {state.canManage&&<><button disabled={busy} className="secondary" onClick={()=>void run(async()=>{await api(base+'/'+workflow.id,'PUT',{enabled:!workflow.enabled});})}>{workflow.enabled?'Disable':'Enable'}</button>
 <form onSubmit={event=>{event.preventDefault();const values=new FormData(event.currentTarget);
  void run(async()=>{await api(base+'/'+workflow.id+'/executions','POST',{id:crypto.randomUUID(),run_id:values.get('run_id')});});
 }}>
 <label>Completed internal Supervisor run<select name="run_id" required><option value="">Select…</option>
 {state.runs.map(item=><option key={item.id} value={item.id}>{item.task}</option>)}</select></label>
 <button disabled={busy||!state.configured||!workflow.enabled||!state.runs.length}>Queue execution</button></form></>}
 </details>)}
 </section>
 <section className="panel automation-history records"><div className="section-heading"><div><h2>Execution history</h2><p>Latest provider and worker results recorded for this company</p></div></div>
 {state.executions.length===0?<p className="empty-state">No recorded executions.</p>:<table><thead><tr><th>Workflow</th><th>Status</th><th>Authorization</th><th>Provider reference</th><th>Updated</th></tr></thead>
 <tbody>{state.executions.map(entry=><tr key={entry.id}>
 <th scope="row">{(entry.action_key??state.workflows.find(workflow=>workflow.id===entry.workflow_id)?.name??'Workflow').replaceAll('_',' ')}{entry.error&&<p className="error">{entry.error}</p>}</th>
 <td><span className={'badge '+(entry.status==='completed'?'good':['failed','dead_letter','uncertain'].includes(entry.status)?'danger':'info')}>{entry.status.replaceAll('_',' ')}</span></td>
 <td>{entry.authorization_verdict?.replaceAll('_',' ')??'—'}</td><td>{entry.external_ref??'—'}</td><td>{new Date(entry.updated_at).toLocaleString()}</td></tr>)}</tbody></table>}
 </section>
 </>}
 </>;
}

export function Subscription({scope,api}:{scope:string;api:Api}){
 const [data,setData]=useState<{subscription:Record<string,string>;usage:Record<string,string>;history:{event:string;recorded_at:string}[];
 providerEvents:{provider:string;event_id:string;category:string;state:string;occurred_at:string}[]}>();
 const [error,setError]=useState('');
 useEffect(()=>{let current=true;api<typeof data>(scope+'/operations/subscription').then(value=>{if(current)setData(value);}).catch(e=>{if(current)setError(e.message);});return()=>{current=false;};},[api,scope]);
 return <section className="panel">{error?<p role="alert">{error}</p>:data?<><h2>{data.subscription.label}</h2><p>{data.subscription.status} · {data.subscription.renews_at?'Renews '+new Date(data.subscription.renews_at).toLocaleDateString():'No renewal date'}</p>
 <p>{data.usage.members}/{data.subscription.member_limit} members</p>
 <p>{data.usage.executions}/{data.subscription.daily_execution_limit} executions in the past 24 hours</p>
 <p>{data.usage.knowledge_bytes}/{data.subscription.knowledge_bytes} indexed knowledge bytes</p>
 <h3>Billing history</h3>{data.history.map(entry=><p key={entry.recorded_at}>{entry.event} · {new Date(entry.recorded_at).toLocaleString()}</p>)}
 {data.providerEvents.map(entry=><p key={entry.provider+entry.event_id}>{entry.provider} · {entry.category} · {entry.state.replaceAll('_',' ')} · {new Date(entry.occurred_at).toLocaleString()}</p>)}</>:<p>Loading plan…</p>}</section>;
}
