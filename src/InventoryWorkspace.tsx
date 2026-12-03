import {useEffect,useMemo,useState} from 'react';
import {OperationsActivity,type ActivityState} from './OperationsActivity.tsx';

type Api=<T>(path:string,method?:string,body?:object)=>Promise<T>;
type Product={id:string;name:string;sku:string;quantity:number;price_minor:number;currency:string;low_stock?:number;category_id?:string|null};
type Movement={id:string;product_id:string;variant_id:string|null;previous:number;quantity:number;recorded_at:string};
type Category={id:string;name:string};
type Decision={id:string;kind:string;reason:string|null;created_at:string;result:Record<string,unknown>|null};
type Page<T>={rows:T[];next:number|null};
type Snapshot={products:Product[];categories:Category[];movements:Movement[];decisions:Decision[];limited:boolean;notice:string[];complete:boolean};
const empty:Snapshot={products:[],categories:[],movements:[],decisions:[],limited:false,notice:[],complete:true};
const clock=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const day=new Intl.DateTimeFormat(undefined,{weekday:'short'});
const number=new Intl.NumberFormat();
async function pages<T>(api:Api,path:string,max:number) {
 const rows:T[]=[];
 let next:number|null=0;
 for(let i=0;i<max&&next!==null;i++){
  const page:Page<T>=await api(path+'?offset='+next);
  rows.push(...page.rows);next=page.next;
 }
 return {rows,complete:next===null};
}
function stock(product:Product){
 return product.quantity===0?'Out of stock':product.low_stock===undefined?'Threshold unavailable':product.quantity<=product.low_stock?'Low stock':'In stock';
}
const stockTone=(label:string)=>label==='Out of stock'?'danger':label==='Low stock'?'warn':label==='In stock'?'good':'neutral';

export function InventoryWorkspace({scope,api}:{scope:string;api:Api}){
 const [snapshot,setSnapshot]=useState<Snapshot>();
 const [error,setError]=useState('');
 const [version,refresh]=useState(0);
 const [section,setSection]=useState('Stock levels');
 const [search,setSearch]=useState('');
 const [filter,setFilter]=useState('All stock');
 const [category,setCategory]=useState('');
 const [offset,setOffset]=useState(0);
 const [editing,setEditing]=useState<Product>();
 const [quantity,setQuantity]=useState('');
 const [busy,setBusy]=useState(false);
 const [saved,setSaved]=useState('');
 const [assistant,setAssistant]=useState('');
 const [assistantEnabled,setAssistantEnabled]=useState(false);
 const [activity,setActivity]=useState<ActivityState|null>();
 const [activityError,setActivityError]=useState('');
 useEffect(()=>{
  if(section!=='Reorder intelligence')return;
  let current=true;
  let timer:ReturnType<typeof setTimeout>;
  async function loadActivity(){
   try {const result=await api<ActivityState>(scope+'/autonomy');if(current){setActivity(result);setActivityError('');}}
   catch(e){if(current)setActivityError((e as Error).message);}
   finally {if(current)timer=setTimeout(()=>void loadActivity(),5000);}
  }
  void loadActivity();return()=>{current=false;clearTimeout(timer);};
 },[api,scope,section]);
 useEffect(()=>{
  let current=true;
  async function load(){
   try {
    const base=scope+'/operations/';
    const results=await Promise.allSettled([
     pages<Product>(api,base+'products',20),pages<Category>(api,base+'categories',20),pages<Movement>(api,base+'stock_movements',4),
     api<{events:Decision[]}>(scope+'/autonomy'),api<{agents:{id:string;enabled:boolean;catalog_access:boolean}[]}>(scope+'/agents'),
    ] as const);
    const [products,categories,movements,decisions,agents]=results;
    const limited=products.status==='rejected';
    const fallback=limited?await api<Product[]>(scope+'/products'):[];
    if(!current)return;
    setSnapshot({
     products:products.status==='fulfilled'?products.value.rows:fallback,
     categories:categories.status==='fulfilled'?categories.value.rows:[],
     movements:movements.status==='fulfilled'?movements.value.rows:[],
     decisions:decisions.status==='fulfilled'?decisions.value.events.filter(event=>event.kind==='low_stock'&&event.result):[],
     limited,complete:products.status==='fulfilled'&&products.value.complete,
     notice:[
      ...(limited?['Catalog details unavailable: '+products.reason.message]:[]),
      ...(movements.status==='rejected'?['Movement history unavailable.']:[]),
      ...(decisions.status==='rejected'?['Supervisor recommendations unavailable.']:[]),
     ],
    });
    setAssistantEnabled(agents.status==='fulfilled'&&agents.value.agents.some(agent=>agent.id==='inventory'&&agent.enabled&&agent.catalog_access));
    setError('');
   }catch(e){if(current)setError((e as Error).message);}
  }
  void load();return()=>{current=false;};
 },[api,scope,version]);
 const data=snapshot??empty;
 const categories=new Map(data.categories.map(item=>[item.id,item.name]));
 const productNames=new Map(data.products.map(product=>[product.id,product]));
 const lastMovement=new Map<string,string>();
 for(const movement of data.movements) {
  if(!lastMovement.has(movement.product_id))lastMovement.set(movement.product_id,movement.recorded_at);
 }
 const value=new Map<string,number>();
 for(const product of data.products)value.set(product.currency,(value.get(product.currency)??0)+product.quantity*product.price_minor);
 const low=data.products.filter(product=>stock(product)==='Low stock').length;
 const out=data.products.filter(product=>stock(product)==='Out of stock').length;
 const visible=data.products.filter(product=>(filter==='All stock'||stock(product)===filter)&&(!category||product.category_id===category)&&
  (product.name+' '+product.sku).toLowerCase().includes(search.trim().toLowerCase()));
 const trend=useMemo(()=>{
  const today=new Date();today.setHours(0,0,0,0);
  return Array.from({length:7},(_,index)=>{
   const date=new Date(today);date.setDate(today.getDate()+index-6);
   const end=new Date(date);end.setDate(end.getDate()+1);
   const rows=data.movements.filter(movement=>{
    const time=Date.parse(movement.recorded_at);return time>=date.getTime()&&time<end.getTime();
   });
   return {date,add:rows.reduce((sum,row)=>sum+Math.max(0,row.quantity-row.previous),0),
    remove:rows.reduce((sum,row)=>sum+Math.max(0,row.previous-row.quantity),0)};
  });
 },[data.movements]);
 const peak=Math.max(1,...trend.map(row=>Math.max(row.add,row.remove)));
 const currentDecisions=activity?.events.filter(event=>event.kind==='low_stock'&&event.result)??data.decisions;
 const alerts=[...new Map(currentDecisions.map(decision=>[String(decision.result?.sku??decision.id),decision] as const).reverse()).values()].reverse().slice(0,8);
 async function task(operation:()=>Promise<void>){
  setBusy(true);setError('');setSaved('');
  try{await operation();}catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 if(!snapshot)return <section className="panel" aria-live="polite">{error?<p role="alert">{error}</p>:<p>Loading inventory…</p>}</section>;
 return <>
 <div className="workspace-actions"><p>Track available stock, recorded movements and reorder recommendations.</p>
 <button className="secondary" onClick={()=>refresh(v=>v+1)}>Refresh inventory</button></div>
 <div className="metric-strip">
 {[['Total products',number.format(data.products.length),data.complete?'Company catalog':'Loaded products'],
 ['Stock value',[...value].map(([currency,amount])=>currency+' '+formatMoney(amount,currency)).join(' · ')||'—','At selling price'],
 ['Low stock',data.limited?'—':number.format(low),'Above zero, at or below threshold'],
 ['Out of stock',number.format(out),'Zero available units'],
 ['Incoming stock','—','Receipt status unavailable']].map(([title,count,note])=><section key={title}>
 <span>{title}</span><strong>{count}</strong><small>{note}</small></section>)}
 </div>
 <div className="workspace-tabs" aria-label="Inventory views">{['Stock levels','Movement history','Reorder intelligence'].map(item=><button key={item} aria-pressed={section===item}
 onClick={()=>{setSection(item);setError('');setSaved('');}}>{item}</button>)}</div>
 {error&&<p className="error" role="alert">{error}</p>}{saved&&<p role="status" className="notice">{saved}</p>}
 {data.notice.length>0&&<p className="notice">{data.notice.join(' ')}</p>}
 {section==='Stock levels'&&<>
 <section className="panel inventory-table"><div className="section-heading"><div><h2>Product inventory</h2><p>{visible.length} matching products</p></div>
 <div className="controls"><label>Search products<input placeholder="Product name or SKU" value={search} onChange={e=>{setSearch(e.target.value);setOffset(0);}}/></label>
 <label>Stock status<select aria-label="Stock status" value={filter} onChange={e=>{setFilter(e.target.value);setOffset(0);}}>{['All stock','In stock','Low stock','Out of stock'].map(item=><option key={item}>{item}</option>)}</select></label>
 <label>Category<select aria-label="Category" value={category} onChange={e=>{setCategory(e.target.value);setOffset(0);}}><option value="">All categories</option>{data.categories.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div></div>
 {visible.length===0?<p className="empty-state">No products match the current view.</p>:<div className="records"><table><thead><tr><th>Product / SKU</th><th>Category</th><th>Available</th><th>Reorder at</th><th>Status</th><th>Last movement</th><th>Actions</th></tr></thead>
 <tbody>{visible.slice(offset,offset+10).map(product=><tr key={product.id}><th scope="row"><span className="product-cell"><span className="product-mark" aria-hidden="true">{product.name.slice(0,2).toUpperCase()}</span><span><strong>{product.name}</strong><small>{product.sku}</small></span></span></th>
 <td>{categories.get(product.category_id??'')??'—'}</td><td className="numeric">{number.format(product.quantity)}</td><td>{product.low_stock??'—'}</td>
 <td><span className={'badge '+stockTone(stock(product))}>{stock(product)}</span></td>
 <td>{lastMovement.has(product.id)?clock.format(new Date(lastMovement.get(product.id)!)):'—'}</td>
 <td>{!data.limited&&<button className="secondary compact" onClick={()=>{setEditing(product);setQuantity(String(product.quantity));}}>Adjust stock</button>}</td></tr>)}</tbody></table></div>}
 {visible.length>10&&<div className="table-footer"><small>{offset+1}–{Math.min(offset+10,visible.length)} of {visible.length}</small>
 <div className="controls"><button className="secondary compact" disabled={!offset} onClick={()=>setOffset(v=>Math.max(0,v-10))}>Previous</button>
 <button className="secondary compact" disabled={offset+10>=visible.length} onClick={()=>setOffset(v=>v+10)}>Next</button></div></div>}
 </section>
 {editing&&<section className="panel"><h2>Adjust stock for {editing.name}</h2><form onSubmit={event=>{
  event.preventDefault();void task(async()=>{await api(scope+'/products/'+editing.id,'PATCH',{quantity:Number(quantity)});setSaved('Stock updated for '+editing.name+'.');setEditing(undefined);refresh(v=>v+1);});
 }}><label>New available quantity<input autoFocus required type="number" min="0" max="2147483647" step="1" value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>
 <button disabled={busy}>Save stock adjustment</button><button type="button" className="secondary" onClick={()=>setEditing(undefined)}>Cancel</button></form></section>}
 </>}
 {(section==='Stock levels'||section==='Movement history')&&<section className="panel"><div className="section-heading"><div><h2>Stock movement</h2><p>Last seven days across up to 200 recent stock records</p></div><div className="chart-key"><span>Added</span><span>Removed</span></div></div>
 {data.movements.length?<div className="movement-chart" aria-label="Daily stock additions and reductions">
 {trend.map(row=><div key={row.date.toISOString()} className="chart-column"><div className="chart-bars">
 <meter title={String(row.add)+' units added'} aria-label={day.format(row.date)+' units added'} min={0} max={peak} value={row.add}/>
 <meter title={String(row.remove)+' units removed'} aria-label={day.format(row.date)+' units removed'} min={0} max={peak} value={row.remove}/>
 </div><small>{day.format(row.date)}</small></div>)}</div>:<p className="empty-state">No stock movements to chart yet.</p>}
 </section>}
 {section==='Movement history'&&<section className="panel records"><h2>Recent adjustments</h2>
 {data.movements.length?<table><thead><tr><th>Product</th><th>Change</th><th>Quantity after</th><th>Recorded</th></tr></thead>
 <tbody>{data.movements.slice(0,50).map(row=><tr key={row.id}><th scope="row">{productNames.get(row.product_id)?.name??row.product_id}{row.variant_id?' · Variant':''}</th>
 <td>{row.quantity>row.previous?'+':''}{row.quantity-row.previous}</td><td>{row.quantity}</td><td>{clock.format(new Date(row.recorded_at))}</td></tr>)}</tbody></table>:<p>No adjustments recorded.</p>}</section>}
 {section==='Reorder intelligence'&&<>
 <section className="panel"><div className="section-heading"><div><h2>Supervisor recommendations</h2><p>Recorded inventory decisions from Command Center</p></div><span className="badge warn">{low+out} current stock alerts</span></div>
 {alerts.length?alerts.map(alert=><div className="decision-row" key={alert.id}><div><strong>{String(alert.result?.sku??'Inventory event')}</strong>
 <p>{('reason' in alert?String(alert.reason??'Inventory review recorded.'):'Inventory review recorded.')}</p><small>{clock.format(new Date(alert.created_at))}</small>
 {activity&&<details><summary>Related agent and workflow activity</summary><OperationsActivity event={alert as ActivityState['events'][number]} data={activity}/></details>}</div>
 <div><strong>{alert.result?.recommended_reorder===undefined?'—':String(alert.result.recommended_reorder)+' units'}</strong><small>Suggested reorder · Advisory</small></div></div>):<p className="empty-state">No low-stock recommendations have been recorded.</p>}
 </section>
 {activityError&&<p className="notice" role="alert">{activity?'Agent activity may be stale. ':''}{activityError}</p>}
 {activity===undefined&&!activityError&&<p role="status">Loading related activity…</p>}
 <section className="panel"><div className="section-heading"><div><h2>Inventory assistant</h2><p>Checks verified catalog data and records an agent run.</p></div>
 <button disabled={busy||!assistantEnabled} onClick={()=>void task(async()=>{
  const result=await api<{status:string;output:string|null;error:string|null}>(scope+'/agents/inventory/runs','POST',
   {id:crypto.randomUUID(),provider:'local',prompt:'Review verified inventory risks and stock thresholds'});
  if(result.status!=='completed')throw new Error(result.error??'Inventory check failed');
  setAssistant(result.output??'No result returned.');
 })}>Run inventory check</button></div>
 {!assistantEnabled&&<p className="muted">Enable Inventory Manager and catalog access in AI Agents to run a check.</p>}
 {assistant&&<p className="agent-output" role="status">{assistant}</p>}
 </section></>}
 </>;
}
function formatMoney(amount:number,currency:string){
 const formatter=new Intl.NumberFormat(undefined,{style:'currency',currency,currencyDisplay:'code'});
 return formatter.format(amount/10**(formatter.resolvedOptions().maximumFractionDigits??2)).replace(currency,'').trim();
}
