import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TeamEngine} from '../src/domain/engine.ts';
import {identifyResource} from '../src/domain/resource-identity.ts';
import type {ResourceIdentity} from '../src/domain/types.ts';
import {SyncJournal} from '../src/adapter/sync-journal.ts';
import {presetFromTeam} from '../src/domain/preset-library.ts';
import type {NativeHost} from '../src/domain/types.ts';
async function fixture(t:any){
 const dir=await mkdtemp(join(tmpdir(),'review-regression-')),owned=new Set<string>();
 const host:NativeHost={owns:id=>owned.has(id),exists:async()=>true,create:async id=>{owned.add(id);},release:async id=>{owned.delete(id);},deliver:async()=> 'admitted',brief:async()=>{},status:()=> 'idle',stopOwned:async()=>{}};
 const e=new TeamEngine(join(dir,'state.json'),host);await e.load();const team=await e.create('A',dir,'Original');await e.add(team.id,'B','B');await e.pause(team.id,false);
 t.after(async()=>{await e.flushDeliveries();await e.dispose();await rm(dir,{recursive:true,force:true});});return {e,host,team:team.id,dir,owned};
}
const gate=()=>{let release!:()=>void;const promise=new Promise<void>(r=>release=r);return {promise,release};};
test('native creation does not block publication in another team; intent is durable before call',async t=>{
 const f=await fixture(t),other=await f.e.create('C',f.dir,'Other');await f.e.add(other.id,'D','D');await f.e.pause(other.id,false);
 const entered=gate(),hold=gate();f.host.create=async id=>{const disk=JSON.parse(await readFile(join(f.dir,'state.json'),'utf8'));assert.ok(disk.hostOperations.some((o:any)=>o.sessions.includes(id)&&o.state==='prepared'));entered.release();await hold.promise;f.owned.add(id);};
 const creating=f.e.add(f.team,'slow');await entered.promise;
 try{const result=await Promise.race([f.e.send('C','D','unrelated','parallel').then(()=>true),new Promise(r=>setTimeout(()=>r(false),500))]);assert.equal(result,true);await assert.rejects(f.e.connection(f.team,'A','B',false),/待切换|宿主|范围/);}finally{hold.release();await creating;}
 assert.ok(f.e.snapshot().hostOperations!.every(x=>x.state==='completed'));
});
test('failed structural work keeps an explicit recovery intent and never recreates automatically',async t=>{
 const f=await fixture(t);let count=0;f.host.create=async id=>{f.owned.add(id);count++;throw Error('connection lost after native create');};await assert.rejects(f.e.add(f.team,'uncertain'),/connection lost/);
 const op=f.e.snapshot().hostOperations!.find(x=>x.state==='uncertain')!;assert.equal(op.sessions.length,1);await f.e.flushPending();assert.equal(count,1);await assert.rejects(f.e.add(f.team,'retry'),/HOST_OPERATION_PENDING/);
 await f.e.resolveHostOperation(op.id,'Verified session retained in native managed registry');assert.equal(f.e.snapshot().hostOperations!.find(x=>x.id===op.id)?.state,'resolved');
});
test('protected values defeat existing locals and reject new local/batch shadows, including shared project',async t=>{
 const f=await fixture(t);await f.e.updateShared('B','platform','Windows',0,'before user constraint','value',true);await f.e.userConstraint(f.team,'platform','Linux',0,'User decision');
 assert.match(f.e.context('B'),/\"protected\":true/);assert.doesNotMatch(f.e.context('B'),/Windows/);
 assert.deepEqual(f.e.variables('B').find(x=>x.key==='platform'),{key:'platform',value:'Linux',source:'team',provenance:'user',protected:true,revision:1});
 await assert.rejects(f.e.updateShared('B','platform','Windows',1,'override','value',true),/USER_CONSTRAINT/);
 const before=f.e.snapshot();await assert.rejects(f.e.updateBatch('B',[{key:'new',value:1,expected:0,reason:'batch'},{key:'platform',value:'Windows',expected:1,reason:'override',local:true}]),/USER_CONSTRAINT/);assert.deepEqual(f.e.snapshot(),before);
 const p=await f.e.registerProject('A','Project',f.dir);await f.e.userConstraint(f.team,'platform','Linux',0,'Project decision',{projectId:p.id});await assert.rejects(f.e.updateShared('B','platform','Windows',0,'override','value',true,{projectId:p.id}),/USER_CONSTRAINT/);
});
test('old handoff is rejected after epoch replacement, while history and new claims remain usable',async t=>{
 const f=await fixture(t);await f.e.task('A','job','claim',0);const offer=await f.e.task('A','job','offer',1,{target:'B',note:'review'});
 const team=f.e.snapshot().teams[0]!,preset=presetFromTeam(team);await f.e.configure(team.id,preset,{'member-1':'A','member-2':'B'},0);await f.e.pause(team.id,false);
 await assert.rejects(f.e.task('B','job','accept',2,{offerId:offer.offer!.id}),/HANDOFF_STALE/);const claimed=await f.e.task('B','job','claim',2);assert.equal(claimed.owner,'B');assert.equal(claimed.history.length,3);
});
test('handoff accept revalidates directed route and active owner',async t=>{
 const f=await fixture(t);await f.e.task('A','job','claim',0);const offered=await f.e.task('A','job','offer',1,{target:'B',note:'review'});await f.e.connection(f.team,'A','B',false);await assert.rejects(f.e.task('B','job','accept',2,{offerId:offered.offer!.id}),/HANDOFF_STALE/);
});
test('delayed observation stays in original team after caller joins another; it cannot wake new team',async t=>{
 const f=await fixture(t),journal=new SyncJournal(join(f.dir,'pending'),f.e),resource=join(f.dir,'original.txt'),origin=f.e.observationOrigin('B',resource)!;
 const real=f.e.reportChange.bind(f.e);f.e.reportChange=async()=>{throw Error('injected snapshot failure');};await assert.rejects(journal.record({origin,caller:'B',resource,version:'v1',summary:'original change',details:{}}));f.e.reportChange=real;
 await f.e.detach(f.team,'B');const other=await f.e.create('C',f.dir,'Other');await f.e.add(other.id,'B','B');await f.e.pause(other.id,false);await journal.replay();await journal.drain();
 const state=f.e.snapshot();assert.equal(state.teams.find(x=>x.id===f.team)!.changes!.length,1);assert.equal(state.teams.find(x=>x.id===other.id)!.changes!.length,0);assert.equal(state.messages.filter(m=>m.teamId===other.id).length,0);assert.equal((await readdir(join(f.dir,'pending'))).length,0);
});
test('dissolved teams receive their final native effects while unknown bindings stay pending',async t=>{
 const f=await fixture(t),journal=new SyncJournal(join(f.dir,'pending'),f.e),resource=join(f.dir,'original.txt'),origin=f.e.observationOrigin('B',resource)!;await f.e.dissolve(f.team);await f.e.create('B',f.dir,'Different');
 const item={origin,caller:'B',resource,version:'v1',summary:'original',details:{}};
 await journal.record(item);await journal.replay();
 assert.equal((await readdir(join(f.dir,'pending'))).length,0);
 assert.equal(f.e.snapshot().retiredLedgers?.find(t=>t.id===f.team)?.changes?.length,1);
 assert.equal(f.e.snapshot().teams[0]!.changes!.length,0);
 await assert.rejects(journal.record({...item,origin:{...origin,bindingId:'not-the-original-binding'}}),/OBSERVATION_SCOPE/);
 assert.equal((await readdir(join(f.dir,'pending'))).length,1);await journal.drain();
});
test('checkpoint has independent cursors, archive catch-up and no foreign recipient health',async t=>{
 const f=await fixture(t),other=await f.e.create('C',f.dir,'Other');await f.e.add(other.id,'D','D');await f.e.pause(other.id,false);f.host.deliver=async()=>{throw Error('offline');};await f.e.send('C','D','private','outside');await f.e.settle('D');
 await f.e.reportChange('A',join(f.dir,'one.txt'),'v1','first');await f.e.reportChange('A',join(f.dir,'two.txt'),'v1','second');const first=await f.e.checkpoint('B');assert.equal(first.changes.changes.length,2);assert.ok(!JSON.stringify(first.health).includes('"D"'));
 await new Promise(r=>setTimeout(r,2));await f.e.archive(f.team,Date.now());const after=await f.e.checkpoint('B',{changeCursor:0,messageCursor:first.messages.cursor,epoch:first.epoch!});assert.equal(after.changes.changes.length,2);assert.equal(after.resyncRequired,false);assert.equal((await f.e.checkpoint('B',{changeCursor:after.changes.cursor})).changes.changes.length,0);
});
test('archiving released tasks and controls recovers capacity without losing CAS or retry identity',async t=>{
 const f=await fixture(t);await f.e.task('A','job','claim',0);await f.e.task('A','job','release',1);let interrupts=0;f.host.interrupt=()=>{interrupts++;};const g=await f.e.grantControl(f.team,'A','B',Date.now()+10000);const control=await f.e.interrupt('A','B',g.id,'once','test');await new Promise(r=>setTimeout(r,2));await f.e.archive(f.team,Date.now());
 assert.equal(f.e.taskStatus('A').length,0);assert.equal((await f.e.taskRecord('A','job'))?.revision,2);assert.equal(f.e.snapshot().teams[0]!.controls!.length,0);assert.equal((await f.e.interrupt('A','B',g.id,'once','test')).id,control.id);assert.equal(interrupts,1);await assert.rejects(f.e.task('B','job','claim',0),/REVISION_CONFLICT/);assert.equal((await f.e.task('B','job','claim',2)).revision,3);
});
test('durable pre-mutation markers survive crash gaps and cannot export arbitrary paths',async t=>{
 const f=await fixture(t),journal=new SyncJournal(join(f.dir,'pending'),f.e);const id=await journal.begin('A',f.e.observationOrigin('A',f.dir)!,'native-call');assert.match(await journal.exportRecord(id),/native-write-intent/);await journal.replay();assert.equal(f.e.health().lastIssue,null);journal.releaseAttempt(id);await journal.replay();assert.match(f.e.health().lastIssue!,/未确认/);await assert.rejects(journal.exportRecord('../state.json'));await journal.end(id);await journal.replay();assert.equal(f.e.health().lastIssue,null);await journal.drain();
});
test('resource identity joins aliases and explicit rename, distinguishes deletion followed by recreation',async t=>{
 const f=await fixture(t),a=join(f.dir,'old.txt'),b=join(f.dir,'renamed.txt');await f.e.reportChange('A',a,'v1','create','reported',{operation:'create',resourceId:'native-a'});await f.e.reportChange('A',b,'v2','rename','reported',{operation:'rename',previousResource:a});await f.e.reportChange('A',b,'absent','delete','reported',{operation:'delete'});await f.e.reportChange('A',b,'v1','recreated','reported',{operation:'create'});
 const rows=(await f.e.changes('A')).changes;assert.equal(rows.length,4);assert.equal(new Set(rows.map(x=>x.identity!.id)).size,1);assert.deepEqual(rows.map(x=>x.identity!.generation),[1,1,1,2]);
});
test('returning to the same bytes after deletion is a new resource generation, not a duplicate',async t=>{
 const f=await fixture(t),path=join(f.dir,'same.txt');for(const [version,operation]of [['hash','create'],['absent','delete'],['hash','create']] as const)await f.e.reportChange('A',path,version,operation,'reported',{operation});const rows=(await f.e.changes('A')).changes;assert.equal(rows.length,3);assert.equal(rows[2]!.identity!.generation,2);
});

test('recreating the old path after explicit rename does not reuse retired native path identity',async t=>{
 const f=await fixture(t),old=join(f.dir,'old'),next=join(f.dir,'new');await f.e.reportChange('A',old,'v1','old','reported',{operation:'create',resourceId:'path:old'});await f.e.reportChange('A',next,'v2','rename','reported',{operation:'rename',previousResource:old,resourceId:'path:new'});await f.e.reportChange('A',old,'v3','new old path','reported',{operation:'create',resourceId:'path:old'});const changes=(await f.e.changes('A')).changes;assert.notEqual(changes[0]!.identity!.id,changes[2]!.identity!.id);
});

test('renaming a file back preserves its identity even when a different file occupied the freed name',()=>{
 const index:ResourceIdentity[]=[];
 const edit=(path:string,version:string,previous?:string)=>identifyResource(index,path,version,previous?{operation:'rename',previousResource:previous}:{operation:'create'});
 const original=edit('a.md','1').id;assert.equal(edit('b.md','2','a.md').id,original);
 const other=edit('a.md','3').id;assert.notEqual(other,original);
 assert.equal(edit('a.md','4','b.md').id,original);
 assert.equal(identifyResource(index,'a.md','5',{operation:'update'}).id,original);
});

test('after a presentation-only edit an admitted order still accepts its reply under the original epoch',async t=>{
 const {e,team}=await fixture(t);
 const msg=await e.send('A','B','order','order');await e.settle('B');
 const base=e.membership('A')!,p=presetFromTeam(base);
 p.members[1]!.label='Implementation';
 await e.configure(team,p,{'member-1':'A','member-2':'B'},0);
 const current=e.membership('A')!;
 assert.equal(base.epoch,current.epoch);assert.equal(current.members[1]?.label,'Implementation');
 await e.send('B','A','done','result',{kind:'reply',replyTo:msg.id});await e.settle('A');
 assert.equal((await e.waitFor('A',0,{requestId:msg.id})).messages[0]?.native,'admitted');
});

test('a rebound native session ignores the old detach and read completion but keeps ordinary same-tenure subscriptions',async t=>{
 const f=await fixture(t);
 const binding=()=>f.e.membership('B')!.members.find(m=>m.sessionId==='B')!.bindingId!;
 const first=binding(),expected={teamId:f.team,bindingId:first};
 await f.e.rename(f.team,'new role','B');
 await f.e.subscribeResource('B','still-current',undefined,true,expected);
 assert(f.e.membership('B')!.subscriptions?.some(s=>s.resource==='still-current'));
 await f.e.detach(f.team,'B',first);await f.e.add(f.team,'replacement','B');
 assert.notEqual(binding(),first);
 await f.e.subscribeResource('B','late',undefined,true,expected);
 await assert.rejects(f.e.detach(f.team,'B',first),/绑定已更改/);
 assert(!f.e.membership('B')!.subscriptions?.some(s=>s.resource==='late'));
 const out=await f.e.collaborationHistory({sessionId:'B'});
 assert(out.some(r=>r.kind==='解除绑定'&&r.summary.includes('new role')));
});

test('two submissions, lost success response and restart reuse exactly one new native conversation',async t=>{
 const f=await fixture(t),args=[f.team,'same label',undefined,false,undefined,'same submission'] as const;
 const [one,two]=await Promise.all([f.e.add(...args),f.e.add(...args)]);
 assert.equal(one,two);
 assert.equal(f.e.membership(one)!.members.filter(m=>m.label==='same label').length,1);
 await f.e.detach(f.team,one);
 await f.e.dispose();
 const reopened=new TeamEngine(join(f.dir,'state.json'),f.host);
 await reopened.load();
 try{
   assert.equal(await reopened.add(...args),one);assert(!reopened.membership(one));
   await assert.rejects(reopened.add(f.team,'different',undefined,false,undefined,args[5]),/参数已更改/);
   assert.notEqual(await reopened.add(f.team,'same label',undefined,false,undefined,'new submission'),one);
 }finally{await reopened.dispose();}
});

test('native commit followed by a failed history write is recovered exactly once after restart',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'team-archive-commit-')),archived=new Set<string>();
 const host:NativeHost={archived:id=>archived.has(id),exists:async()=>true,owns:()=>false,create:async()=>{},release:async()=>{},status:()=>'idle',deliver:async()=>'admitted',brief:async()=>{},stopOwned:async()=>{}};
 let snapshot:unknown,fail=false;
 const store={read:async()=>structuredClone(snapshot),write:async(_path:string,s:unknown)=>{if(fail){fail=false;throw Error('history unavailable');}snapshot=structuredClone(s);}};
 let engine=new TeamEngine(join(dir,'state'),host,store);
 t.after(async()=>{await engine.dispose();await rm(dir,{recursive:true,force:true});});
 await engine.load();const a=await engine.create('root',dir,'A');await engine.add(a.id,'worker','worker');
 const bindingId=engine.membership('root')!.members[0]!.bindingId!;
 await assert.rejects(engine.withArchiveGroup('root',async ids=>{ids.forEach(id=>archived.add(id));fail=true;}),/history unavailable/);
 await engine.dispose();engine=new TeamEngine(join(dir,'state'),host,store);await engine.load();
 await engine.withArchiveGroup('root',async()=>{});
 assert.equal((await engine.collaborationHistory({teamId:a.id})).filter(r=>r.kind==='archive').length,2);
 await engine.withArchiveGroup('root',async ids=>ids.forEach(id=>archived.delete(id)));
 await engine.dissolve(a.id);await engine.create('root',dir,'B');
 await assert.rejects(engine.archiveFromManagement(a.id,'root',bindingId,()=>engine.withArchiveGroup('root',async ids=>ids.forEach(id=>archived.add(id)))),/绑定已更改/);
 assert.equal(archived.size,0);
 assert((await engine.collaborationHistory({sessionId:'root'})).some(r=>r.kind==='dissolve'));
});

test('first dock binds two existing conversations in one state commit and leaves no empty team on rejection',async t=>{
 const f=await fixture(t),drop={sessionId:'source',label:'Source',zone:'bottom' as const,layout:'grid' as const,target:'solo'};
 const initial=f.e.snapshot().revision;
 f.host.archived=id=>id==='source';
 await assert.rejects(f.e.create('solo',f.dir,'Group',false,drop),/unavailable/);
 assert(!f.e.membership('solo'));assert.equal(f.e.snapshot().revision,initial);
 f.host.archived=()=>false;
 const g=await f.e.create('solo',f.dir,'Group',false,drop);
 assert.equal(f.e.snapshot().revision,initial+1);
 assert.equal(g.layout,'grid');assert.deepEqual(g.order,['solo','source']);
 assert.deepEqual(g.dock,{axis:'y',ratio:50,first:{id:'solo'},second:{id:'source'}});
 assert(g.members.every(m=>!m.owned&&!m.targets.length));
});

test('retired records survive cold retention and remain accessible without claiming a new native binding',async t=>{
 const f=await fixture(t),resource=join(f.dir,'last-edit.txt'),origin=f.e.observationOrigin('B',resource)!;
 await f.e.dissolve(f.team);await f.e.create('B',f.dir,'Next');
 await f.e.recordNativeBatch([{caller:'B',origin,resource,version:'v1',summary:'final effect',details:{operation:'update'}}]);
 await new Promise(resolve=>setTimeout(resolve,3));await f.e.archive(f.team,Date.now());
 assert(!f.e.snapshot().retiredLedgers?.find(t=>t.id===f.team)?.changes?.length);
 assert(await f.e.observedChangeExists('B',resource,'v1',origin));
 const history=await f.e.collaborationHistory({teamId:f.team});
 assert.equal(history.filter(row=>row.summary===resource).length,1);
 assert(!f.e.snapshot().messages.some(m=>m.teamId===f.e.membership('B')!.id));
});
