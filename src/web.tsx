import React, {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import './style.css';
import {CommandCenter} from './CommandCenter.tsx';
import {InventoryWorkspace} from './InventoryWorkspace.tsx';
import {BusinessOverview} from './BusinessOverview.tsx';
import {Notifications} from './Notifications.tsx';
import {AgentCenter} from './AgentCenter.tsx';
import {Operations, Subscription, Team, Workflows} from './BusinessWorkspace.tsx';

type Company = { id:string; name:string; industry:string; country:string };
type Brand = { id:string; name:string; voice:string };
type Product = { id:string; name:string; sku:string; quantity:number; price_minor:number; currency:string };
type Audit = { id:string; action:string; created_at:string };
type Person = {email:string; super_admin:boolean};
async function api<T>(path:string, method='GET', body?:object):Promise<T> {
 const response=await fetch('/api'+path,{method,headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});
 if(!response.ok) throw new Error((await response.json()).error);
 return response.status===204 ? undefined as T : response.json();
}
const sections=[
 ['Workspace',[['/','Overview','◫'],['/command','Command Center','◇'],['/agents','AI Agents','◎']]],
 ['Commerce',[['/inventory','Inventory Pro','▤'],['/products','Products','□'],['/catalog','Advanced catalog','▦'],['/brands','Brands','◈']]],
 ['Operations',[['/crm','CRM','◉'],['/inbox','Inbox','✉'],['/social','Social','◌'],['/advertising','Advertising','◐'],['/workflows','Automation Center','↹']]],
 ['Administration',[['/companies','Companies','▥'],['/team','Team','⊞'],['/subscription','Subscription','▣'],['/notifications','Notifications','◍'],['/audit','Activity','≡']]],
] as const;
const pages=sections.flatMap(([,links])=>[...links]);
function App(){
 const [person,setPerson]=useState<Person|null|undefined>();
 const [register,setRegister]=useState(false);
 const [list,setList]=useState<Company[]>([]);
 const [selected,setSelected]=useState('');
 const [brands,setBrands]=useState<Brand[]>([]);
 const [products,setProducts]=useState<Product[]>([]);
 const [audit,setAudit]=useState<Audit[]>([]);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const [theme,setTheme]=useState(()=>localStorage.getItem('pilot-theme') ?? 'dark');
 const [page,setPage]=useState(location.pathname);
 const [companyVersion,setCompanyVersion]=useState(0);
 const [dataVersion,setDataVersion]=useState(0);
 const active=list.find(item=>item.id===selected) ?? list[0];
 const activeId=active?.id;
 const scope=activeId ? '/companies/'+activeId : '';
 useEffect(()=>{ const pop=()=>{setPage(location.pathname);setError('');};window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop);},[]);
 useEffect(()=>{document.documentElement.dataset.theme=theme;localStorage.setItem('pilot-theme',theme);},[theme]);
 useEffect(()=>{api<Person>('/me').then(user=>{
  if(location.pathname==='/'){history.replaceState(null,'','/command');setPage('/command');}
  setPerson(user);
 }).catch(e=>{setPerson(null);if(e.message!=='Sign in required')setError(e.message);});},[]);
 useEffect(()=>{
  if(!person)return;
  let current=true;
  api<Company[]>('/companies').then(value=>{if(current)setList(value);}).catch(e=>{if(current)setError(e.message);});
  return()=>{current=false;};
 },[person,companyVersion]);
 useEffect(()=>{
  if(!scope)return;
  let current=true;
  setBrands([]);setProducts([]);setAudit([]);
  const failed=(e:Error)=>{if(current)setError(e.message);};
  api<Brand[]>(scope+'/brands').then(value=>{if(current)setBrands(value);}).catch(failed);
  api<Product[]>(scope+'/products').then(value=>{if(current)setProducts(value);}).catch(failed);
  if(page==='/audit') api<Audit[]>(scope+'/audit').then(value=>{if(current)setAudit(value);}).catch(failed);
  return()=>{current=false;};
 },[scope,page,dataVersion]);
 async function action(fn:()=>Promise<void>) {
  if(busy)return;
  setBusy(true);setError('');
  try{await fn();}catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 function form(fn:(data:FormData)=>Promise<void>){
  return (event:React.FormEvent<HTMLFormElement>)=>{
   event.preventDefault();const element=event.currentTarget;const data=new FormData(element);
   void action(async()=>{await fn(data);element.reset();});
  };
 }
 if(person===undefined)return <main>Loading MarketPilot AI…</main>;
 const message=error&&<p role="alert" className="error">{error}</p>;
 if(!person)return <main className="welcome"><section className="panel"><span className="wordmark">◈ MarketPilot AI</span><h1>{register?'Create your account':'Sign in to MarketPilot'}</h1>{message}
 <form onSubmit={form(async data=>{
  const body=Object.fromEntries(data);
  if(register)await api('/register','POST',body);
  await api('/login','POST',body);
  if(location.pathname==='/'){history.replaceState(null,'','/command');setPage('/command');}
  setPerson(await api<Person>('/me'));
 })}><label>Email<input required type="email" name="email" autoComplete="email"/></label><label>Password<input required type="password" name="password" minLength={12} maxLength={128} autoComplete={register?'new-password':'current-password'}/></label><button disabled={busy}>{register?'Create account':'Sign in'}</button></form>
 <button className="secondary" onClick={()=>{setRegister(!register);setError('');}}>{register?'Use an existing account':'Create an account'}</button></section></main>;
 return <div className="shell"><aside><span className="wordmark"><span className="brand-mark" aria-hidden="true">◈</span> MarketPilot AI</span><nav aria-label="Main navigation">{sections.map(([group,links])=><div className="nav-group" key={group}><span>{group}</span>{links.map(([url,label,icon])=><a href={url} aria-current={page===url?'page':undefined} key={url} onClick={e=>{if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;e.preventDefault();history.pushState(null,'',url);setPage(url);setError('');}}><span className="nav-icon" aria-hidden="true">{icon}</span>{label}</a>)}</div>)}</nav><div className="sidebar-account"><small>{person.super_admin?'Platform administrator':person.email}</small><button className="secondary" disabled={busy} onClick={()=>void action(async()=>{await api('/logout','POST',{});setPerson(null);setList([]);setSelected('');})}>Sign out</button></div></aside>
 <main><header><div><span className="muted">Marketing operations</span><h1>{pages.find(([url])=>url===page)?.[1]??'Page unavailable'}</h1></div><div className="controls">{active&&<label>Company<select value={active.id} onChange={e=>{setSelected(e.target.value);setBrands([]);setProducts([]);setAudit([]);setError('');}}>{list.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}<button className="secondary" onClick={()=>setTheme(theme==='dark'?'light':'dark')}>{theme==='dark'?'Light mode':'Dark mode'}</button></div></header>{message}
 {page==='/'&&(active
  ? <BusinessOverview key={scope} api={api} scope={scope} onOpenCommand={()=>{history.pushState(null,'','/command');setPage('/command');setError('');}}/>
  : <><div className="cards">{[['Companies you can access',list.length],['Brands loaded',brands.length],['Products loaded',products.length]].map(([label,value])=><section className="panel" key={label}><p className="muted">{label}</p><strong>{value}</strong></section>)}</div><p>Open Companies to create your first company.</p></>)}
 {page==='/companies'&&<><section className="panel"><h2>Create a company</h2><form onSubmit={form(async data=>{const created=await api<{id:string}>('/companies','POST',Object.fromEntries(data));setSelected(created.id);setCompanyVersion(v=>v+1);})}><label>Company name<input name="name" required maxLength={120}/></label><label>Industry<input name="industry" required maxLength={120}/></label><label>Country<input name="country" required maxLength={120}/></label><button disabled={busy}>Create company</button></form></section><section className="panel"><h2>Company directory</h2>{list.length?list.map(c=><p key={c.id}><b>{c.name}</b> · {c.industry} · {c.country}</p>):<p>No companies yet.</p>}</section></>}
 {!active&&['/brands','/products','/inventory','/agents','/audit'].includes(page)&&<p>Create a company to use this page.</p>}
 {active&&page==='/agents'&&<AgentCenter key={active.id} scope={scope} api={api}/>}
 {page==='/command'&&(active?<CommandCenter key={scope} api={api} scope={scope} companyName={active.name}/>:<p>Create or join a company to configure autonomy.</p>)}
 {page==='/notifications'&&<Notifications api={api} companies={list}/>}
 {page==='/team'&&<Team key={scope} scope={scope} api={api} onAccepted={id=>{setSelected(id);setCompanyVersion(v=>v+1);}}/>}
 {page==='/workflows'&&(active?<Workflows key={scope} scope={scope} api={api}/>:<p>Create or join a company to manage workflows.</p>)}
 {['/catalog','/crm','/inbox','/social','/advertising','/subscription'].includes(page)&&(active
  ? page==='/subscription'?<Subscription key={scope} scope={scope} api={api}/>:<Operations key={scope+page} page={page} scope={scope} api={api}/>
  : <p>Create or join a company to use this page.</p>)}
 {active&&page==='/brands'&&<><section className="panel"><h2>Add a brand</h2><form onSubmit={form(async data=>{await api(scope+'/brands','POST',Object.fromEntries(data));setDataVersion(v=>v+1);})}><label>Name<input name="name" required maxLength={120}/></label><label>Brand voice<input name="voice" required maxLength={120}/></label><button disabled={busy}>Add brand</button></form></section><section className="panel"><h2>Brand directory</h2>{brands.length?brands.map(b=><p key={b.id}><b>{b.name}</b> · {b.voice}</p>):<p>No brands yet.</p>}</section></>}
 {active&&page==='/products'&&<section className="panel"><h2>Add a product</h2>{brands.length?<form onSubmit={form(async data=>{await api(scope+'/products','POST',{...Object.fromEntries(data),price_minor:Number(data.get('price_minor')),quantity:Number(data.get('quantity'))});setDataVersion(v=>v+1);})}><label>Brand<select name="brand_id">{brands.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label><label>Product name<input name="name" required maxLength={120}/></label><label>SKU<input name="sku" required maxLength={120}/></label><label>Price in minor units<input name="price_minor" required type="number" min="0"/></label><label>Currency code<input name="currency" required pattern="[A-Z]{3}" defaultValue="USD"/></label><label>Stock<input name="quantity" required type="number" min="0"/></label><button disabled={busy}>Add product</button></form>:<p>Add a brand before creating a product.</p>}</section>}
 {active&&page==='/inventory'&&<InventoryWorkspace key={scope} scope={scope} api={api}/>}
 {active&&page==='/products'&&<section className="panel records"><h2>Product catalog</h2>{products.length?<table><thead><tr><th>Product</th><th>SKU</th><th>Stock</th><th>Price (minor units)</th></tr></thead><tbody>{products.map(p=><tr key={active.id+p.id}><th scope="row">{p.name}</th><td>{p.sku}</td><td>{p.quantity}</td><td>{p.currency+' '+p.price_minor}</td></tr>)}</tbody></table>:<p>No products yet.</p>}</section>}
 {active&&page==='/audit'&&<section className="panel"><h2>Recent company activity</h2>{audit.length?audit.map(event=><p key={event.id}>{event.action} · {new Date(event.created_at).toLocaleString()}</p>):!error&&<p>No activity found.</p>}</section>}
 </main></div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
