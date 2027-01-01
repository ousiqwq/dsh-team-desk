import {createReadStream} from 'node:fs';
import {glob,realpath,writeFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {createZstdDecompress} from 'node:zlib';
import {pipeline} from 'node:stream/promises';

type Row={type:string;seq:number;time:number;data:Record<string,unknown>};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
function verifiedEnvelope(session:string,data:Row['data']){
 const {source,id,content}=data;
 if(!object(source)||source.kind!=='agent-message'||typeof source.senderSessionId!=='string'||
    typeof id!=='string'||!id.startsWith('team-desk:')||!Array.isArray(content))return false;
 const first=content[0];
 if(!object(first)||typeof first.text!=='string')return false;
 const meta=/^\[Team Desk [^{]+ (\{.*\})\]$/.exec(first.text.split('\n',1)[0]??'');
 if(!meta)return false;
 try{
   const info=JSON.parse(meta[1]!);
   return info.target===session&&info.sender===source.senderSessionId&&typeof info.id==='string'&&
     !!info.id&&'team-desk:'+info.id===id;
 }catch{return false;}
}

/** Read explicitly supplied, trusted, offline backups only. No session text in the output. */
export async function inventory(root:string,output:string){
 if(!root||!output)throw Error('Expected --inventory <backup/sessions> <new-citations.json>');
 const base=await realpath(root),entries=new Set<string>();
 let sessions=0,affected=0;
 for await(const rel of glob('*/*/session.v4.jsonl.zstd',{cwd:base})){
   const file=join(base,rel);
   if(await realpath(file)!==file)throw Error('Expected a non-symlink backup');
   const candidates=new Map<number,Row>();
   let session:string|undefined,found=false;
   await pipeline(createReadStream(file),createZstdDecompress(),async stream=>{
     for await(const line of createInterface({input:stream,crlfDelay:Infinity})){
       if(!session){
         const header=JSON.parse(line);
         if(!object(header)||typeof header.id!=='string'||!header.id)throw Error('Missing session header');
         session=header.id;continue;
       }
       if(!line.includes('user/message')&&!line.includes('session/title'))continue;
       const row:Row=JSON.parse(line);
       if(!Number.isSafeInteger(row.seq)||row.seq<0||!object(row.data))continue;
       if(row.type==='user/message'&&verifiedEnvelope(session,row.data))candidates.set(row.seq,row);
       if(!['session/title','session/title-llm-request'].includes(row.type)||!Array.isArray(row.data.messageSeqs))continue;
       for(const seq of row.data.messageSeqs){
         const input=candidates.get(seq);
         if(!input||input.seq>=row.seq)continue;
         const key=JSON.stringify([session,row.type,row.seq,row.time,row.data,input.seq,input.time,input.data]);
         entries.add(createHash('sha256').update(key).digest('hex'));found=true;
       }
     }
   });
   if(!session)throw Error('Empty session backup');
   sessions++;
   if(found)affected++;
 }
 if(!sessions)throw Error('No historical session files found');
 await writeFile(output,JSON.stringify({version:1,sessions,affected,entries:[...entries].sort()})+'\n',{flag:'wx',mode:0o600});
 return {sessions,affected,citations:entries.size};
}
