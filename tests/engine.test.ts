import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TeamEngine } from '../src/domain/engine.ts';
import type { Message, NativeHost } from '../src/domain/types.ts';

async function fixture(t:{after(fn:()=>Promise<void>):void}) {
  const dir=await mkdtemp(join(tmpdir(),'team-desk-test-'));
  const sent:Message[]=[],owned=new Set<string>(),existing=new Set(['main','external','second']);
  let stopped=0,fail=false;
  const host:NativeHost={
    owns:id=>owned.has(id),
    async brief(){},
    async exists(id){return existing.has(id);},
    async create(id){owned.add(id);existing.add(id);},
    async release(id){owned.delete(id);},
    async deliver(message){if(fail)throw new Error('transport interrupted');sent.push(message);},
    status(id){return existing.has(id)?'idle':'offline';},
    async stopOwned(){stopped+=owned.size;},
  };
  const path=join(dir,'state.json');const engine=new TeamEngine(path,host);await engine.load();
  t.after(async()=>{await engine.dispose();await rm(dir,{recursive:true,force:true});});
  const team=await engine.create('main',dir,'Example');const child=await engine.add(team.id,'2');
  return {engine,team,child,sent,path,host,owned,get stopped(){return stopped;},fail(){fail=true;}};
}
test('ordinary main and independently created members carry no role or prompt data',async t=>{
  const f=await fixture(t),state=f.engine.snapshot();assert.equal(state.teams[0]!.members[0]!.owned,false);
  assert.equal(state.teams[0]!.members[1]!.owned,true);assert.deepEqual(Object.keys(state.teams[0]!.members[1]!).sort(),['autoLink','bindingId','boundSince','label','operations','owned','sessionId','targets']);
  assert.deepEqual(f.sent,[]);assert.equal(f.engine.membership('external'),undefined);
});
test('paused teams cannot dispatch, resuming is explicit',async t=>{
  const f=await fixture(t);await assert.rejects(delivered(f.engine,'main',f.child,'hello','a'),/paused/);
  await f.engine.pause(f.team.id,false);assert.equal((await delivered(f.engine,'main',f.child,'hello','a')).state,'accepted');assert.equal(f.sent.length,1);
});
test('idempotent retries do not deliver twice, changed content is rejected',async t=>{
  const f=await fixture(t);await f.engine.pause(f.team.id,false);
  const [one,two]=await Promise.all([delivered(f.engine,'main',f.child,'hello','a'),delivered(f.engine,'main',f.child,'hello','a')]);
  assert.equal(one.id,two.id);assert.equal(f.sent.length,1);await assert.rejects(delivered(f.engine,'main',f.child,'changed','a'),/different content/);
});
test('actual caller and recipient scope rejects outsiders, self and other teams',async t=>{
  const f=await fixture(t);await f.engine.pause(f.team.id,false);
  const second=await f.engine.create('second','/tmp','other');await f.engine.add(second.id,'B');
  for(const [sender,target] of [['external',f.child],['main','main'],['main','second']])await assert.rejects(delivered(f.engine,sender!,target!,'hello','a'),/scope/);
  assert.equal(f.sent.length,0);assert.throws(()=>f.engine.read('external'),/scope/);
});
test('scope changes are enforced on the next call, including retained tool instances',async t=>{
  const f=await fixture(t);await f.engine.pause(f.team.id,false);
  await f.engine.scope(f.team.id,'main',[],['read']);await assert.rejects(delivered(f.engine,'main',f.child,'hello','a'),/scope/);
  assert.equal(f.engine.roster('main').find(m=>m.sessionId===f.child)!.canSend,false);
});
test('member messages do not expose private conversations between other peers',async t=>{
  const f=await fixture(t);const other=await f.engine.add(f.team.id,'3');await f.engine.pause(f.team.id,false);
  await delivered(f.engine,f.child,other,'private to these members','a');assert.equal(f.engine.read('main').length,0);assert.equal(f.engine.read(other).length,1);
});
test('native delivery failures remain uncertain and are not automatically retried',async t=>{
  const f=await fixture(t);await f.engine.pause(f.team.id,false);f.fail();
  assert.equal((await delivered(f.engine,'main',f.child,'hello','a')).state,'uncertain');
  await f.engine.dispose();const recovered=new TeamEngine(f.path,f.host);await recovered.load();
  assert.equal(recovered.snapshot().messages[0]!.state,'uncertain');assert.equal(recovered.snapshot().teams[0]!.paused,true);assert.equal(f.sent.length,0);await recovered.dispose();
});
test('abrupt restart during dispatch retains history and marks ambiguous delivery',async t=>{
  const f=await fixture(t);await f.engine.pause(f.team.id,false);await delivered(f.engine,'main',f.child,'hello','a');
  const saved=f.engine.snapshot();saved.messages[0]!.state='dispatching';await f.engine.dispose();await writeFile(f.path,JSON.stringify(saved));
  await f.engine.dispose();const restarted=new TeamEngine(f.path,f.host);await restarted.load();assert.equal(restarted.snapshot().messages[0]!.state,'uncertain');assert.equal(f.sent.length,1);await restarted.dispose();
});
test('newer data versions refuse downgrade without rewriting the file',async t=>{
  const f=await fixture(t),future=JSON.stringify({...f.engine.snapshot(),version:99});await f.engine.dispose();await writeFile(f.path,future);
  await assert.rejects(new TeamEngine(f.path,f.host).load(),/Unsupported/);assert.equal(await readFile(f.path,'utf8'),future);
});
test('malformed data refuses loading rather than silently resetting',async t=>{
  const f=await fixture(t);await f.engine.dispose();await writeFile(f.path,'{"version":1}');await assert.rejects(new TeamEngine(f.path,f.host).load(),/Invalid/);assert.equal(await readFile(f.path,'utf8'),'{"version":1}');
});
test('unload cancels waiting members and stops only owned sessions',async t=>{
  const f=await fixture(t);await f.engine.add(f.team.id,'existing','external');
  const waiting=f.engine.wait('main',Date.now(),60000);const cancelled=assert.rejects(waiting,/cancelled/);
  await f.engine.dispose();await cancelled;assert.equal(f.stopped,1);await assert.rejects(f.engine.add(f.team.id,'new'),/stopped/);
});
test('layout changes never stop agents or erase member history',async t=>{
  const f=await fixture(t);await f.engine.layout(f.team.id,'grid',[f.child,'main'],[f.child],[40,60]);
  assert.equal(f.engine.snapshot().teams[0]!.members.length,2);assert.equal(f.stopped,0);
  await f.engine.dispose();const restarted=new TeamEngine(f.path,f.host);await restarted.load();assert.equal(restarted.snapshot().teams[0]!.layout,'grid');await restarted.dispose();
});
test('a full service restart preserves asymmetric docking, hidden panes, order and role labels',async t=>{
 const f=await fixture(t),third=await f.engine.add(f.team.id,'Dynamic');
 await f.engine.layout(f.team.id,'grid',['main',f.child,third],[],[61,39]);
 const dock={axis:'x' as const,ratio:61,first:{id:'main'},second:{axis:'y' as const,ratio:42,first:{id:f.child},second:{id:third}}};
 await f.engine.restoreDock(f.team.id,dock,[]);
 await f.engine.dock(f.team.id,third,undefined,'hide');
 const before=f.engine.snapshot().teams[0]!;
 await f.engine.dispose();const restarted=new TeamEngine(f.path,f.host);
 try{await restarted.load();const after=restarted.snapshot().teams[0]!;
  for(const key of ['dock','hidden','order','sizes','members'] as const)assert.deepEqual(after[key],before[key]);
  assert.equal(after.paused,true);
 }finally{await restarted.dispose();}
});
test('detaching owned members retains native history and clears all routing',async t=>{
  const f=await fixture(t);await f.engine.detach(f.team.id,f.child);assert.equal(f.owned.size,1);assert.equal(await f.host.exists(f.child),true);
  assert.equal(f.engine.membership(f.child),undefined);assert.deepEqual(f.engine.snapshot().teams[0]!.members[0]!.targets,[]);
});
test('concurrent attempts to attach one existing session have a single winner',async t=>{
  const f=await fixture(t);const results=await Promise.allSettled([f.engine.add(f.team.id,'A','external'),f.engine.add(f.team.id,'B','external')]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.engine.snapshot().teams[0]!.members.length,3);
});
test('invalid layout and scope mutations leave prior state intact',async t=>{
  const f=await fixture(t),before=f.engine.snapshot();await assert.rejects(f.engine.layout(f.team.id,'grid',['main','main'],[],[50,50]));
  await assert.rejects(f.engine.scope(f.team.id,'main',['external'],['send']));assert.deepEqual(f.engine.snapshot(),before);
});
test('adding members never broadens a manually customized sender scope',async t=>{
 const f=await fixture(t);await f.engine.scope(f.team.id,'main',[],['read']);const added=await f.engine.add(f.team.id,'3');assert.deepEqual(f.engine.snapshot().teams[0]!.members[0]!.targets,[]);assert.ok(f.engine.snapshot().teams[0]!.members[1]!.targets.includes(added));
});
test('membership survives restart without an ownership registry',async t=>{
 const f=await fixture(t);f.owned.clear();await f.engine.dispose();const next=new TeamEngine(f.path,f.host);await next.load();assert.equal(next.membership(f.child)?.id,f.team.id);assert.equal(await f.host.exists(f.child),true);await next.dispose();
});
test('waiting works with its own permission and revocation cancels the wait',async t=>{
 const f=await fixture(t);await f.engine.scope(f.team.id,'main',[f.child],['wait']);assert.deepEqual(await f.engine.wait('main',0,0),[]);const waiting=f.engine.wait('main',0,60000);const rejected=assert.rejects(waiting,/scope/);await f.engine.scope(f.team.id,'main',[],[]);await rejected;
});
test('settings rename changes labels without changing native identity or prompt instructions',async t=>{
 const f=await fixture(t);await f.engine.rename(f.team.id,'Project');await f.engine.rename(f.team.id,'Reviewer',f.child);
 const changed=f.engine.snapshot().teams[0]!;assert.equal(changed.title,'Project');assert.equal(changed.members[1]!.label,'Reviewer');assert.equal(changed.members[1]!.sessionId,f.child);assert.deepEqual(f.sent,[]);
 const before=f.engine.snapshot();await assert.rejects(f.engine.rename(f.team.id,'','main'));await assert.rejects(f.engine.rename(f.team.id,'X','outsider'));assert.deepEqual(f.engine.snapshot(),before);
});
test('dissolving releases owned members, keeps histories and the delivery archive',async t=>{
 const f=await fixture(t);await f.engine.add(f.team.id,'Existing','external');await f.engine.pause(f.team.id,false);await delivered(f.engine,'main',f.child,'evidence','proof');
 await f.engine.dissolve(f.team.id);assert.equal(f.owned.size,1);assert.equal(await f.host.exists(f.child),true);assert.equal(f.engine.snapshot().teams.length,0);assert.equal(f.engine.snapshot().messages.length,1);assert.equal(f.engine.membership('external'),undefined);
 await f.engine.create('main','/tmp','Again');
});
test('a detached member can lead its own team and old requests cannot follow the seat after a rejoin',async t=>{
 const f=await fixture(t);await f.engine.pause(f.team.id,false);
 const request=await delivered(f.engine,'main',f.child,'original request','old-request');
 const first=f.engine.membership(f.child)!.members.find(m=>m.sessionId===f.child)!.bindingId;
 await f.engine.detach(f.team.id,f.child);
 assert.equal(f.engine.context(f.child),'');
 const second=await f.engine.create(f.child,'/tmp','Independent');
 assert.equal(second.anchor,f.child);
 await f.engine.dissolve(second.id);
 await f.engine.add(f.team.id,'Replacement',f.child);
 const current=f.engine.membership(f.child)!.members.find(m=>m.sessionId===f.child)!;
 assert.notEqual(current.bindingId,first);
 await assert.rejects(f.engine.send(f.child,'main','late reply','late',{kind:'reply',replyTo:request.id}),/Reference outside collaboration scope/);
 assert.equal(f.engine.membershipHistory().filter(p=>p.sessionId===f.child).length,3);
});
test('dissolving a running team refuses before any mutation',async t=>{
 const f=await fixture(t);const before=f.engine.snapshot();f.host.status=()=> 'running';await assert.rejects(f.engine.dissolve(f.team.id),/当前回合/);assert.deepEqual(f.engine.snapshot(),before);assert.equal(f.owned.size,1);
});
test('partial layout settings preserve members added by another client',async t=>{
 const f=await fixture(t);const extra=await f.engine.add(f.team.id,'new');await f.engine.layout(f.team.id,'grid');const state=f.engine.snapshot().teams[0]!;assert.ok(state.order.includes(extra));assert.equal(state.layout,'grid');assert.equal(state.order.length,3);
});
test('new visual members stay hidden and disconnected until deliberately docked and connected',async t=>{const f=await fixture(t),id=await f.engine.add(f.team.id,'isolated',undefined,false);let team=f.engine.snapshot().teams[0]!;assert.ok(team.hidden.includes(id));assert.deepEqual(team.members.find(m=>m.sessionId===id)!.targets,[]);assert.ok(team.members.filter(m=>m.sessionId!==id).every(m=>!m.targets.includes(id)));await f.engine.dock(team.id,id,'main','right');team=f.engine.snapshot().teams[0]!;assert.ok(!team.hidden.includes(id));await f.engine.connection(team.id,id,'main',true);await f.engine.pause(team.id,false);assert.equal((await delivered(f.engine,id,'main','linked','graph')).state,'accepted');await f.engine.connection(team.id,id,'main',false);await assert.rejects(delivered(f.engine,id,'main','blocked','graph2'),/scope/);});
test('concurrent graph edits preserve other edges and operation toggles apply to live calls',async t=>{const f=await fixture(t),id=await f.engine.add(f.team.id,'C',undefined,false);await Promise.all([f.engine.connection(f.team.id,id,'main',true),f.engine.connection(f.team.id,id,f.child,true)]);assert.equal(f.engine.snapshot().teams[0]!.members.find(m=>m.sessionId===id)!.targets.length,2);await f.engine.pause(f.team.id,false);await f.engine.operation(f.team.id,id,'send',false);await assert.rejects(delivered(f.engine,id,'main','no','disabled'),/scope/);await f.engine.operation(f.team.id,id,'send',true);assert.equal((await delivered(f.engine,id,'main','yes','enabled')).state,'accepted');});
test('sidebar ordering is independent of docking and graph positions survive restart',async t=>{const f=await fixture(t),id=await f.engine.add(f.team.id,'C');const order=f.engine.snapshot().teams[0]!.order;await f.engine.reorder(f.team.id,id,f.child,false);await f.engine.graphPosition(f.team.id,id,222,333);await f.engine.dock(f.team.id,f.child,undefined,'hide');let team=f.engine.snapshot().teams[0]!;assert.deepEqual(team.order,order);assert.deepEqual(team.sidebarOrder,['main',id,f.child]);await f.engine.dispose();const e=new TeamEngine(f.path,f.host);await e.load();team=e.snapshot().teams[0]!;assert.deepEqual(team.graph?.[id],{x:222,y:333});assert.ok(team.hidden.includes(f.child));await e.dispose();});
test('reinstall reconciles presentation fields retained while an older release changes membership',async t=>{
 const f=await fixture(t);await f.engine.dock(f.team.id,f.child,'main','right');await f.engine.graphPosition(f.team.id,f.child,100,200);
 const saved=f.engine.snapshot(),team=saved.teams[0]!;team.members=team.members.filter(m=>m.sessionId!==f.child);team.members[0]!.targets=[];team.members.push({sessionId:'external',label:'Existing',owned:false,autoLink:false,targets:[],operations:['read']});team.order=['main','external'];team.hidden=[];team.sidebarOrder=['main',f.child];await f.engine.dispose();await writeFile(f.path,JSON.stringify(saved));
 await f.engine.dispose();const next=new TeamEngine(f.path,f.host);await next.load();const restored=next.snapshot().teams[0]!;assert.deepEqual(restored.sidebarOrder,['main','external']);assert.deepEqual(restored.graph,{});assert.equal(JSON.stringify(restored.dock).includes(f.child),false);assert.equal(JSON.stringify(restored.dock).includes('external'),true);assert.equal(restored.members[1]!.operations[0],'read');await next.dispose();
});

async function delivered(e:TeamEngine,...args:Parameters<TeamEngine['send']>){const msg=await e.send(...args);await e.settle(args[1]);return e.snapshot().messages.find(m=>m.id===msg.id)??msg;}

test('replacing a full pane keeps displaced membership and layout sizing; stale target cannot hide another pane',async t=>{
 const f=await fixture(t),e=f.engine,id=f.team.id,third=await e.add(id,'C'),fourth=await e.add(id,'D');
 const incoming=await e.add(id,'E','external',false);
 await e.dock(id,third,f.child,'right');await e.dock(id,fourth,third,'bottom');
 const before=e.snapshot().teams[0]!,members=structuredClone(before.members);
 await e.dock(id,incoming,third,'replace');const after=e.snapshot().teams[0]!;
 assert.deepEqual(after.members,members);assert.ok(after.hidden.includes(third));assert.ok(!after.hidden.includes(incoming));
 assert.deepEqual(after.dock,JSON.parse(JSON.stringify(before.dock).replace(JSON.stringify(third),JSON.stringify(incoming))));
 await assert.rejects(e.dock(id,third,'missing','replace'));
 await e.dock(id,third,incoming,'replace');assert.deepEqual(e.snapshot().teams[0]!.dock,before.dock);
});

test('a fifth sidebar conversation attaches and replaces in one operation, or remains unattached on a stale drop',async t=>{
 const f=await fixture(t),e=f.engine,id=f.team.id;
 await e.add(id,'C');await e.add(id,'D');
 await assert.rejects(e.add(id,'New','external',false,'no-such-slot'),/pane changed/);
 assert.equal(e.snapshot().teams[0]!.members.length,4);
 await e.add(id,'New','external',false,f.child);
 const team=e.snapshot().teams[0]!;assert.equal(team.members.length,5);assert.deepEqual(team.hidden,[f.child]);
 assert.deepEqual(team.members.at(-1)!.targets,[]);assert.equal(team.members.at(-1)!.owned,false);
});
