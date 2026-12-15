import {blankPreset} from '../src/domain/preset-library.ts';
import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,mkdir} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {TeamEngine} from '../src/domain/engine.ts';import {textChange} from '../src/domain/ledger.ts';
import type {NativeHost,Message} from '../src/domain/types.ts';
async function setup(t:{after(fn:()=>Promise<void>):void}){
 const dir=await mkdtemp(join(tmpdir(),'team-reliable-')),file=join(dir,'state.json'),owned=new Set<string>(),inbox=new Map<string,Message>(),admitted=new Set<string>();
 const host:NativeHost={owns:id=>owned.has(id),exists:async()=>true,create:async id=>{owned.add(id);},release:async id=>{owned.delete(id);},deliver:async m=>{inbox.set(m.id,m);return 'queued';},retract:async m=>inbox.delete(m.id),probe:async m=>admitted.has(m.id)?'admitted':inbox.has(m.id)?'queued':'absent',status:()=> 'idle',stopOwned:async()=>{},brief:async()=>{}};
 const e=new TeamEngine(file,host);await e.load();const team=await e.create('A',dir,'Team'),b=await e.add(team.id,'B'),c=await e.add(team.id,'C');await e.pause(team.id,false);
 t.after(async()=>{await e.dispose();await rm(dir,{recursive:true,force:true});});return {e,host,dir,file,team,b,c,inbox,admitted};
}
test('send returns a durable ID while target loading remains blocked; another recipient continues',async t=>{
 const f=await setup(t);let release!:()=>void;const block=new Promise<void>(r=>release=r);f.host.deliver=async m=>{if(m.target===f.b)await block;f.inbox.set(m.id,m);};
 try{const message=await Promise.race([f.e.send('A',f.b,'slow','one'),new Promise<never>((_,r)=>setTimeout(()=>r(Error('publication blocked')),500))]);
 assert.equal(message.state,'queued');assert.ok(JSON.parse(await readFile(f.file,'utf8')).messages.some((m:Message)=>m.id===message.id));
 const fast=await f.e.send('A',f.c,'fast','two');await f.e.settle(f.c);assert.ok(f.inbox.has(fast.id));
 }finally{release();await f.e.settle(f.b);}
});
test('kernel writer lock rejects a live second writer and releases on disposal',async t=>{
 const f=await setup(t),other=new TeamEngine(f.file,f.host);await assert.rejects(other.load(),/WRITER_BUSY/);await f.e.dispose();await other.load();assert.equal(other.snapshot().version,6);await other.dispose();
});
test('wait for a request ignores own publication and unrelated incoming messages; reply before/after wait works',async t=>{
 const f=await setup(t),request=await f.e.send('A',f.b,'question','q');await f.e.settle(f.b);
 const waiting=f.e.waitFor('A',1000,{requestId:request.id});let resolved=false;void waiting.then(()=>resolved=true);
 await f.e.send(f.c,'A','unrelated','other');await f.e.settle('A');assert.equal(resolved,false);
 const reply=await f.e.send(f.b,'A','answer','r',{kind:'reply',replyTo:request.id});const result=await waiting;assert.equal(result.reason,'matched');assert.deepEqual(result.messages.map(m=>m.id),[reply.id]);assert.equal((await f.e.waitFor('A',0,{requestId:request.id})).reason,'matched');
});
test('waiting resolves explicitly on pause, cancellation and changed epoch',async t=>{
 const f=await setup(t);const first=f.e.waitFor('A',1000,{direction:'incoming'});await f.e.pause(f.team.id,true);assert.equal((await first).reason,'paused');await f.e.pause(f.team.id,false);
 const ac=new AbortController(),second=f.e.waitFor('A',1000,{},ac.signal);ac.abort();assert.equal((await second).reason,'cancelled');
 const third=f.e.waitFor('A',1000,{});await f.e.savePreset(blankPreset());await f.e.applyPreset(f.team.id,'free-team',1,{main:'A',peer:f.b});assert.equal((await third).reason,'scope_changed');
});
test('request waits detect explicit cycles without waking or stopping anyone',async t=>{
 const f=await setup(t),ab=await f.e.send('A',f.b,'q1','a'),ba=await f.e.send(f.b,'A','q2','b');await f.e.settle(f.b);await f.e.settle('A');
 const ac=new AbortController(),waiting=f.e.waitFor('A',1000,{requestId:ab.id},ac.signal);assert.equal((await f.e.waitFor(f.b,1000,{requestId:ba.id})).reason,'cycle');ac.abort();await waiting;
});
test('unload retracts plugin inbox entries in both anchor and owned members, retaining unrelated input',async t=>{
 const f=await setup(t);const a=await f.e.send(f.b,'A','to anchor','1',{kind:'notice'}),b=await f.e.send('A',f.b,'to member','2',{kind:'notice'});await f.e.settle('A');await f.e.settle(f.b);f.inbox.set('user-input',{id:'user-input'} as Message);
 await f.e.dispose();assert.ok(!f.inbox.has(a.id)&&!f.inbox.has(b.id));assert.ok(f.inbox.has('user-input'));const s=JSON.parse(await readFile(f.file,'utf8'));assert.ok(s.messages.every((m:Message)=>m.cancellation?.status==='removed'));
});
test('explicit cancellation during native load prevents late dispatch and is not retried',async t=>{
 const f=await setup(t);let release!:()=>void,enter!:()=>void;const began=new Promise<void>(r=>enter=r),blocked=new Promise<void>(r=>release=r);
 f.host.deliver=async(m,_signal,authorize)=>{enter();await blocked;authorize?.();f.inbox.set(m.id,m);};
 const m=await f.e.send('A',f.b,'old','old');await began;await f.e.cancelMessage(f.team.id,m.id);release();await f.e.settle(f.b);await f.e.flushDeliveries();assert.ok(!f.inbox.has(m.id));assert.ok(f.e.snapshot().messages[0]!.cancellation);assert.equal(f.e.snapshot().messages[0]!.state,'cancelled');
});
test('decision updates preserve reasons, evidence and supersession; local history stays local',async t=>{
 const f=await setup(t),first=await f.e.updateShared('A','api',{format:'json'},0,'client contract','decision',false,{evidence:['notes/contract.md']});
 const second=await f.e.updateShared(f.b,'api',{format:'json',revision:2},1,'add compatibility','decision');assert.equal(second.supersedes,first.id);
 const history=(await f.e.history(f.c,'api')).history;assert.equal(history.length,2);assert.deepEqual(history[0]!.value,{format:'json'});assert.deepEqual(history[0]!.evidence,['notes/contract.md']);
 await f.e.updateShared('A','private','secret',0,'local','value',true);assert.equal((await f.e.history(f.b,'private')).history.length,0);await assert.rejects(f.e.updateShared(f.c,'api',{},0,'stale'),/REVISION_CONFLICT/);
});
test('project registration is explicit; changes are isolated and reader subscriptions select notifications',async t=>{
 const f=await setup(t);await mkdir(join(f.dir,'project-one'));await mkdir(join(f.dir,'project-two'));
 const one=await f.e.registerProject('A','One',join(f.dir,'project-one')),two=await f.e.registerProject('A','Two',join(f.dir,'project-two'));
 await f.e.subscribeResource(f.b,'file-key',one.id);await f.e.reportChange('A',join(one.root,'file.ts'),'v2','API update','native-file',{resourceId:'file-key',beforeVersion:'v1',...textChange('old','new')});
 assert.equal((await f.e.changes(f.b,0,{projectId:one.id})).changes.length,1);assert.equal((await f.e.changes(f.b,0,{projectId:two.id})).changes.length,0);
 const messages=f.e.snapshot().messages.filter(m=>m.system);assert.deepEqual(messages.map(m=>m.target),[f.b]);
 const other=await f.e.create('D',f.dir,'Other');await assert.rejects(f.e.changes('D',0,{projectId:one.id}),/PROJECT_SCOPE/);await f.e.registerProject('D','One',one.root);assert.equal((await f.e.changes('D',0,{projectId:one.id})).changes.length,1);assert.equal(f.e.read('D').length,0);assert.ok(other.id);
});
test('separately reported changes retain individual notices and journal records',async t=>{
 const f=await setup(t);for(const id of [f.b,f.c])await f.e.subscribeResource(id,'/shared/file');await f.e.reportChange('A','/shared/file','v1','one');await f.e.reportChange('A','/shared/file','v2','two');assert.equal((await f.e.changes(f.b)).changes.length,2);const messages=f.e.snapshot().messages.filter(m=>m.system);assert.equal(messages.length,4);assert.ok(messages.every(m=>m.syncTo===m.syncFrom));
});
test('archive preserves queryable history and idempotency; unresolved deliveries stay active',async t=>{
 const f=await setup(t),m=await f.e.send('A',f.b,'finished','same',{ttlMs:1000});await f.e.settle(f.b);f.inbox.delete(m.id);f.admitted.add(m.id);await f.e.receipt(m.id,'admitted');
 await f.e.updateShared('A','choice',1,0,'first','decision');await f.e.updateShared('A','choice',2,1,'second','decision');await f.e.reportChange('A','/x','v1','report');
 await new Promise(r=>setTimeout(r,1020));const archive=await f.e.archive(f.team.id,Date.now()) as {id:string};assert.ok(archive.id);assert.ok(!f.e.snapshot().messages.some(x=>x.id===m.id));
 assert.equal((await f.e.query('A',{includeArchive:true})).messages.filter(x=>x.id===m.id).length,1);assert.equal((await f.e.send('A',f.b,'finished','same',{ttlMs:1000})).id,m.id);assert.equal((await f.e.history(f.b,'choice')).history.length,2);assert.equal((await f.e.changes(f.b)).changes.length,1);
});
test('bounded diffs keep version hashes, mark truncation and expose meaningful content',()=>{
 const d=textChange('a\nold\nz','a\nnew\nz');assert.match(d.diff!,/-old\n\+new/);assert.notEqual(d.beforeHash,d.afterHash);assert.equal(d.truncated,false);assert.equal(textChange(null,'x'.repeat(10000)).truncated,true);
});

test('concurrent retraction and shutdown drain through a single snapshot writer',async t=>{
 const f=await setup(t),m=await f.e.send('A',f.b,'pending','shutdown',{kind:'notice'});await f.e.settle(f.b);
 let release!:()=>void,enter!:()=>void;const started=new Promise<void>(r=>enter=r),blocked=new Promise<void>(r=>release=r);let calls=0;
 f.host.retract=async message=>{calls++;if(calls===1){enter();await blocked;}return f.inbox.delete(message.id);};
 const cancel=f.e.cancelMessage(f.team.id,m.id);await started;const closing=f.e.dispose();release();await Promise.allSettled([cancel]);await closing;
 const saved=JSON.parse(await readFile(f.file,'utf8'));assert.equal(saved.messages.find((x:Message)=>x.id===m.id).state,'cancelled');assert.ok(!f.inbox.has(m.id));
});

test('unconfirmed retraction stays uncertain, never redispatches, and can later be reconciled',async t=>{
 const f=await setup(t),m=await f.e.send('A',f.b,'uncertain','retract',{kind:'notice'});await f.e.settle(f.b);
 f.host.retract=async()=>false;f.host.probe=async()=> 'unknown';await f.e.cancelMessage(f.team.id,m.id);await f.e.flushDeliveries();
 assert.equal(f.e.snapshot().messages.find(x=>x.id===m.id)!.cancellation!.status,'unknown');assert.equal(f.inbox.size,1);
 f.host.probe=async()=> 'absent';await f.e.reconcileMessage(f.team.id,m.id);assert.equal(f.e.snapshot().messages.find(x=>x.id===m.id)!.state,'cancelled');
});

test('history archive detects corruption without changing the active snapshot',async t=>{
 const f=await setup(t);await f.e.updateShared('A','d',1,0,'first','decision');await f.e.updateShared('A','d',2,1,'second','decision');
 await new Promise(r=>setTimeout(r,2));const ref=await f.e.archive(f.team.id,Date.now()) as {id:string};assert.ok(ref.id);const before=await readFile(f.file);await writeFile(join(f.dir,'archives',ref.id+'.json'),'{}');
 await assert.rejects(f.e.history('A','d'),/ARCHIVE_CORRUPT/);assert.ok(before.equals(await readFile(f.file)));
});

test('idempotency rejects omission of original task, event or evidence fields',async t=>{
 const f=await setup(t);for(const [i,options]of [{taskId:'task-1'},{code:'work.ready'},{evidence:['notes/evidence.md']}].entries()){
  const m=await f.e.send('A',f.b,'same','fingerprint-'+i,options);await f.e.settle(f.b);assert.equal((await f.e.send('A',f.b,'same','fingerprint-'+i,options)).id,m.id);await assert.rejects(f.e.send('A',f.b,'same','fingerprint-'+i),/IDEMPOTENCY_CONFLICT/);
 }
});
test('publication rate limit includes urgent messages and leaves committed records intact',async t=>{
 const f=await setup(t);for(let i=0;i<60;i++){await f.e.send('A',f.b,'burst '+i,'rate-'+i,{kind:'notice'});await f.e.settle(f.b);}const before=await readFile(f.file);await assert.rejects(f.e.send('A',f.b,'overflow','rate-overflow',{priority:'critical'}),/RATE_LIMIT/);assert.equal(f.e.snapshot().messages.length,60);assert.ok(before.equals(await readFile(f.file)));
});

test('native synchronization replay recognizes already archived observations',async t=>{
 const f=await setup(t);await f.e.reportChange('A','/actual/file','native-v1','already observed','native-file');await new Promise(r=>setTimeout(r,2));const ref=await f.e.archive(f.team.id,Date.now()) as {id:string};assert.ok(ref.id);assert.equal(await f.e.observedChangeExists('A','/actual/file','native-v1'),true);assert.equal(await f.e.observedChangeExists(f.b,'/actual/file','native-v1'),false);
});
test('verified native child shared updates keep CAS, protected decisions and the actual author',async t=>{
 const f=await setup(t);const first=await f.e.updateNativeShared('A','native-child','contract',{version:1},0,'Native analysis result','decision');assert.equal(first.author,'native-child');assert.equal(first.scope,'team');assert.equal(f.e.shared(f.b,'contract').values[0]?.author,'native-child');
 await assert.rejects(f.e.updateNativeShared('A','native-child','contract',{},0,'stale result','decision'),/REVISION_CONFLICT/);
 await f.e.userConstraint(f.team.id,'fixed',{enabled:true},0,'User constraint');await assert.rejects(f.e.updateNativeShared('A','native-child','fixed',{},1,'Try overwrite','decision'),/USER_CONSTRAINT/);
 await f.e.configureResource({id:'native-test',label:'Stateful tool',instance:'fixture://child',mode:'guarded',maxReaders:1,bindings:[{tool:'mcp__native_fixture__write',mode:'write'}]},0);
 const lease=await f.e.resourceLease('A','native-test','acquire',{mode:'write'},'native-child');assert.ok('owner'in lease&&lease.owner==='native-child');await assert.rejects(f.e.resourceLease('A','native-test','acquire',{mode:'write'}),/RESOURCE_BUSY/);
 assert.equal(f.e.resourceStatus('A','native-child')[0]?.leases[0]?.id,'id'in lease?lease.id:'');assert.equal(f.e.resourceStatus('A')[0]?.leases[0]?.id,'held-by-peer');
});
test('durable native Git facts deduplicate without waking idle recipients or crossing replaced epochs',async t=>{
 const f=await setup(t),project=await f.e.registerProject('A','Project',f.dir),epoch=f.e.snapshot().teams[0]!.epoch!;
 const fact={id:'fact-1',teamId:f.team.id,projectId:project.id,epoch,actor:'A',action:'commit',repositoryId:'repo',payload:{sha:'example'},time:Date.now()};
 await f.e.gitFact(fact);await f.e.gitFact(fact);const messages=f.e.snapshot().messages.filter(m=>m.syncKey==='git:fact-1');assert.equal(messages.length,2);assert.ok(messages.every(m=>m.wakeup===false&&m.delivery==='next-step'));assert.equal(f.e.snapshot().events.filter(e=>e.id==='git:fact-1').length,1);
 await f.e.savePreset(blankPreset());await f.e.applyPreset(f.team.id,'free-team',1,{main:'A',peer:f.b});await f.e.gitFact({...fact,id:'old-epoch'});assert.ok(!f.e.snapshot().events.some(e=>e.id==='git:old-epoch'));
});
