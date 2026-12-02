import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';

async function extract(bytes:Uint8Array,type:'pdf'|'docx') {
 if(type==='docx') {
  if(bytes[0]!==0x50||bytes[1]!==0x4b) throw new Error('Invalid Word file');
  return (await mammoth.extractRawText({buffer:Buffer.from(bytes)})).value;
 }
 if(Buffer.from(bytes.subarray(0,5)).toString()!=='%PDF-') throw new Error('Invalid PDF file');
 const parser=new PDFParse({data:bytes,isEvalSupported:false,stopAtErrors:true});
 try {
  const info=await parser.getInfo();
  if(info.total>75) return null;
  const result=await parser.getText({pageJoiner:''});
  return result.pages.map(page=>page.text.trim()).filter(Boolean).join('\n\n');
 } finally {await parser.destroy();}
}
process.once('message',async (input:{bytes:Uint8Array;type:'pdf'|'docx'})=>{
 let result;
 try {
  const text=(await extract(input.bytes,input.type))?.replaceAll('\0','').trim();
  result=text===undefined||text.length>20000
   ? {error:'Document exceeds the 75-page or 20,000-character extraction limit'}
   : !text?{error:'Document contains no extractable text'}:{text};
 } catch {result={error:'Document is corrupt, encrypted, or unsupported'};}
 process.send?.(result,()=>process.disconnect?.());
});
