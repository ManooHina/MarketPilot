import {useEffect,useState} from 'react';

type Api=<T>(path:string,method?:string,body?:object)=>Promise<T>;
type Notice={id:string;company_id:string;kind:'followup'|'customer_reply';title:string;created_at:string;read_at:string|null};
export function Notifications({api,companies}:{api:Api;companies:{id:string;name:string}[]}) {
 const [rows,setRows]=useState<Notice[]>();
 const [error,setError]=useState('');
 const [version,reload]=useState(0);
 useEffect(()=>{
  let active=true;
  let timer:ReturnType<typeof setTimeout>;
  async function load(){
   try {const data=await api<Notice[]>('/notifications');if(active){setRows(data);setError('');}}
   catch(e){if(active)setError((e as Error).message);}
   finally {if(active)timer=setTimeout(()=>void load(),15000);}
  }
  void load();return()=>{active=false;clearTimeout(timer);};
 },[api,version]);
 return <section className="panel">
 {error&&<p role="alert" className="error">{error}</p>}
 {!rows&&!error&&<p>Loading notifications…</p>}
 {rows?.length===0&&<p>No notifications yet.</p>}
 {rows?.map(row=><article key={row.company_id+row.id}>
 <h2>{row.kind==='followup'?'Follow-up due':'Customer reply'} · {row.title}</h2>
 <p>{companies.find(company=>company.id===row.company_id)?.name} · {new Date(row.created_at).toLocaleString()}</p>
 {!row.read_at&&<button className="secondary" onClick={()=>{
  void api('/companies/'+row.company_id+'/notifications/'+row.id,'PUT',{}).then(()=>reload(v=>v+1)).catch(e=>setError(e.message));
 }}>Mark as read</button>}</article>)}
 </section>;
}
