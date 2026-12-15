// Prepare the existing, checksum-validated adapters on a private copy first.
// Only the nine changed runtime bundles are ever written to the real host.
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const ui=['agent-preset','attachment','conversation','sidebar-right','workspace'];
export const targets=[
  ...ui.map(name=>'dsh-client-ui-'+name+'/lib/client.js'),
  ...['workspace','session-format-v3-to-v4','session-title','experimental-auto-review'].map(name=>'dsh-'+name+'/lib/index.js')
];
const reader='dsh-session-format-v3-to-v4/lib/index.js';
const packages='node_modules/@deepseek-ai';
const commands=['--check','--apply','--restore'];
const read=file=>readFile(file,'utf8');

async function optional(path) {
  try{return await read(path);}catch(e){if(e.code!=='ENOENT')throw e;}
}
async function replace(file,expected,content,mode){
  const temp=file+'.'+randomUUID()+'.tmp';
  try{
    await writeFile(temp,content,{flag:'wx',mode});
    if(await optional(file)!==expected)throw Error('Host changed during adaptation: '+file);
    await rename(temp,file);
  }finally{await rm(temp,{force:true});}
}

async function plan(root,stage,mode,inventory){
  const base=join(root,packages),copy=join(stage,packages);
  const rows=[];
  for(const name of ['dsh','dsh-agent-loop',...targets.map(x=>x.split('/')[0])]){
    await mkdir(join(copy,name,'lib'),{recursive:true});
    await copyFile(join(base,name,'package.json'),join(copy,name,'package.json'));
  }
  // The legacy UI adapter also verifies the original, unmodified agent loop.
  for(const name of [...targets,'dsh-agent-loop/lib/index.js']){
    const file=join(base,name),before=await read(file);
    await writeFile(join(copy,name),before);
    if(name!== 'dsh-agent-loop/lib/index.js')rows.push({file,name,before,mode:(await stat(file)).mode});
  }
  const saved=join(root,'.team-desk-title-citations.json');
  const previous=await optional(saved);
  const installed=rows.find(x=>x.name===reader).before.match(/const tdFrozen=new Set\((\[[^\n]*\])\);/);
  const entries=new Set(installed?JSON.parse(installed[1]):[]);
  for(const raw of [previous, inventory?await read(inventory):undefined]){
    if(raw===undefined)continue;
    const data=JSON.parse(raw);
    if(data.version!==1||!Array.isArray(data.entries)||!data.entries.every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)))throw Error('Invalid title citations');
    for(const x of data.entries)entries.add(x);
  }
  const manifest=join(stage,'citations.json');
  const serialized=JSON.stringify({version:1,entries:[...entries]})+'\n';
  await writeFile(manifest,serialized,{mode:0o600});
  const run=(name,...args)=>execFileSync(process.execPath,[join(import.meta.dirname,name+'.mjs'),...args],{stdio:['ignore','pipe','pipe']});
  const action=mode==='--restore'?'--restore':'--apply';
  run('alpha-shared-header',stage,action);
  run('alpha-legacy-titles',action,stage,manifest);
  run('team-mail-review',action,stage);
  for(const row of rows)row.after=await read(join(copy,row.name));
  return {rows,save:async()=>{
    // A subsequent re-apply must not lose archived title references.
    if(mode==='--restore'&&entries.size&&serialized!==previous)await replace(saved,previous,serialized,0o600);
  }};
}

export async function adapt(root,mode='--check',inventory){
  if(!root||!commands.includes(mode))throw Error('Expected HOST [--check|--apply|--restore] [title-citations.json]');
  root=resolve(root);
  const stage=await mkdtemp(join(tmpdir(),'team-desk-adapt-'));
  try{
    const {rows,save}=await plan(root,stage,mode,inventory);
    const changes=rows.filter(r=>r.before!==r.after);
    if(mode!=='--check'&&changes.length){
      await save();
      const written=[];
      try{
        for(const row of changes){
          await replace(row.file,row.before,row.after,row.mode);
          written.push(row);
        }
        for(const row of rows)if(await read(row.file)!==row.after)throw Error('Post-check failed: '+row.name);
      }catch(cause){
        const errors=[cause];
        for(const row of written.reverse()){
          try{await replace(row.file,row.after,row.before,row.mode);}catch(error){errors.push(error);}
        }
        if(errors.length>1)throw new AggregateError(errors,'Host changed externally during rollback. Verify files before restarting.');
        throw cause;
      }
    }
    return rows.map(r=>({name:r.name,status:mode==='--restore'?'official':mode==='--check'&&changes.includes(r)?'pending':'active',changed:mode!=='--check'&&changes.includes(r)}));
  }finally{await rm(stage,{recursive:true,force:true});}
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{
    const result=await adapt(...process.argv.slice(2));
    for(const row of result)console.log(row.status,row.name);
    if(result.some(row=>row.status==='pending'))process.exitCode=2;
  }catch(error){
    console.error(error.stderr?.toString().trim()||error.message);
    process.exitCode=1;
  }
}
