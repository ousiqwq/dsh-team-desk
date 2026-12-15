import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {TeamEngine} from '../src/domain/engine.ts';import type {NativeHost} from '../src/domain/types.ts';import {WORKER_PROMPT,REVIEWER_PROMPT,renderInstructions} from '../src/presets/work-review.ts';
async function setup(t:{after(fn:()=>Promise<void>):void}){
 const dir=await mkdtemp(join(tmpdir(),'team-preset-')),file=join(dir,'state.json'),owned=new Set<string>(),existing=new Set(['main','other']);const briefs:{id:string;text:string;wakeup:boolean}[]=[];let fail=false,busy=false;
 const host:NativeHost={owns:id=>owned.has(id),async exists(id){return existing.has(id);},async create(id){existing.add(id);owned.add(id);},async release(id){owned.delete(id);},async deliver(){},async brief(id,text,wakeup){if(fail&&wakeup)throw Error('Interrupted native delivery');briefs.push({id,text,wakeup});},status(){return busy?'running':'idle';},async stopOwned(){}};
 const engine=new TeamEngine(file,host);await engine.load();const team=await engine.create('main',dir,'Test');t.after(async()=>{await engine.dispose();await rm(dir,{recursive:true,force:true});});
 const input={goal:'Calculate total',criteria:'Total must match input',worker:'main',workerPrompt:WORKER_PROMPT,reviewerPrompt:REVIEWER_PROMPT};return {engine,team,input,host,briefs,file,owned,fail:()=>{fail=true;},busy:()=>{busy=true;}};
}
test('preset is explicit, preparation creates one native peer and makes no model call',async t=>{const f=await setup(t);assert.equal(f.engine.snapshot().teams[0]!.briefing,undefined);const b=await f.engine.prepareWorkReview(f.team.id,f.input);assert.equal(b.worker,'main');assert.notEqual(b.reviewer,'main');assert.equal(f.owned.size,1);assert.deepEqual(f.briefs,[]);assert.ok(f.engine.snapshot().teams[0]!.paused);assert.match(b.instructions[0]!.text,/main/);assert.ok(b.instructions[1]!.text.includes(b.reviewer));});
test('reviewer context is queued without wakeup before worker starts; double start is idempotent',async t=>{const f=await setup(t);const b=await f.engine.prepareWorkReview(f.team.id,f.input);await Promise.all([f.engine.startBriefing(f.team.id),f.engine.startBriefing(f.team.id)]);assert.deepEqual(f.briefs.map(x=>[x.id,x.wakeup]),[[b.reviewer,false],['main',true]]);assert.equal(f.engine.snapshot().teams[0]!.briefing!.state,'started');assert.equal(f.engine.snapshot().teams[0]!.paused,false);});
test('roles can be reversed using existing members without taking their ownership',async t=>{const f=await setup(t);await f.engine.add(f.team.id,'Existing','other');const b=await f.engine.prepareWorkReview(f.team.id,{...f.input,worker:'other',reviewer:'main'});assert.equal(f.owned.size,0);assert.equal(b.worker,'other');assert.equal(b.reviewer,'main');});
test('duplicate preparation cannot create extra conversations, unrelated scopes stay unchanged',async t=>{const f=await setup(t);await f.engine.add(f.team.id,'Existing','other');const before=f.engine.snapshot().teams[0]!.members[1]!;const results=await Promise.allSettled([f.engine.prepareWorkReview(f.team.id,f.input),f.engine.prepareWorkReview(f.team.id,f.input)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.owned.size,1);assert.deepEqual(f.engine.snapshot().teams[0]!.members.find(m=>m.sessionId==='other'),before);});
test('partial start is uncertain, pauses communication and is never auto-replayed',async t=>{const f=await setup(t);await f.engine.prepareWorkReview(f.team.id,f.input);f.fail();const b=await f.engine.startBriefing(f.team.id);assert.equal(b.state,'uncertain');assert.equal(f.briefs.length,1);await assert.rejects(f.engine.startBriefing(f.team.id),/不确定/);await f.engine.dispose();const next=new TeamEngine(f.file,f.host);await next.load();assert.ok(next.snapshot().teams[0]!.paused);assert.equal(f.briefs.length,1);await next.dispose();});
test('prepared briefing survives restart; interrupted starting becomes uncertain',async t=>{const f=await setup(t);await f.engine.prepareWorkReview(f.team.id,f.input);await f.engine.dispose();const next=new TeamEngine(f.file,f.host);await next.load();assert.equal(next.snapshot().teams[0]!.briefing!.state,'prepared');await next.dispose();const state=JSON.parse(await readFile(f.file,'utf8'));state.teams[0].briefing.state='starting';await f.engine.dispose();await writeFile(f.file,JSON.stringify(state));await f.engine.dispose();const restored=new TeamEngine(f.file,f.host);await restored.load();assert.equal(restored.snapshot().teams[0]!.briefing!.state,'uncertain');assert.deepEqual(f.briefs,[]);await restored.dispose();});
test('invalid peer, blank task and busy sessions are rejected before creating members',async t=>{const f=await setup(t);await assert.rejects(f.engine.prepareWorkReview(f.team.id,{...f.input,reviewer:'main'}));await assert.rejects(f.engine.prepareWorkReview(f.team.id,{...f.input,goal:' '}));await assert.rejects(f.engine.prepareWorkReview(f.team.id,{...f.input,reviewer:'outside'}));f.busy();await assert.rejects(f.engine.prepareWorkReview(f.team.id,f.input));assert.equal(f.owned.size,0);});
test('detaching a prepared participant prevents later prompt injection',async t=>{const f=await setup(t);const b=await f.engine.prepareWorkReview(f.team.id,f.input);await f.engine.detach(f.team.id,b.reviewer);await f.engine.add(f.team.id,'Reviewer',b.reviewer);await assert.rejects(f.engine.startBriefing(f.team.id),/移出/);assert.deepEqual(f.briefs,[]);});
test('template values are not recursively expanded',()=>{assert.equal(renderInstructions('{{goal}} / {{criteria}} / {{peer}}','literal {{peer}}','literal $&','address'),'literal {{peer}} / literal $& / address');});

test('whole-team archive reservations hold membership stable and release even after native refusal',async t=>{
 const {engine,team,host}=await setup(t);
 const child=await engine.add(team.id,'work');
 await assert.rejects(engine.withArchiveGroup(child,async()=>{}),/主会话/);
 await assert.rejects(engine.withArchiveGroup(team.anchor,async ids=>{
   assert.deepEqual(ids,[team.anchor,child]);
   await assert.rejects(engine.detach(team.id,child),/归档/);
   throw Error('active member');
 }),/active member/);
 await engine.detach(team.id,child);
 assert.deepEqual(await engine.withArchiveGroup(child,async ids=>ids),[child]);
 assert.deepEqual(await engine.withArchiveGroup(team.anchor,async ids=>ids),[team.anchor]);
 assert.ok(await host.exists(child));
});

test('native batch holds both complete teams and rejects a split workspace before committing',async t=>{
 const {engine,team,file}=await setup(t);
 const a=await engine.add(team.id,'A');
 const second=await engine.create('other',join(file,'..'),'Second');
 const b=await engine.add(second.id,'B');
 const ids=['main',a,'other',b];
 let commits=0;
 await assert.rejects(engine.withArchiveBatch(['main',a,'other'],['main','other'],async()=>++commits),/跨工作区/);
 assert.equal(commits,0);
 await engine.withArchiveBatch(ids,ids,async()=>{
   await assert.rejects(engine.withArchiveGroup('main',async()=>{}),/归档操作进行中/);
   await assert.rejects(engine.withArchiveGroup('other',async()=>{}),/归档操作进行中/);
   commits++;
 });
 assert.equal(commits,1);
 assert.equal(await engine.withArchiveGroup('main',async group=>group.length),2);
});
