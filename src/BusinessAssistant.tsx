import {useEffect,useState,type FormEvent} from 'react';

type Api=<T>(path:string,method?:string,body?:object)=>Promise<T>;
type Answer={title:string;message?:string;rows:Record<string,string|number|null>[];source:string|null;
 retrievedAt:string;language:string;mode:'lookup'|'model';limited:boolean};
type Turn={question:string;answer?:Answer;error?:string};
const suggestions=['Mere paas kitne products hain?','Which products are low in stock?','Laptop ka current stock kitna hai?',
 'Show me the last 7 days of stock movements.','Which products need reordering?','Inventory Manager ne last kya kaam kiya?','Show pending approvals.'];
const column=(key:string)=>key.replaceAll('_',' ');
const cell=(key:string,value:string|number|null)=>value===null?'—':key.endsWith('_at')?new Date(value).toLocaleString():String(value);

export function BusinessAssistant({api,scope,companyName}:{api:Api;scope:string;companyName:string}){
 const [question,setQuestion]=useState('');
 const [turns,setTurns]=useState<Turn[]>([]);
 const [busy,setBusy]=useState(false);
 const [mode,setMode]=useState<'lookup'|'model'>('lookup');
 const [config,setConfig]=useState<{modelConfigured:boolean;modelEnabled:boolean}>();
 const [configError,setConfigError]=useState('');
 const path=scope+'/assistant';
 useEffect(()=>{
  let current=true;
  api<NonNullable<typeof config>>(path).then(result=>{if(current)setConfig(result);})
   .catch(()=>{if(current)setConfigError('Model status is temporarily unavailable.');});
  return()=>{current=false;};
 },[api,path]);
 async function ask(event:FormEvent){
  event.preventDefault();
  const text=question.trim();
  if(!text||busy)return;
  setQuestion('');
  setBusy(true);
  setTurns(items=>[...items.slice(-19),{question:text}]);
  let turn:Turn;
  try {turn={question:text,answer:await api<Answer>(path,'POST',{question:text,mode})};}
  catch(error){turn={question:text,error:error instanceof Error?error.message:'Unable to load the answer.'};}
  finally {setBusy(false);}
  setTurns(items=>[...items.slice(0,-1),turn]);
 }
 return <details className="panel business-assistant" open>
  <summary><h2>Business Assistant</h2><span className="badge neutral">Read-only</span></summary>
  <p className="muted">Company · {companyName}</p>
  <p className="muted">{configError||(config?.modelEnabled?'OpenAI interpretation available.':config?.modelConfigured?'OpenAI interpretation is disabled.':config?'OpenAI is not configured. Company-data lookup is available.':'Checking model configuration…')}</p>
  <div className="assistant-thread" role="log" aria-label="Assistant conversation" aria-live="polite">
   {!turns.length&&<p className="muted">Ask about your catalog, inventory, agents, workflows, or approvals.</p>}
   {turns.map((turn,index)=><article key={index}>
    <p className="assistant-question" dir="auto">{turn.question}</p>
    {turn.error&&<p role="alert" className="error">{turn.error}</p>}
    {turn.answer&&<section className="assistant-answer">
     <h3 dir="auto">{turn.answer.title}</h3>
     {turn.answer.message&&<p dir="auto">{turn.answer.message}</p>}
     {turn.answer.rows.length>0&&<div className="assistant-table"><table aria-label={turn.answer.title}><thead><tr>
      {Object.keys(turn.answer.rows[0]).map(key=><th key={key} scope="col">{column(key)}</th>)}</tr></thead>
      <tbody>{turn.answer.rows.map((row,i)=><tr key={i}>{Object.entries(row).map(([key,value])=><td key={key}>{cell(key,value)}</td>)}</tr>)}</tbody></table></div>}
     {turn.answer.limited&&<p>Showing up to 20 records.</p>}
     <small>{turn.answer.mode==='model'?'OpenAI interpretation':'Company-data lookup'}
      {turn.answer.source&&' · '+turn.answer.source+' · Retrieved '+new Date(turn.answer.retrievedAt).toLocaleString()}</small>
    </section>}
   </article>)}
   {busy&&<p role="status">Looking up company records…</p>}
  </div>
  <div className="assistant-suggestions" aria-label="Suggested questions">
   {suggestions.map(text=><button type="button" key={text} disabled={busy} onClick={()=>setQuestion(text)}>{text}</button>)}
  </div>
  <form onSubmit={ask} className="assistant-compose">
   <label>Question<input value={question} onChange={event=>setQuestion(event.target.value)} maxLength={500} dir="auto" placeholder="Ask about this company"/></label>
   {config?.modelEnabled&&<label>Interpretation<select value={mode} onChange={event=>setMode(event.target.value==='model'?'model':'lookup')} disabled={busy}><option value="lookup">Company-data lookup</option><option value="model">OpenAI</option></select></label>}
   <button disabled={busy||!question.trim()}>Ask</button>
  </form>
 </details>;
}
