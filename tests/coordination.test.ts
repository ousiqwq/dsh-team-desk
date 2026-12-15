import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,mkdir,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {TeamEngine,parseState} from '../src/domain/engine.ts';
import {normalizeOptions,validatePolicy,policyBindings} from '../src/domain/coordination.ts';
import {presetFromTeam} from '../src/domain/preset-library.ts';
import type {NativeHost,Message} from '../src/domain/types.ts';
async function fixture(t:{after(fn:()=>Promise<void>):void}){
 const dir=await mkdtemp(join(tmpdir(),'coordination-')),file=join(dir,'state.json'),sent:Message[]=[],owned=new Set<string>();
 const host:NativeHost={owns:id=>owned.has(id),exists:async()=>true,create:async id=>{owned.add(id);},release:async id=>{owned.delete(id);},deliver:async m=>{sent.push(m);},brief:async()=>{},status:()=> 'idle',stopOwned:async()=>{}};
 const e=new TeamEngine(file,host);await e.load();const team=await e.create('A',dir,'T'),b=await e.add(team.id,'B'),c=await e.add(team.id,'C');await e.pause(team.id,false);
 t.after(async()=>{await e.dispose();await rm(dir,{recursive:true,force:true});});return {e,team,b,c,host,sent,file,dir};
}
async function policy(f:Awaited<ReturnType<typeof fixture>>,routes:any[]){
 const team=f.e.snapshot().teams[0]!,p=presetFromTeam(team),keys=Object.fromEntries(team.members.map((m,i)=>[m.sessionId,'member-'+(i+1)]));p.coordination={routes:routes.map(r=>({...r,from:keys[r.from],to:keys[r.to]}))};await f.e.configure(team.id,p,Object.fromEntries(Object.entries(keys).map(([id,key])=>[key,id])),team.configuration?.contextRevision??0);await f.e.pause(team.id,false);
}
test('direction and conditional events are enforced; priority grants no extra edge',async t=>{
 const f=await fixture(t);await f.e.scope(f.team.id,f.b,[],['send','read','wait']);await policy(f,[{from:'A',to:f.b,kinds:['event'],codes:['work.blocked'],priorities:['critical']}]);
 for(const options of [{},{kind:'event',code:'result.done',priority:'critical'},{kind:'event',code:'work.blocked',priority:'normal'}])await assert.rejects(delivered(f.e,'A',f.b,'event','no',options as any),/scope/);
 const msg=await delivered(f.e,'A',f.b,'event','yes',{kind:'event',code:'work.blocked',priority:'critical'});assert.equal(msg.delivery,'next-step');assert.equal(msg.wakeup,false);
 await assert.rejects(delivered(f.e,f.b,'A','reverse','reverse',{priority:'critical'}),/scope/);
});
test('explicit reply grant permits one correlated answer and no arbitrary reverse traffic',async t=>{
 const f=await fixture(t);await f.e.scope(f.team.id,f.b,[],['send','read']);
 await assert.rejects(delivered(f.e,'A',f.b,'question','unauthorized-grant',{allowReply:true}),/scope/);
 await policy(f,[{from:'A',to:f.b,allowReply:true}]);const msg=await delivered(f.e,'A',f.b,'question','question',{allowReply:true});
 await assert.rejects(delivered(f.e,f.b,'A','answer','no'),/scope/);
 assert.deepEqual(f.e.roster(f.b).find(m=>m.sessionId==='A')?.replyableRequests,[msg.id]);
 const reply=await delivered(f.e,f.b,'A','answer','answer',{kind:'reply',replyTo:msg.id});
 assert.deepEqual(f.e.roster(f.b).find(m=>m.sessionId==='A')?.replyableRequests,[]);assert.equal(reply.state,'accepted');
 assert.equal((await delivered(f.e,f.b,'A','answer','answer',{kind:'reply',replyTo:msg.id})).id,reply.id);
 await assert.rejects(delivered(f.e,f.b,'A','another','another',{kind:'reply',replyTo:msg.id}),/scope/);
});
test('independent recipient lane progresses while another native delivery is blocked',async t=>{
 const f=await fixture(t);let release!:()=>void,entered!:()=>void;const enteredPromise=new Promise<void>(r=>entered=r),blocked=new Promise<void>(r=>release=r);
 f.host.deliver=async m=>{if(m.target===f.b){entered();await blocked;}f.sent.push(m);};
 const slow=delivered(f.e,'A',f.b,'slow','slow');await enteredPromise;
 await Promise.race([delivered(f.e,'A',f.c,'fast','fast'),new Promise((_,reject)=>setTimeout(()=>reject(Error('blocked other lane')),1000))]);
 await f.e.rename(f.team.id,'still editable');assert.equal(f.sent.length,1);release();await slow;
});
test('queued priority is deterministic without interrupting the in-flight delivery',async t=>{
 const f=await fixture(t);let release!:()=>void,enter!:()=>void;const began=new Promise<void>(r=>enter=r),block=new Promise<void>(r=>release=r);
 f.host.deliver=async m=>{if(m.key==='first'){enter();await block;}f.sent.push(m);};
 const first=delivered(f.e,'A',f.b,'first','first');await began;
 const normal=delivered(f.e,'A',f.b,'normal','normal'),critical=delivered(f.e,'A',f.b,'urgent','urgent',{priority:'critical'});
 while(f.e.snapshot().messages.length<3)await new Promise(r=>setTimeout(r,1));release();await Promise.all([first,normal,critical]);assert.deepEqual(f.sent.map(m=>m.key),['first','urgent','normal']);
});
test('changed options cannot reuse an idempotency key; accepted is not a receipt',async t=>{
 const f=await fixture(t),m=await delivered(f.e,'A',f.b,'same','same',{kind:'notice'});
 assert.equal(m.wakeup,false);assert.equal(m.native,'queued');assert.equal(m.ack,undefined);
 await assert.rejects(delivered(f.e,'A',f.b,'same','same',{kind:'notice',priority:'high'}),/different content/);
 await assert.rejects(f.e.acknowledge(f.c,m.id),/scope/);await f.e.acknowledge(f.b,m.id,'reviewed');assert.equal(f.e.read('A')[0]!.ack?.note,'reviewed');
});
test('native acknowledgement raced with failed flush is not downgraded to uncertain',async t=>{
 const f=await fixture(t);f.host.deliver=async m=>{await f.e.receipt(m.id,'admitted');throw Error('flush timeout');};
 const m=await delivered(f.e,'A',f.b,'hello','hello');assert.equal(m.native,'admitted');assert.equal(m.state,'accepted');
});
test('recovery checks native history, preserving the same ID only when absent',async t=>{
 const f=await fixture(t);f.host.deliver=async()=>{throw Error('interrupted');};const m=await delivered(f.e,'A',f.b,'hello','hello');assert.equal(m.state,'uncertain');
 f.host.probe=async()=> 'queued';await f.e.reconcileMessage(f.team.id,m.id);assert.equal(f.e.read('A')[0]!.state,'accepted');assert.equal(f.sent.length,0);
 const second=await delivered(f.e,'A',f.b,'recover','recover');f.host.probe=async()=> 'absent';f.host.deliver=async x=>{f.sent.push(x);};await f.e.reconcileMessage(f.team.id,second.id);assert.equal(f.sent[0]!.id,second.id);
});
test('unknown delivery remains uncertain, while known queued recipients keep progressing',async t=>{
 const f=await fixture(t);f.host.deliver=async m=>{if(m.target===f.b)throw Error('offline');f.sent.push(m);};f.host.probe=async()=> 'unknown';await delivered(f.e,'A',f.b,'offline','off');await delivered(f.e,'A',f.c,'other','other');await f.e.flushDeliveries();assert.equal(f.e.read('A')[0]!.state,'uncertain');
 assert.deepEqual(f.sent.filter(m=>!m.system).map(m=>m.target),[f.c]);
 assert.equal(f.sent.filter(m=>m.system && m.code==='team_run_status' && m.target==='A').length,1);
 f.host.probe=async()=>'admitted';
 const failed=f.e.read('A')[0]!;
 await f.e.reconcileMessage(f.team.id,failed.id);
 assert.equal(f.e.memberInput(failed.id)?.native,'admitted');
 assert.ok(f.e.snapshot().events.some(e=>e.incident?.stage==='recovered'&&e.incident.input===failed.id));
});
test('shared values use compare-and-set and notifications commit with the new revision',async t=>{
 const f=await fixture(t);const results=await Promise.allSettled([f.e.updateShared('A','format',{value:1},0,'choose one','decision'),f.e.updateShared(f.b,'format',{value:2},0,'choose two','decision')]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);const state=f.e.snapshot();assert.equal(state.teams[0]!.shared![0]!.revision,1);assert.equal(state.messages.filter(m=>m.system).length,2);assert.ok(state.messages.every(m=>m.wakeup===false));
 const disk=JSON.parse(await readFile(f.file,'utf8'));assert.deepEqual(disk,state);
 await assert.rejects(f.e.updateShared(f.c,'format',3,0,'stale'),/REVISION_CONFLICT/);assert.equal(f.e.shared(f.c).values[0]!.revision,1);
});
test('member-local variables do not leak to peers or generate broadcasts',async t=>{
 const f=await fixture(t);const secret='private-local-value-not-for-peers';await f.e.updateShared('A','local',secret,0,'local only','value',true);assert.equal(f.e.shared(f.b).values.length,0);assert.equal(f.e.snapshot().messages.length,0);assert.ok(!f.e.context(f.b).includes(secret));
});
test('resource reports are versioned, deduplicated and distinguish observed from asserted',async t=>{
 const f=await fixture(t);for(const id of ['A',f.b,f.c])await f.e.subscribeResource(id,'*');await f.e.reportChange('A','/project/x','v1','write complete','native-file');await f.e.reportChange('A','/project/x','v1','repeat','native-file');await f.e.reportChange(f.b,'remote://debugger','v2','external change');
 assert.equal(f.e.shared(f.c).changes.length,2);assert.equal(f.e.shared(f.c).changes[1]!.origin,'reported');assert.equal(f.e.snapshot().messages.length,4);
});
test('failed snapshot commit exposes neither a shared update nor its notification',async t=>{
 const f=await fixture(t),before=f.e.snapshot();await rename(f.file,f.file+'.saved');await mkdir(f.file);
 await assert.rejects(f.e.updateShared('A','change',1,0,'disk test'));assert.deepEqual(f.e.snapshot(),before);assert.equal(f.sent.length,0);await rm(f.file,{recursive:true});await rename(f.file+'.saved',f.file);
});
test('detached then reattached conversations cannot read messages from the old team',async t=>{
 const f=await fixture(t);await delivered(f.e,'A',f.b,'old','old');await f.e.detach(f.team.id,f.b);await f.e.create(f.b,f.dir,'new team');assert.deepEqual(f.e.read(f.b),[]);
});
test('message pagination returns oldest unread page without dropping earlier entries',async t=>{
 const f=await fixture(t),state=f.e.snapshot(),epoch=state.teams[0]!.epoch!;state.messages=Array.from({length:150},(_,i)=>({id:'page'+i,key:'page'+i,teamId:f.team.id,epoch,sender:'A',target:f.b,text:'entry',time:i+1,state:'accepted'}));await f.e.dispose();await writeFile(f.file,JSON.stringify(state));await f.e.dispose();const next=new TeamEngine(f.file,f.host);await next.load();const first=next.read('A'),second=next.read('A',first.at(-1)!.time);assert.equal(first.length,100);assert.equal(first[0]!.time,1);assert.equal(second.length,50);await next.dispose();
});
test('preset replacement cancels queued prior work and rejects old reply tokens',async t=>{
 const f=await fixture(t);await policy(f,[{from:'A',to:f.b,allowReply:true}]);const m=await delivered(f.e,'A',f.b,'question','question',{allowReply:true});const before=f.e.snapshot().teams[0]!.epoch;await policy(f,[]);assert.notEqual(f.e.snapshot().teams[0]!.epoch,before);await f.e.scope(f.team.id,f.b,[],['send','read']);await assert.rejects(delivered(f.e,f.b,'A','late','late',{kind:'reply',replyTo:m.id}),/scope/);
});
test('v2 migrates with exact backup and no new sends; unsupported versions stay untouched',async t=>{
 const f=await fixture(t),old={...f.e.snapshot(),version:2};await f.e.dispose();await writeFile(f.file,JSON.stringify(old));await f.e.dispose();const next=new TeamEngine(f.file,f.host);await next.load();assert.deepEqual(JSON.parse(await readFile(f.file+'.pre-v6.json','utf8')),old);assert.equal(next.snapshot().version,6);assert.equal(f.sent.length,0);assert.ok(next.snapshot().teams.every(t=>t.paused));await next.dispose();
 assert.throws(()=>parseState({...old,version:99}),/Unsupported/);
});
test('policy export remaps native IDs and rejects reserved event and member injection',()=>{
 assert.deepEqual(policyBindings({routes:[{from:'A',to:'B',codes:['work.blocked']}]},{A:'worker',B:'checker'})?.routes?.[0],{from:'worker',to:'checker',codes:['work.blocked']});
 assert.throws(()=>validatePolicy({routes:[{from:'A',to:'B',codes:['system.done']}]},new Set(['A','B'])));
 for(const options of [{code:'system.done'},{priority:'urgent'},{ttlMs:0},{kind:'reply'},{kind:'notice',allowReply:true},{cancel:true}])assert.throws(()=>normalizeOptions(options as any));
});
test('expired queued messages are cancelled on restart without executing',async t=>{
 const f=await fixture(t),state=f.e.snapshot();state.messages=[{id:'expired',key:'expired',teamId:f.team.id,epoch:state.teams[0]!.epoch!,sender:'A',target:f.b,text:'old',time:1,expiresAt:2,state:'queued'}];await f.e.dispose();await writeFile(f.file,JSON.stringify(state));await f.e.dispose();const next=new TeamEngine(f.file,f.host);await next.load();await next.pause(f.team.id,false);await next.flushDeliveries();assert.equal(next.snapshot().messages[0]!.state,'cancelled');assert.equal(f.sent.length,0);await next.dispose();
});
test('revoking an outgoing edge also revokes previously issued reverse reply grants',async t=>{
 const f=await fixture(t);await f.e.scope(f.team.id,f.b,[],['send','read']);await policy(f,[{from:'A',to:f.b,allowReply:true}]);const m=await delivered(f.e,'A',f.b,'question','question',{allowReply:true});await f.e.connection(f.team.id,'A',f.b,false);await assert.rejects(delivered(f.e,f.b,'A','late','late',{kind:'reply',replyTo:m.id}),/scope/);
});
test('even ordinary reverse edges cannot forge reply correlation to nonexistent requests',async t=>{
 const f=await fixture(t);await assert.rejects(delivered(f.e,f.b,'A','forged','forged',{kind:'reply',replyTo:'missing'}),/scope/);assert.equal(f.sent.length,0);
});

async function delivered(e:TeamEngine,...args:Parameters<TeamEngine['send']>){const msg=await e.send(...args);await e.settle(args[1]);return e.snapshot().messages.find(m=>m.id===msg.id)??msg;}

test('a denied optional reply grant explains recovery without widening scope or publishing a message',async t=>{
 const f=await fixture(t),before=f.e.snapshot().messages.length;
 await assert.rejects(f.e.send('A',f.b,'ordinary request','same-key',{allowReply:true}),error=>{
  const e=error as {code:string;details:{reason:string;field:string;hint:string}};
  assert.equal(e.code,'ROUTE_DENIED');assert.equal(e.details.reason,'reply_grant_not_allowed');assert.equal(e.details.field,'options.allowReply');assert.match(e.details.hint,/Omit allowReply/);return true;
 });
 assert.equal(f.e.snapshot().messages.length,before);
 const denied=(await f.e.routePreview('A',f.b,{allowReply:true}));assert.equal(denied.allowed,false);assert.equal(denied.details?.reason,'reply_grant_not_allowed');
 const accepted=await delivered(f.e,'A',f.b,'ordinary request','same-key');assert.equal(accepted.state,'accepted');
 await f.e.connection(f.team.id,'A',f.b,false);const reverse=(await f.e.routePreview('A',f.b,{priority:'critical'}));assert.equal(reverse.allowed,false);assert.equal(reverse.details?.reason,'direction_not_allowed');
});

test('route diagnostics preserve exact kind, code and priority restrictions',async t=>{
 const f=await fixture(t);await policy(f,[{from:'A',to:f.b,kinds:['event'],codes:['audit.result'],priorities:['high']}]);
 for(const [options,reason] of [[{kind:'request'},'message_kind_not_allowed'],[{kind:'event',code:'other',priority:'high'},'route_code_not_allowed'],[{kind:'event',code:'audit.result',priority:'critical'},'priority_not_allowed']] as const){const p=(await f.e.routePreview('A',f.b,options));assert.equal(p.allowed,false);assert.equal(p.details?.reason,reason);await assert.rejects(f.e.send('A',f.b,'must not publish',reason,options),{code:'ROUTE_DENIED'});}
 assert.equal(f.e.snapshot().messages.length,0);const allowed=(await f.e.routePreview('A',f.b,{kind:'event',code:'audit.result',priority:'high'}));assert.equal(allowed.allowed,true);assert.equal(allowed.details,undefined);
});

import {replyAllowed} from '../src/domain/coordination.ts';
test('a route grants one ordinary request a reply after one hour and respects expiry, opt-out, revocation and retry',async t=>{
 const f=await fixture(t);await f.e.scope(f.team.id,f.b,[],['send','read']);await policy(f,[{from:'A',to:f.b,allowReply:true}]);
 const request=await delivered(f.e,'A',f.b,'one','one'),team=f.e.snapshot().teams[0]!,reply={kind:'reply' as const,replyTo:request.id};
 assert.equal(request.routeReply,true);assert.equal(request.allowReply,true);assert.equal((await f.e.send('A',f.b,'one','one')).id,request.id);
 assert.equal(replyAllowed(team,[request],f.b,'A',reply,request.time+3*3600000),true);
 assert.equal(replyAllowed(team,[request],f.b,'A',reply,request.expiresAt!),false);
 assert.equal(replyAllowed({...team,coordination:{routes:[]}},[request],f.b,'A',reply),false);
 const optOut=await delivered(f.e,'A',f.b,'two','two',{allowReply:false});
 await assert.rejects(f.e.send(f.b,'A','opt-out','x',{kind:'reply',replyTo:optOut.id}),/scope/);
 const results=await Promise.allSettled([f.e.send(f.b,'A','answer','q1',reply),f.e.send(f.b,'A','answer','q2',reply)]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);await f.e.settle('A');
});
test('threaded peer follow-ups use only incoming replies from the same peer and epoch',async t=>{
 const f=await fixture(t);
 const req=await delivered(f.e,'A',f.b,'count','k1');
 const response=await delivered(f.e,f.b,'A','four','k2',{kind:'reply',replyTo:req.id});
 const follow=await delivered(f.e,'A',f.b,'include appendix','k3',{kind:'reply',replyTo:response.id});
 const final=await delivered(f.e,f.b,'A','attached','k4',{kind:'reply',replyTo:follow.id});
 assert.equal(final.replyTo,follow.id);
 await assert.rejects(f.e.send('A',f.c,'foreign','k5',{kind:'reply',replyTo:response.id}),/outside collaboration scope/);
 await assert.rejects(f.e.send(f.b,'A','outgoing','k6',{kind:'reply',replyTo:response.id}),/outside collaboration scope/);
});
test('supervisor can distinguish interrupted, queued reply and admitted delivery, even after later traffic',async t=>{
 const f=await fixture(t),epoch=f.e.snapshot().teams[0]!.epoch!;
 const req=await delivered(f.e,'A',f.b,'count','request');
 const run={input:req.id,requests:[req.id],attempts:1,epoch,phase:'interrupted' as const,error:'STREAM_CLOSED'};
 await f.e.setSeatRun(f.b,run);
 const status=()=>f.e.roster('A').find(m=>m.sessionId===f.b)!.assignment!;
 assert.equal(status().phase,'interrupted');
 const reply=await delivered(f.e,f.b,'A','four','answer',{kind:'reply',replyTo:req.id});
 assert.equal(status().phase,'interrupted');
 await f.e.receipt(reply.id,'admitted');assert.equal(status().phase,'delivered');assert.equal(status().lastDelivery?.requestId,req.id);
 await f.e.setSeatRun(f.b,{...run,input:'later',requests:[],phase:'working'});assert.equal(status().phase,'working');assert.equal(status().lastDelivery?.replyId,reply.id);
});
test('an in-flight targeted wait returns the failed review and only its own outstanding request',async t=>{
 const f=await fixture(t),epoch=f.e.snapshot().teams[0]!.epoch!;
 const first=await delivered(f.e,'A',f.b,'check books','books');
 const second=await delivered(f.e,f.c,f.b,'check magazines','magazines');
 const wait=f.e.waitFor('A',3000,{requestId:first.id});
 const failure={reason:'review_context_overflow' as const,tool:'team_send_message'};
 const run={input:'team-desk:'+second.id,requests:[first.id,second.id],attempts:0,epoch,phase:'blocked' as const,reviewBlock:failure};
 await f.e.setSeatRun(f.b,run);
 assert.ok(f.e.reviewContext('A').includes(first.id));assert.ok(!f.e.reviewContext('A').includes(second.id));
 const stopped=await wait;
 assert.equal(stopped.reason,'blocked');assert.deepEqual(stopped.messages,[]);
 assert.deepEqual(stopped.block,{...failure,requestId:first.id,member:f.b,sequence:first.sequence});
 await assert.rejects(f.e.waitFor('A',0,{requestId:second.id}),/请求/);
 const accepted=await delivered(f.e,f.b,'A','checked','finish-books',{kind:'reply',replyTo:first.id});
 await f.e.receipt(accepted.id,'admitted');
 assert.deepEqual(f.e.seatRun(f.b)?.requests,[second.id]);assert.equal(f.e.reviewContext('A'),'');
 assert.equal((await f.e.waitFor(f.c,0,{requestId:second.id})).reason,'blocked');
 const reply=await delivered(f.e,f.b,f.c,'checked','finish-magazines',{kind:'reply',replyTo:second.id});
 await f.e.receipt(reply.id,'admitted');assert.equal(f.e.seatRun(f.b)?.phase,'delivered');assert.equal(f.e.seatRun(f.b)?.reviewBlock,undefined);
});
test('a legacy waiting run projects review evidence without writing, clears on a new input',async t=>{
 const f=await fixture(t),req=await delivered(f.e,'A',f.b,'catalog','request');
 const run={input:'team-desk:'+req.id,requests:[req.id],epoch:req.epoch!,attempts:0,phase:'awaiting-reply' as const};
 await f.e.setSeatRun(f.b,run);
 const disk=await readFile(f.file);
 f.e.projectReviewBlock(f.b,run,{tool:'read',reason:'auto_review_failed'});
 const page=f.e.managementState(f.team.id,'graph');
 assert.equal(page.teams[0]?.runs?.[f.b]?.phase,'blocked');
 assert.ok(page.messages.some(m=>m.id===req.id));
 assert.equal(f.e.snapshot().teams[0]?.runs?.[f.b]?.phase,'blocked');
 assert.equal((await f.e.waitFor('A',0,{requestId:req.id})).reason,'blocked');
 assert.deepEqual(await readFile(f.file),disk);
 await f.e.setSeatRun(f.b,{...run,input:'resume',phase:'working'});
 assert.equal(f.e.seatRun(f.b)?.phase,'working');
});

test('incident is atomic with a deduplicated supervisor and requester notice and survives later receipts',async t=>{
 const f=await fixture(t),epoch=f.e.membership('A')!.epoch!;
 const req=await delivered(f.e,f.b,f.c,'check library','library');
 const run={input:'team-desk:'+req.id,epoch,requests:[req.id],attempts:0,phase:'interrupted' as const,error:'AUTH'};
 const issue={stage:'attention' as const,code:'AUTH'};
 await f.e.setSeatRun(f.c,run,issue);await f.e.setSeatRun(f.c,run,issue);
 const disk=JSON.parse(await readFile(f.file,'utf8'));
 const alerts=disk.messages.filter((m:Message)=>m.code==='team_run_status');
 assert.deepEqual(new Set(alerts.map((m:Message)=>m.target)),new Set(['A',f.b]));
 assert.equal((await f.e.memberIncidents('A',f.c,req.id)).events[0]?.code,'AUTH');
 assert.equal((await f.e.memberIncidents(f.c,f.c,req.id)).events.length,1);
 assert.equal((await f.e.memberIncidents(f.b,f.c,req.id)).events.length,0);
 assert.equal(alerts.length,2);assert.equal(disk.events.filter((e:any)=>e.incident?.code==='AUTH').length,1);
 assert.ok(alerts.every((m:Message)=>m.system&&m.kind==='notice'&&m.wakeup&&m.text.includes('#'+req.sequence)));
 await f.e.receipt(alerts[0].id,'discarded');
 assert.equal(f.e.snapshot().events.filter(e=>e.incident).length,1);
 const reply=await delivered(f.e,f.c,f.b,'report','return',{kind:'reply',replyTo:req.id});
 await f.e.receipt(reply.id,'admitted');
 assert.equal(f.e.seatRun(f.c)?.phase,'delivered');
 assert.equal(f.e.snapshot().events.filter(e=>e.incident?.stage==='recovered').length,1);
});

test('restart records a cut-off live seat without waking the supervisor or replaying legacy work',async t=>{
 const f=await fixture(t),epoch=f.e.membership('A')!.epoch!;
 await f.e.setSeatRun(f.b,{trackedLive:true,input:'live-order',epoch,attempts:0,phase:'working',requests:[]});
 await f.e.setSeatRun(f.c,{input:'old-order',epoch,attempts:0,phase:'working',requests:[]});
 await f.e.dispose();
 const fresh=new TeamEngine(f.file,f.host);await fresh.load();t.after(()=>fresh.dispose());
 const events=fresh.snapshot().events.filter(e=>e.incident?.code==='HOST_RESTARTED');
 assert.equal(events.length,2);
 const notices=fresh.snapshot().messages.filter(m=>m.code==='team_run_status');
 assert.equal(notices.length,1);assert.equal(notices[0]?.sender,f.b);assert.equal(notices[0]?.target,'A');assert.equal(notices[0]?.wakeup,false);
});

test('an explicitly stopped supervisor still receives a fault notice without a new model turn',async t=>{
 const f=await fixture(t),epoch=f.e.membership('A')!.epoch!;
 const req=await delivered(f.e,'A',f.b,'sample','sample');
 await f.e.setSeatRun('A',{epoch,input:'manual',attempts:0,phase:'stopped',requests:[],error:'USER_STOP'});
 await f.e.setSeatRun(f.b,{epoch,input:req.id,attempts:0,phase:'interrupted',requests:[req.id]},
   {stage:'attention',code:'AUTH'});
 const msg=f.e.snapshot().messages.find(m=>m.code==='team_run_status' && m.target==='A');
 assert.ok(msg);assert.equal(msg.wakeup,false);
});

test('incident subscriptions apply to live orders, survive reload and count each recipient only once',async t=>{
 const f=await fixture(t), observer=await f.e.add(f.team.id,'Observer');
 const team=f.e.membership('A')!, epoch=team.epoch!;
 const original=await delivered(f.e,f.b,f.c,'verify catalog','check');
 const also=await delivered(f.e,'A',f.c,'verify receipts','receipts');
 const run={input:'team-desk:'+original.id,epoch,requests:[original.id,also.id],attempts:0,phase:'interrupted' as const,error:'AUTH'};
 const update=async(changes:Record<string,NonNullable<import('../src/domain/types.ts').Member['incidents']>>)=>{
   const live=f.e.membership('A')!,p=presetFromTeam(live);
   const bindings=Object.fromEntries(live.members.map((m,i)=>[p.members[i]!.key,m.sessionId]));
   for(const m of p.members)if(changes[bindings[m.key]!])m.incidents=changes[bindings[m.key]!]!;
   await f.e.configure(team.id,p,bindings,live.configuration?.contextRevision??0);
   assert.equal(f.e.membership('A')!.epoch,epoch);
 };
 await update({[observer]:{viewAll:true},[f.b]:{notifyAll:true},A:{notifyAll:false,notifyOwn:false}});
 await f.e.setSeatRun(f.c,run,{stage:'attention',code:'AUTH'});
 const notices=(code:string)=>f.e.snapshot().messages.filter(m=>m.code==='team_run_status' && (m.payload as any)?.reason===code);
 assert.deepEqual(notices('AUTH').map(m=>m.target),[f.b]);
 assert.deepEqual((notices('AUTH')[0]!.payload as any).requests,[original.id,also.id]);
 assert.equal((await f.e.memberIncidents(observer,f.c,original.id)).events.length,1);
 assert.equal((await f.e.memberIncidents(f.b,f.c,original.id)).events.length,0);
 await update({[observer]:{notifyAll:true,viewAll:false},[f.b]:{notifyOwn:true},A:{viewAll:false,notifyAll:false,notifyOwn:false}});
 const issue={stage:'attention' as const,code:'RATE_LIMIT'};
 await f.e.setSeatRun(f.c,run,issue);await f.e.setSeatRun(f.c,run,issue);
 assert.deepEqual(notices('RATE_LIMIT').map(m=>m.target).sort(),[observer,f.b].sort());
 assert.deepEqual((notices('RATE_LIMIT').find(m=>m.target===f.b)!.payload as any).requests,[original.id]);
 assert.equal((await f.e.memberIncidents('A',f.c)).events.length,0);
 assert.equal((await f.e.memberIncidents(observer,f.c)).events.length,0);
 const loaded=parseState(JSON.parse(await readFile(f.file,'utf8')));
 assert.deepEqual(presetFromTeam(loaded.teams[0]!).members.map(m=>m.incidents),presetFromTeam(f.e.membership('A')!).members.map(m=>m.incidents));
 const reply=await delivered(f.e,f.c,f.b,'done','reply',{kind:'reply',replyTo:original.id});
 await f.e.receipt(reply.id,'admitted');assert.deepEqual(f.e.seatRun(f.c)?.requests,[also.id]);
});

test('incident settings accept only the three boolean overrides',async t=>{
 const f=await fixture(t),p=presetFromTeam(f.team);
 for(const incidents of [{notifyAll:'false'},{future:true},null,[]]){
   await assert.rejects(f.e.savePreset({...p,members:p.members.map(m=>({...m,incidents}))}),/异常记录与通知/);
 }
});

test('a referenced follow-up is a new request with its own reply and idempotency key',async t=>{
 const f=await fixture(t);
 const initial=await delivered(f.e,'A',f.b,'Check catalog','open');
 const report=await delivered(f.e,f.b,'A','Checked','result',{replyTo:initial.id});
 const options={kind:'request',priority:'high',replyTo:report.id} as const;
 const follow=await delivered(f.e,'A',f.b,'Check missing entries too','follow',options);
 assert.equal(follow.kind,'request');assert.equal(follow.followUpTo,report.id);assert.equal(follow.replyTo,undefined);
 const canonical={kind:'request' as const,priority:'high' as const,followUpTo:report.id};
 assert.equal((await f.e.routePreview('A',f.b,canonical)).allowed,true);
 assert.equal((await f.e.send('A',f.b,follow.text,'follow',canonical)).id,follow.id);
 assert.equal(parseState(JSON.parse(await readFile(f.file,'utf8'))).messages.find(m=>m.id===follow.id)?.followUpTo,report.id);
 await assert.rejects(f.e.send('A',f.b,follow.text,'follow',{kind:'request',priority:'high'}),{code:'IDEMPOTENCY_CONFLICT'});
 assert.equal((await f.e.routePreview('A',f.c,options)).allowed,false);
 await assert.rejects(f.e.send('A',f.c,follow.text,'wrong-peer',options),{code:'INVALID_REPLY_REFERENCE'});
 await assert.rejects(f.e.send('A',f.b,follow.text,'outgoing',{...options,replyTo:initial.id}),{code:'INVALID_REPLY_REFERENCE'});
 const result=await delivered(f.e,f.b,'A','Two entries found','follow-result',{replyTo:follow.id});
 assert.equal(result.kind,'reply');assert.equal(result.replyTo,follow.id);
 assert.deepEqual((await f.e.query('A',{requestId:follow.id})).messages.map(m=>m.id),[result.id]);
});

test('a referenced request never spends a one-way reply grant',async t=>{
 const f=await fixture(t);
 await f.e.scope(f.team.id,f.b,[],['send','read','wait']);await policy(f,[{from:'A',to:f.b,allowReply:true}]);
 const task=await delivered(f.e,'A',f.b,'Check','task');
 const more={kind:'request' as const,replyTo:task.id};
 assert.equal((await f.e.routePreview(f.b,'A',more)).allowed,false);
 await assert.rejects(f.e.send(f.b,'A','New job','denied',more),{code:'ROUTE_DENIED'});
 const reply=await delivered(f.e,f.b,'A','Done','real-reply',{replyTo:task.id});assert.equal(reply.kind,'reply');
 await assert.rejects(f.e.send(f.b,'A','Again','no-grant-left',{replyTo:task.id}),{code:'ROUTE_DENIED'});
});

test('ambiguous references and invalid event codes give actionable errors',()=>{
 assert.throws(()=>normalizeOptions({kind:'request',replyTo:'a',followUpTo:'b'}),{code:'INVALID_REPLY_REFERENCE'});
 assert.throws(()=>normalizeOptions({kind:'notice',replyTo:'a'}),{code:'INVALID_REPLY_REFERENCE'});
 assert.throws(()=>normalizeOptions({kind:'reply'}),{code:'INVALID_REPLY_REFERENCE'});
 assert.throws(()=>normalizeOptions({kind:'request',code:'batch-A-D'}),/小写.*taskId/);
});

test('new waits ignore outgoing history, while an explicit historical cursor still works',async t=>{
 const {e,b}=await fixture(t);
 const order=await delivered(e,'A',b,'order','order');
 assert.deepEqual(await e.wait('A',undefined,10),[]);
 assert.deepEqual((await e.waitFor('A',10,{})).messages,[]);
 assert.equal((await e.wait('A',0,10))[0]?.id,order.id);
 const waiting=e.wait('A',undefined,1000);
 const reply=await delivered(e,b,'A','answer','answer',{kind:'reply',replyTo:order.id});
 assert.deepEqual((await waiting).map(m=>m.id),[reply.id]);
});

test('a staged configuration drains a known assignment and its published reply before switching',async t=>{
 const {e,host,b,c,team}=await fixture(t);
 const original=await delivered(e,'A',b,'order','order');await e.receipt(original.id,'admitted');
 const epoch=e.membership('A')!.epoch!;
 await e.setSeatRun(b,{epoch,input:'order',requests:[original.id],phase:'working',attempts:0});
 let busy=true;host.status=id=>busy&&id===b?'running':'idle';
 const p=e.snapshot().presets.find(p=>p.id==='work-review')!;
 assert.equal((await e.applyPreset(team.id,p.id,p.revision,{work:'A',review:c})).pending,true);
 busy=false;
 await e.flushPending();assert.equal(e.membership('A')!.epoch,epoch);
 await assert.rejects(e.send('A',b,'new work','new'),/paused/);
 const answer=await delivered(e,b,'A','answer','answer',{kind:'reply',replyTo:original.id});
 await e.flushPending();assert.equal(e.membership('A')!.epoch,epoch);
 await e.receipt(answer.id,'admitted');await Promise.all([e.flushPending(),e.flushPending()]);
 assert.notEqual(e.membership('A')!.epoch,epoch);
 assert.equal(e.snapshot().events.filter(x=>x.kind==='configuration').length,1);
 assert.equal(e.memberInput(answer.id)?.native,'admitted');
});

test('cancelling before the pending configuration is claimed wins against a concurrent sweep',async t=>{
 const {e,host,b,team}=await fixture(t),epoch=e.membership('A')!.epoch;
 let busy=true;host.status=()=>busy?'running':'idle';
 await e.applyPreset(team.id,'work-review',1,{work:'A',review:b});
 busy=false;await Promise.all([e.cancelPending(team.id),e.flushPending()]);
 assert.equal(e.membership('A')!.epoch,epoch);assert.equal(e.membership('A')!.pending,undefined);
 assert.equal(e.snapshot().events.filter(x=>x.kind==='configuration').length,0);
});

test('a discarded receipt arriving inside the delivery cannot be retried by reconciliation',async t=>{
 const {e,host,b}=await fixture(t);let deliveries=0,probes=0;
 host.deliver=async m=>{if(!m.system){deliveries++;await e.receipt(m.id,'discarded');}return 'queued';};
 host.probe=async()=>{probes++;return 'absent';};
 const order=await delivered(e,'A',b,'order','order');await e.flushDeliveries();
 assert.deepEqual([e.memberInput(order.id)?.state,e.memberInput(order.id)?.native,deliveries,probes],['cancelled','discarded',1,0]);
});

test('a transport failure consumes a dispatch attempt but frees its wake reservation once absence is proven',async t=>{
 const {e,host,b,team}=await fixture(t);let calls=0;host.probe=async()=>'absent';
 host.deliver=async m=>{if(!m.system&&++calls===1)throw Error('before insertion');return 'queued';};
 await e.configureBudget(team.id,{wakeups:1,mode:'pause'});
 const m=await delivered(e,'A',b,'order','order');
 assert.equal(e.membership('A')!.budget!.usedWakeups,0);
 await e.reconcileMessage(team.id,m.id);await e.receipt(m.id,'admitted');
 const budget=e.membership('A')!.budget!;
 assert.deepEqual([budget.usedDispatches,budget.usedWakeups,calls,e.membership('A')!.paused],[2,1,2,false]);
});

test('restoring a legacy dispatching/discarded record keeps the team active and the message terminal',async t=>{
 const {e,team,b,dir,host,sent}=await fixture(t);
 const msg=await delivered(e,'A',b,'request','request');
 const snapshot=e.snapshot(),legacy=snapshot.messages.find(m=>m.id===msg.id)!;
 legacy.state='dispatching';legacy.native='discarded';
 await e.dispose();const file=join(dir,'legacy.json');await writeFile(file,JSON.stringify(snapshot));
 const restored=new TeamEngine(file,host);let probes=0;host.probe=async()=>{probes++;return 'absent';};
 try{
  await restored.load();await restored.flushDeliveries();
  assert.equal(restored.membership('A')?.paused,false);
  assert.equal(restored.memberInput(msg.id)?.state,'cancelled');
  assert.equal(sent.filter(m=>m.id===msg.id).length,1);assert.equal(probes,0);
  assert.equal(restored.membership('A')?.id,team.id);
 }finally{await restored.dispose();}
});

test('archiving a delivered reply preserves bidirectional follow-ups and rejects a different peer',async t=>{
 const {e,b,c,team}=await fixture(t);
 const order=await delivered(e,'A',b,'order','order');
 const reply=await delivered(e,b,'A','result','result',{kind:'reply',replyTo:order.id,ttlMs:1000});
 await e.receipt(reply.id,'admitted');
 await new Promise(r=>setTimeout(r,1050));
 await e.archive(team.id,Date.now());assert.equal(e.memberInput(reply.id),undefined);
 const follow={kind:'request' as const,replyTo:reply.id};
 assert.equal((await e.routePreview('A',b,follow)).allowed,true);
 assert.equal((await e.routePreview('A',c,follow)).allowed,false);
 const next=await delivered(e,'A',b,'continue','follow',follow);
 assert.equal(next.followUpTo,reply.id);assert.equal(next.replyTo,undefined);
});

test('an interrupted second assignment has the same scoped history before and after archive',async t=>{
 const {e,team,b,c}=await fixture(t),d=await e.add(team.id,'D');
 const done=await delivered(e,b,c,'first','first'),open=await delivered(e,d,c,'second','second');
 const run={epoch:e.membership('A')!.epoch!,input:'turn',requests:[done.id,open.id],phase:'working' as const,attempts:0};
 await e.setSeatRun(c,run);const answer=await delivered(e,c,b,'done','done',{replyTo:done.id});await e.receipt(answer.id,'admitted');
 await e.setSeatRun(c,{...run,phase:'interrupted',error:'AUTH'},{stage:'attention',code:'AUTH'});
 const notices=e.snapshot().messages.filter(m=>m.code==='team_run_status'&&(m.payload as any).reason==='AUTH');
 assert.deepEqual(notices.map(m=>m.target).sort(),['A',d].sort());
 assert.ok(notices.every(m=>JSON.stringify((m.payload as any).requests)===JSON.stringify([open.id])));
 const wait=await e.waitFor(d,0,{requestId:open.id});assert.equal(wait.reason,'interrupted');assert.equal(wait.issue?.code,'AUTH');
 const before=await e.memberIncidents('A',c,open.id);assert.equal(before.events.length,1);
 await new Promise(r=>setTimeout(r,5));await e.archive(team.id,Date.now());
 assert.deepEqual(await e.memberIncidents('A',c,open.id),before);
 assert.deepEqual((await e.memberIncidents(b,c,open.id)).events,[]);
});

test('a reply in the native inbox suppresses a tail retry until the recipient admits it',async t=>{
 const {e,b}=await fixture(t),epoch=e.membership('A')!.epoch!;
 const assignment=await delivered(e,'A',b,'prepare','tail-order');
 const reply=await delivered(e,b,'A','ready','tail-result',{replyTo:assignment.id});
 await e.setSeatRun(b,{trackedLive:true,input:assignment.id,epoch,requests:[assignment.id],attempts:0,phase:'interrupted',error:'TRANSPORT'},{stage:'retrying',code:'TRANSPORT'});
 assert.equal(e.seatRun(b)?.phase,'reply-pending');
 assert.equal(e.snapshot().messages.filter(m=>m.code==='team_run_status').length,0);
 await e.receipt(reply.id,'admitted');
 assert.equal(e.seatRun(b)?.phase,'delivered');
 assert.equal(e.seatRun(b)?.lastDelivery?.replyId,reply.id);
});
test('a discarded pending reply is not reported as delivered or left waiting',async t=>{
 const {e,b}=await fixture(t),epoch=e.membership('A')!.epoch!;
 const q=await delivered(e,'A',b,'prepare','discard-order');
 const reply=await delivered(e,b,'A','ready','discard-result',{replyTo:q.id});
 await e.setSeatRun(b,{input:q.id,epoch,requests:[q.id],attempts:0,phase:'awaiting-reply'});
 assert.equal(e.seatRun(b)?.phase,'reply-pending');
 await e.receipt(reply.id,'discarded');
 assert.equal(e.seatRun(b)?.phase,'interrupted');
 assert.equal(e.seatRun(b)?.error,'MESSAGE_DISCARDED');
});
test('a queued response to one request does not suppress another unfinished request',async t=>{
 const {e,b}=await fixture(t),epoch=e.membership('A')!.epoch!;
 const q=await delivered(e,'A',b,'first','q1'),more=await delivered(e,'A',b,'second','q2');
 await delivered(e,b,'A','ready','a1',{replyTo:q.id});
 await e.setSeatRun(b,{input:more.id,epoch,requests:[q.id,more.id],attempts:0,phase:'interrupted',error:'TRANSPORT'},{stage:'retrying',code:'TRANSPORT'});
 assert.equal(e.seatRun(b)?.openIssue?.issue.stage,'retrying');
});
test('a host loss during retry delay terminates the timer once without replaying the request',async t=>{
 const {e,b,file,host}=await fixture(t),epoch=e.membership('A')!.epoch!;
 const q=await delivered(e,'A',b,'check','retry-order');
 await e.setSeatRun(b,{trackedLive:true,input:q.id,epoch,requests:[q.id],attempts:0,phase:'interrupted',error:'TRANSPORT'},{stage:'retrying',code:'TRANSPORT'});
 await e.dispose();
 for(let i=0;i<2;i++){
  const after=new TeamEngine(file,host);await after.load();
  try{
   assert.equal(after.seatRun(b)?.openIssue?.issue.stage,'stopped');
   assert.equal(after.seatRun(b)?.error,'HOST_RESTARTED');
   assert.equal(after.snapshot().events.filter(x=>x.incident?.code==='HOST_RESTARTED').length,1);
   assert.equal((await after.waitFor('A',0,{requestId:q.id})).reason,'interrupted');
  }finally{await after.dispose();}
 }
});
test('pause ends current tracking and pending retries without waking, replaying or cancelling native work',async t=>{
 const {e,b,c,team}=await fixture(t),epoch=e.membership('A')!.epoch!;
 const a=await delivered(e,'A',b,'one','one'),d=await delivered(e,'A',c,'two','two');
 await e.setSeatRun(b,{trackedLive:true,epoch,input:a.id,attempts:0,phase:'interrupted',requests:[a.id],error:'TRANSPORT'},{stage:'retrying',code:'TRANSPORT'});
 await e.setSeatRun(c,{trackedLive:true,epoch,input:d.id,attempts:0,phase:'working',requests:[d.id]});
 const count=e.snapshot().messages.length;
 await e.pause(team.id,true);await e.pause(team.id,false);
 assert.equal(e.snapshot().messages.length,count);
 for(const id of [b,c]){
  assert.equal(e.seatRun(id)?.phase,'stopped');
  assert.equal(e.seatRun(id)?.openIssue?.issue.code,'TEAM_PAUSED');
 }
 const ack=await delivered(e,c,'A','finished','after-resume',{replyTo:d.id});
 await e.receipt(ack.id,'admitted');
 assert.equal(e.seatRun(c)?.phase,'delivered');
});
