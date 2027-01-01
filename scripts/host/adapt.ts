export {inventory} from './inventory.ts';
import {createHash,randomUUID} from 'node:crypto';
import {readFile,writeFile,rename,rm,realpath,lstat,chmod} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {bundles,type Bundle} from './bundles.ts';

// Set at build time. No reads from paths controlled by the destination host.
declare const TITLE_VERIFIER:string;
const version='0.4.1-alpha.1';
const reviewer='dsh-experimental-auto-review/lib/index.js';
const reader='dsh-session-format-v3-to-v4/lib/index.js';
const generator='dsh-session-title/lib/index.js';
const mark='const tdFrozen=new Set(';
export const targets=bundles.map(b=>b.path);
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');

export function parseCitations(text:string):string[]{
  const parsed:unknown=JSON.parse(text);
  if(!parsed || typeof parsed!=='object' || !('version' in parsed) || parsed.version!==1 ||
      !('entries' in parsed) || !Array.isArray(parsed.entries) ||
      !parsed.entries.every(x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)))throw Error('Invalid title citations');
  return [...new Set<string>(parsed.entries)].sort();
}

function prefix(path:string,entries:readonly string[]){
  if(path===generator)return TITLE_VERIFIER;
  if(path!==reader)return '';
  // A fork can only inherit a title whose cited input is in that same prefix.
  return TITLE_VERIFIER+'\nimport {createHash as tdHash} from "node:crypto";\n'+mark+JSON.stringify(entries)+');\n'
    +'function tdArchivedTitle(s,t,m){return m.data.source.kind==="agent-message" && tdFrozen.has(tdHash("sha256").update(JSON.stringify([s,t.type,t.seq,t.time,t.data,m.seq,m.time,m.data])).digest("hex"));}\n'
    +'function tdAcceptTitleSource(sessionId,cut,event,source){let target=sessionId;\n'
    +'  if(event.seq<cut&&source.seq<cut){const line=source.data.content?.[0]?.text?.split("\\n",1)[0];const match=/^\\[Team Desk [^{]+ (\\{.*\\})\\]$/.exec(line??"");if(match){try{target=JSON.parse(match[1]).target;}catch{return false;}}}\n'
    +'  return tdArchivedTitle(target,event,source)||!!tdVerifiedTask(source,target); }\n';
}

function transform(bundle:Bundle,source:string,reverse=false){
  for(const [old,next,count=1] of reverse?[...bundle.edits].reverse():bundle.edits){
    const parts=source.split(reverse?next:old);
    if(parts.length!==count+1)throw Error('Unexpected anchor count in '+bundle.path+' at '+old.slice(0,65));
    source=parts.join(reverse?old:next);
  }
  return source;
}

function original(bundle:Bundle,current:string,entries:Set<string>){
  if(hash(current)===bundle.sha256)return current;
  let citations:string[]=[];
  if(bundle.path===reader){
    const list=/^const tdFrozen=new Set\((\[[^\n]*\])\);$/m.exec(current);
    if(!list)throw Error('Unrecognized title reader');
    citations=parseCitations('{"version":1,"entries":'+list[1]+'}');
    for(const e of citations)entries.add(e);
  }
  const header=prefix(bundle.path,citations);
  if(!current.startsWith(header))throw Error('Unrecognized verifier in '+bundle.path);
  const clean=transform(bundle,current.slice(header.length),true);
  if(hash(clean)!==bundle.sha256||header+transform(bundle,clean)!==current)
    throw Error('Unsupported or modified bundle '+bundle.path);
  return clean;
}

async function optional(file:string){
  try{return await readFile(file,'utf8');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
}
async function checkFile(file:string){
  const info=await lstat(file);
  if(!info.isFile()||await realpath(file)!==file)throw Error('Expected regular file below host: '+file);
  return info.mode&0o777;
}
async function replace(file:string,expected:string|undefined,content:string,mode:number){
  const temp=file+'.'+randomUUID()+'.tmp';
  try{
    await writeFile(temp,content,{flag:'wx',mode});
    await chmod(temp,mode);
    if(await optional(file)!==expected)throw Error('Host changed during adaptation: '+file);
    await rename(temp,file);
  }finally{await rm(temp,{force:true});}
}
export async function adapt(root:string,mode='--check',inventory?:string){
  if(!root||!['--apply','--check','--restore','--native-auto','--check-native-auto','--reader-only'].includes(mode))throw Error('Expected HOST [--check|--apply|--restore|--native-auto|--check-native-auto|--reader-only] [title-citations.json]');
  const checking=mode.startsWith('--check');
  const nativeAuto=mode.endsWith('-native-auto');
  const keepOfficial=(path:string)=>mode==='--restore'||(nativeAuto&&path===reviewer)||(mode==='--reader-only'&&path!==reader);
  const host=await realpath(resolve(root)),base=join(host,'node_modules/@deepseek-ai');
  const saved=join(host,'.team-desk-title-citations.json'),previous=await optional(saved);
  const entries=new Set<string>();
  if(previous!==undefined)await checkFile(saved);
  for(const raw of [previous,inventory?await readFile(inventory,'utf8'):undefined]){
    if(raw!==undefined)for(const entry of parseCitations(raw))entries.add(entry);
  }
  for(const name of ['dsh',...targets.map(path=>path.split('/')[0]!)]){
    const manifest=join(base,name,'package.json');
    await checkFile(manifest);
    const meta=JSON.parse(await readFile(manifest,'utf8'));
    if(meta.name!=='@deepseek-ai/'+name||meta.version!==version)throw Error('Expected '+name+'@'+version);
  }
  const rows=[];
  for(const bundle of bundles){
    const file=join(base,bundle.path),permissions=await checkFile(file),before=await readFile(file,'utf8');
    const clean=original(bundle,before,entries);
    const after=keepOfficial(bundle.path)?clean:prefix(bundle.path,[...entries].sort())+transform(bundle,clean);
    rows.push({file,bundle,before,after,permissions});
  }
  const changes=rows.filter(row=>row.before!==row.after);
  if(!checking){
    // Preserve the previous verified inventory through rollback. It carries no message text.
    const serialized=JSON.stringify({version:1,entries:[...entries].sort()})+'\n';
    if(entries.size&&serialized!==previous)await replace(saved,previous,serialized,0o600);
    const written:typeof rows=[];
    try{
      for(const row of changes){
        await replace(row.file,row.before,row.after,row.permissions);
        written.push(row);
      }
      for(const row of rows)if(await readFile(row.file,'utf8')!==row.after)throw Error('Post-check failed: '+row.file);
    }catch(error){
      const errors=[error];
      for(const row of written.reverse()){
        try{await replace(row.file,row.after,row.before,row.permissions);}catch(e){errors.push(e);}
      }
      if(errors.length>1)throw new AggregateError(errors,'Concurrent host edit during rollback. Verify before restart.');
      throw error;
    }
  }
  return rows.map(row=>({
    name:row.bundle.path,status:!row.bundle.edits.length?'native':checking&&changes.includes(row)?'pending':keepOfficial(row.bundle.path)?'official':'active',
    changed:!checking&&changes.includes(row),official:row.bundle.sha256,before:hash(row.before),after:hash(row.after),
  }));
}
