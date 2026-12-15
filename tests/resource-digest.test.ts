import{test}from'node:test';import assert from'node:assert/strict';import{mkdtemp,rm,readFile,writeFile}from'node:fs/promises';import{tmpdir}from'node:os';import{join}from'node:path';
import{TeamEngine}from'../src/domain/engine.ts';import{defaultPresets}from'../src/domain/preset-library.ts';import type{NativeHost,Message}from'../src/domain/types.ts';
async function fixture(t:any){
 const dir=await mkdtemp(join(tmpdir(),'team-digest-')),file=join(dir,'state.json'),owned=new Set<string>(),inbox=new Map<string,Message>(),states=new Map<string,string>(),admitted=new Set<string>();
 const host:NativeHost={owns:id=>owned.has(id),exists:async()=>true,create:async id=>{owned.add(id);},release:async id=>{owned.delete(id);},deliver:async m=>{inbox.set(m.id,structuredClone(m));return'queued';},retract:async m=>inbox.delete(m.id),probe:async m=>admitted.has(m.id)?'admitted':inbox.has(m.id)?'queued':'absent',status:id=>states.get(id)??'idle',stopOwned:async()=>{},brief:async()=>{}};
 let e=new TeamEngine(file,host);await e.load();const team=await e.create('A',dir,'Team'),b=await e.add(team.id,'B'),c=await e.add(team.id,'C');await e.pause(team.id,false);
 for(const id of [b,c])await e.subscribeResource(id,'*');
 t.after(async()=>{await e.dispose();await rm(dir,{recursive:true,force:true});});
 return{get e(){return e;},host,inbox,states,admitted,team,b,c,file,async reopen(){await e.dispose();e=new TeamEngine(file,host);await e.load();}};
}
test('many different native file writes retain every change but only one passive summary per idle recipient',async t=>{
 const f=await fixture(t);const origin=f.e.observationOrigin('A',f.team.cwd)!;
 await f.e.recordNativeBatch(Array.from({length:50},(_,i)=>({origin,caller:'A',resource:join(f.team.cwd,'file-'+i),version:'v'+i,summary:'native write',details:{}})));
 await f.e.flushDeliveries();assert.equal(f.inbox.size,0);assert.equal((await f.e.changes(f.b)).changes.length,50);
 const notices=f.e.snapshot().messages.filter(m=>m.system);assert.equal(notices.length,2);assert.ok(notices.every(m=>m.syncKey?.startsWith('resource-digest:')&&m.wakeup===false&&m.delivery==='next-step'&&m.syncTo!>m.syncFrom!));
 await f.reopen();await f.e.flushDeliveries();assert.equal(f.inbox.size,0);assert.equal(f.e.snapshot().messages.filter(m=>m.state==='queued'&&!m.cancellation).length,2);
});
test('active recipients get a debounced summary, and a later batch never mutates an already published message',async t=>{
 const f=await fixture(t);let now=Date.now();t.mock.method(Date,'now',()=>now);f.states.set(f.b,'running');
 const origin=f.e.observationOrigin('A',f.team.cwd)!;
 await f.e.recordNativeBatch(Array.from({length:5},(_,i)=>({origin,caller:'A',resource:join(f.team.cwd,'burst-'+i),version:'v1',summary:'write',details:{}})));await f.e.flushDeliveries();assert.equal(f.inbox.size,0);
 now+=1100;await f.e.flushDeliveries();const first=[...f.inbox.values()][0]!;assert.equal(first.target,f.b);assert.equal(f.inbox.size,1);const frozen=JSON.stringify(first);
 await f.e.reportChange('A','/shared/another','v1','write','native-file');await f.e.flushDeliveries();assert.equal(f.inbox.size,1);now+=1100;await f.e.flushDeliveries();assert.equal(f.inbox.size,2);assert.equal(JSON.stringify(f.inbox.get(first.id)),frozen);assert.ok([...f.inbox.values()].every(m=>m.wakeup===false));
});
test('passive summaries never delay a real task request to an idle member',async t=>{
 const f=await fixture(t);await f.e.reportChange('A','/shared/file','v1','write','native-file');const request=await f.e.send('A',f.b,'Implement a bounded task','real-task',{kind:'request'});await f.e.settle(f.b);
 assert.equal(f.inbox.size,1);assert.equal(f.inbox.get(request.id)?.kind,'request');assert.equal(f.inbox.get(request.id)?.wakeup,true);
});
test('the native pre-step boundary releases one held summary without waiting for another timer tick',async t=>{
 const f=await fixture(t);await f.e.reportChange('A','/shared/new','v1','write','native-file');f.states.set(f.b,'running');await f.e.activateResourceDigests(f.b);assert.equal(f.inbox.size,1);assert.equal([...f.inbox.values()][0]!.target,f.b);await f.e.activateResourceDigests(f.b);assert.equal(f.inbox.size,1);
});
test('legacy unread file notices compact without touching task messages, admitted history or the full ledger',async t=>{
 const f=await fixture(t);await f.e.reportChange('A','/shared/a','v1','report');await f.e.reportChange('A','/shared/b','v1','report');
 await new Promise(r=>setTimeout(r,110));await f.e.flushDeliveries();const notices=f.e.snapshot().messages.filter(m=>m.system),admitted=notices[0]!;f.inbox.delete(admitted.id);f.admitted.add(admitted.id);await f.e.receipt(admitted.id,'admitted');
 const request=await f.e.send('A',f.b,'Keep this real request','keep-request');await f.e.settle(f.b);const beforeChanges=await f.e.changes(f.b),beforeRequest=structuredClone(f.inbox.get(request.id));
 const result=await f.e.compactResourceNotices(f.team.id);assert.equal(result.compacted.length,3);assert.ok(!result.compacted.includes(admitted.id));assert.deepEqual(await f.e.changes(f.b),beforeChanges);assert.deepEqual(f.inbox.get(request.id),beforeRequest);assert.ok(f.e.snapshot().messages.some(m=>m.id===admitted.id&&m.native==='admitted'));assert.ok(f.e.snapshot().messages.filter(m=>m.syncKey?.startsWith('resource-digest:')).every(m=>m.state==='queued'&&!m.cancellation));
});
test('shutdown-retired unread legacy notices get a summary, while explicit user retractions remain retracted',async t=>{
 const f=await fixture(t);await f.e.reportChange('A','/shared/old','v1','report');const one=f.e.snapshot().messages.find(m=>m.target===f.b)!;await f.e.cancelMessage(f.team.id,one.id);await f.reopen();
 const result=await f.e.compactResourceNotices(f.team.id);assert.ok(!result.compacted.includes(one.id));assert.equal(result.compacted.length,1);await f.e.compactResourceNotices(f.team.id);assert.equal(f.e.snapshot().messages.filter(m=>m.syncKey?.startsWith('resource-digest:')).length,1);
});
test('four-member reverse workflow keeps the supervisor separate from implementation and uses native routed replies',async t=>{
 const f=await fixture(t),preset=defaultPresets().find(p=>p.id==='reverse-supervised')!;await f.e.applyPreset(f.team.id,preset.id,preset.revision,{supervisor:'A'});const team=f.e.snapshot().teams[0]!,ids=team.configuration!.bindings;
 assert.equal(team.members.filter(m=>m.active!==false).length,4);assert.deepEqual(team.members.find(m=>m.slot==='supervisor')!.targets,[ids.work]);assert.ok(!(await f.e.routePreview('A',ids.static!)).allowed);assert.ok((await f.e.routePreview(ids.work!,ids.static!)).allowed);assert.ok((await f.e.routePreview(ids.static!,ids.dynamic!)).allowed);
 const request=await f.e.send('A',ids.work!,'Implement and return evidence','supervisor-task',{kind:'request'});await f.e.settle(ids.work!);const reply=await f.e.send(ids.work!,'A','Implemented and validated','worker-result',{kind:'reply',replyTo:request.id});await f.e.settle('A');assert.equal(reply.replyTo,request.id);assert.equal(f.inbox.get(reply.id)?.target,'A');assert.equal(f.inbox.get(request.id)?.target,ids.work);
});
test('renaming an applied preset preserves its epoch, roles, bindings, layout, pause state and pending messages',async t=>{
 const f=await fixture(t);await f.e.applyPreset(f.team.id,'reverse-analysis',1,{lead:'A'});await f.e.reportChange('A','/shared/rename','v1','write','native-file');const before=f.e.snapshot().teams[0]!,messages=f.e.snapshot().messages;
 await f.e.renamePresetDisplay(f.team.id,'reverse-analysis','逆向工作流','Straightforward display name',before.configuration!.contextRevision);const after=f.e.snapshot().teams[0]!;assert.equal(after.epoch,before.epoch);for(const key of ['members','dock','order','sizes','graph','paused'] as const)assert.deepEqual(after[key],before[key]);assert.deepEqual(after.configuration!.bindings,before.configuration!.bindings);assert.deepEqual(f.e.snapshot().messages,messages);assert.equal(after.configuration!.preset.name,'逆向工作流');await assert.rejects(f.e.renamePresetDisplay(f.team.id,'reverse-analysis','Other','',before.configuration!.contextRevision),/配置已变化/);
});
test('a long native step retains its own recipient batch across delivery ticks, independent steps stay separate',async t=>{
 const f=await fixture(t);let now=Date.now();t.mock.method(Date,'now',()=>now);
 f.states.set(f.b,'running');const batchId='session-step-5',release=f.e.holdSyncBatch('A',batchId);
 const write=async(name:string,id:string,batch:string)=>{const resource=join(f.team.cwd,name),origin={...f.e.observationOrigin('A',resource)!,id,batchId:batch,actorSessionId:'A'};
  await f.e.recordNativeBatch([{caller:'A',resource,version:'v1',summary:'write',origin,details:{operation:'create'}}]);};
 await write('one','invocation-1',batchId);now+=9000;await f.e.activateResourceDigests(f.b);assert.equal(f.inbox.size,0);
 await write('two','invocation-2',batchId);release();await f.e.activateResourceDigests(f.b);
 const first=[...f.inbox.values()][0]!;assert.equal(first.syncSummary?.recordIds.length,2);
 await write('three','invocation-3','session-step-6');await f.e.activateResourceDigests(f.b);
 assert.deepEqual([...f.inbox.values()].map(m=>m.syncSummary?.recordIds.length),[2,1]);assert.equal((await f.e.changes(f.b)).changes.length,3);
});
