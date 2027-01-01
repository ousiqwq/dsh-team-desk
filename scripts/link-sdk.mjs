// Link locked development dependencies from the matching SDK when available.
import {readFile,readdir,mkdir,symlink,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
const root=resolve(process.argv[2]??process.env.DSH_RUNTIME??'operations/runtime'),replace=process.argv.includes('--replace'),entries=new Map();
async function manifest(dir){try{return JSON.parse(await readFile(join(dir,'package.json'),'utf8'));}catch(e){if(e.code==='ENOENT')return;throw e;}}
async function add(dir){const p=await manifest(dir);if(p?.name?.startsWith('@deepseek-ai/'))entries.set(p.name.slice(13),{dir,p});}
const repo=await manifest(join(root,'apps/cli'));
if(repo){
 for(const group of await readdir(join(root,'packages'),{withFileTypes:true}))if(group.isDirectory())for(const child of await readdir(join(root,'packages',group.name),{withFileTypes:true}))if(child.isDirectory())await add(join(root,'packages',group.name,child.name));
 for(const group of ['vendor','apps'])for(const child of await readdir(join(root,group),{withFileTypes:true}))if(child.isDirectory())await add(join(root,group,child.name));
}else{
 for(const child of await readdir(join(root,'node_modules/@deepseek-ai')))await add(join(root,'node_modules/@deepseek-ai',child));await add(root);
}
const stable=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
const version=stable.devDependencies['@deepseek-ai/dsh-agent'];
const sdk=entries.get('dsh');
if(sdk?.p.version!==version)throw Error('Expected DSH '+version);
const links=[];
for(const [name,expected] of Object.entries(stable.devDependencies).filter(([name])=>name.startsWith('@deepseek-ai/'))){
 const target=resolve('node_modules',name),installed=await manifest(target),entry=entries.get(name.slice(13));
 if(installed?.version===expected&&(!replace||!entry))continue;
 if(!entry||entry.p.version!==expected)throw Error('Missing '+name+'@'+expected+'; run npm ci first');
 if(installed&&!replace)throw Error('Version mismatch for '+name+'; use npm ci or --replace');
 if(entry.dir!==target)links.push({target,source:entry.dir});
}
await mkdir('node_modules/@deepseek-ai',{recursive:true});
for(const {target,source} of links){
 if(replace)await rm(target,{recursive:true,force:true});
 await symlink(source,target);
}
const linked=links.length;
console.log('Linked '+linked+' SDK packages from DSH '+sdk.p.version);
