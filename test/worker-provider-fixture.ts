const fetchOriginal=globalThis.fetch;
globalThis.fetch=async (url,options)=>{
 if(typeof url!=='string'||!url.startsWith('https://api.openai.com/v1/'))return fetchOriginal(url,options);
 const request=JSON.parse(String(options?.body));
 if(url.endsWith('/embeddings'))return Response.json({
  data:request.input.map((_:string,index:number)=>({index,embedding:[1,...Array(255).fill(0)]})),
  usage:{total_tokens:2},
 });
 const text=request.text?.format?.name==='supervisor_plan'
  ? JSON.stringify({action:null,steps:[{agent:'inventory',task:'Review stock',dependencies:[]}]})
  : 'Draft from restarted fixture process';
 return Response.json({status:'completed',output:[{type:'message',content:[
  {type:'output_text',text},
 ]}],usage:{total_tokens:14}});
};
