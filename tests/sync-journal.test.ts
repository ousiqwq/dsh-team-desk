import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm,readdir,readFile,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {SyncJournal} from '../src/adapter/sync-journal.ts';import type {TeamEngine} from '../src/domain/engine.ts';
const item={caller:'A',resource:'/x',version:'v1',summary:'observed',details:{diff:'-old\n+new'}};
async function fixture(t:any){const dir=await mkdtemp(join(tmpdir(),'team-sync-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;}
test('failed native synchronization is durable and replays after recovery',async t=>{
 const dir=await fixture(t);let fail=true,count=0,issue='';const host={reportChange:async()=>{if(fail)throw Error('disk full');count++;},observationOrigin:()=>({teamId:'T',epoch:'E',observedAt:1}),membership:()=>({}),observedChangeExists:async()=>false,syncFailure:(e:unknown)=>issue=String(e),syncRecovered:()=>issue=''};
 const journal=new SyncJournal(dir,host as unknown as TeamEngine);await assert.rejects(journal.record(item),/disk full/);assert.equal((await readdir(dir)).length,1);
 await journal.replay();assert.match(issue,/disk full/);fail=false;await journal.replay();assert.equal(count,1);assert.equal((await readdir(dir)).length,0);assert.equal(issue,'');await journal.drain();
});
test('periodic recovery never races an in-flight native observation',async t=>{
 const dir=await fixture(t);let release!:()=>void,enter!:()=>void,count=0;const entered=new Promise<void>(r=>enter=r),block=new Promise<void>(r=>release=r);
 const journal=new SyncJournal(dir,{reportChange:async()=>{count++;enter();await block;},observationOrigin:()=>({teamId:'T',epoch:'E',observedAt:1}),membership:()=>({}),observedChangeExists:async()=>false,syncFailure:()=>assert.fail('spurious sync error'),syncRecovered:()=>{}} as unknown as TeamEngine);
 const recording=journal.record(item);await entered;await journal.replay();assert.equal(count,1);release();await recording;await journal.drain();assert.equal((await readdir(dir)).length,0);
});
test('orphaned and malformed sync observations remain available for inspection',async t=>{
 const dir=await fixture(t);let issue='';const host={reportChange:async()=>{throw Error('temporarily failed');},observationOrigin:()=>undefined,membership:()=>undefined,syncFailure:(e:unknown)=>issue=String(e),syncRecovered:()=>{}};
 const journal=new SyncJournal(dir,host as unknown as TeamEngine);await journal.record(item).catch(()=>{});const name=(await readdir(dir))[0]!;const bytes=await readFile(join(dir,name));await journal.replay();assert.match(issue,/detached/);assert.ok(bytes.equals(await readFile(join(dir,name))));await writeFile(join(dir,name),'!malformed');await journal.replay();assert.equal(await readFile(join(dir,name),'utf8'),'!malformed');await journal.drain();
});
test('native log evidence recovers a crash after mutation, while unknown results remain diagnostic',async t=>{
 const dir=await fixture(t),origin={teamId:'T',epoch:'E',observedAt:1,actorSessionId:'CHILD'},writes:unknown[]=[];
 const engine={reportChange:async(...args:unknown[])=>{writes.push(args);},observedChangeExists:async()=>false,syncFailure:()=>{},syncRecovered:()=>{}} as unknown as TeamEngine;
 const first=new SyncJournal(dir,engine);const id=await first.begin('A',origin,'call','apply_patch');first.releaseAttempt(id);await first.drain();
 const recovered=new SyncJournal(dir,engine,async intent=>({kind:'changed',items:[{...item,caller:intent.caller,origin:intent.origin}]}));
 await recovered.replay();assert.equal(writes.length,1);assert.deepEqual(await readdir(dir),[]);
 const unknown=await recovered.begin('A',origin,'missing','apply_patch');recovered.releaseAttempt(unknown);await recovered.drain();
 const last=new SyncJournal(dir,engine,async()=>({kind:'unknown'}));await last.replay();assert.ok((await readdir(dir)).includes(unknown));await last.drain();
});
test('recovery cannot move native evidence to a different team or epoch',async t=>{
 const dir=await fixture(t),origin={teamId:'T',epoch:'E',observedAt:1};let writes=0;
 const engine={reportChange:async()=>{writes++;},observedChangeExists:async()=>false,syncFailure:()=>{},syncRecovered:()=>{}} as unknown as TeamEngine;
 const j=new SyncJournal(dir,engine,async()=>({kind:'changed',items:[{...item,origin:{...origin,teamId:'FOREIGN'}}]}));
 const id=await j.begin('A',origin,'call');j.releaseAttempt(id);await j.replay();assert.equal(writes,0);assert.ok((await readdir(dir)).includes(id));await j.drain();
});
test('known partial batch effects are recorded but the remaining native intent stays diagnostic',async t=>{
 const dir=await fixture(t),origin={id:'partial',teamId:'T',epoch:'E',observedAt:1};let writes=0;const engine={recordNativeBatch:async(items:unknown[])=>{writes+=items.length;},observedChangeExists:async()=>writes>0,syncFailure:()=>{},syncRecovered:()=>{}} as unknown as TeamEngine;
 const journal=new SyncJournal(dir,engine,async()=>({kind:'changed',complete:false,items:[{...item,origin}]}));const id=await journal.begin('A',origin,'batch','apply_patch');journal.releaseAttempt(id);await journal.replay();await journal.replay();assert.equal(writes,1);assert.ok((await readdir(dir)).includes(id));await journal.drain();
});
test('manual recovery processes only the selected team and leaves records without provenance for global maintenance',async t=>{
 const dir=await fixture(t),seen:string[]=[];
 const engine={reportChange:async()=>{},observedChangeExists:async()=>false,syncFailure:()=>{},syncRecovered:()=>{}} as unknown as TeamEngine;
 const journal=new SyncJournal(dir,engine,async intent=>{seen.push(intent.origin.teamId);return {kind:'unchanged',evidence:'native log'};});
 for(const teamId of ['A','B']){const id=await journal.begin(teamId,{teamId,epoch:'E',observedAt:1},'call');journal.releaseAttempt(id);}
 await journal.replay('A');assert.deepEqual(seen,['A']);assert.deepEqual((await journal.inspect()).map(r=>r.origin.teamId),['B']);
 await journal.replay();assert.deepEqual(seen,['A','B']);await journal.drain();
});
