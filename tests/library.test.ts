import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {TeamEngine} from '../src/domain/engine.ts';import type {NativeHost} from '../src/domain/types.ts';import {blankPreset,defaultPresets,presetFromTeam,validatePreset,teamRouting} from '../src/domain/preset-library.ts';
async function fixture(t:{after(fn:()=>Promise<void>):void}){const dir=await mkdtemp(join(tmpdir(),'team-library-')),file=join(dir,'state.json'),owned=new Set<string>(),existing=new Set(['main','peer']),busy=new Set<string>(),calls:{id:string;text:string;wakeup:boolean}[]=[];let fail=false;const host:NativeHost={owns:id=>owned.has(id),exists:async id=>existing.has(id),create:async id=>{owned.add(id);existing.add(id);},release:async id=>{owned.delete(id);},deliver:async()=>{},brief:async(id,text,wakeup)=>{calls.push({id,text,wakeup});if(fail)throw Error('delivery interrupted');},status:id=>busy.has(id)?'running':'idle',stopOwned:async()=>{}};const e=new TeamEngine(file,host);await e.load();await e.savePreset(blankPreset());const team=await e.create('main',dir,'Current',false);t.after(async()=>{await e.dispose();await rm(dir,{recursive:true,force:true});});return {e,team,dir,file,owned,busy,calls,host,fail:()=>{fail=true;}};}
test('library is independent, versioned and rejects stale edits without mutating applied teams',async t=>{const f=await fixture(t),p=f.e.snapshot().presets[0]!;await f.e.applyPreset(f.team.id,p.id,p.revision,{work:'main'});const before=f.e.snapshot().teams[0];const edit=await f.e.savePreset({...p,name:'Updated'},p.revision);assert.equal(edit.revision,2);assert.deepEqual(f.e.snapshot().teams[0],before);await assert.rejects(f.e.savePreset({...p,name:'stale'},1),/修改/);await f.e.removePreset(p.id,2);assert.deepEqual(f.e.snapshot().teams[0],before);assert.deepEqual(f.calls,[]);});
test('apply and switch park surplus members and preserve layout, ownership and all history',async t=>{const f=await fixture(t),p=f.e.snapshot().presets[0]!;await f.e.applyPreset(f.team.id,p.id,1,{work:'main'});const before=f.e.snapshot().teams[0]!,peer=before.configuration!.bindings.review!;assert.equal(f.owned.size,1);assert.equal(before.hidden.includes(peer),true);await f.e.dock(f.team.id,peer,'main','right');const q=await f.e.savePreset({...p,id:'solo',name:'Solo',members:[{...p.members[0]!,targets:[]}]});await f.e.applyPreset(f.team.id,q.id,q.revision,{work:'main'});const after=f.e.snapshot().teams[0]!;assert.equal(after.members.find(m=>m.sessionId===peer)!.active,false);assert.ok(after.hidden.includes(peer));assert.equal(f.owned.size,1);assert.equal(f.e.context(peer),'');await assert.rejects(f.e.send(peer,'main','outside','key'),/scope/);await f.e.applyPreset(f.team.id,p.id,1,{work:'main',review:peer});assert.equal(f.owned.size,1);assert.ok(f.e.snapshot().teams[0]!.hidden.includes(peer));assert.deepEqual(f.calls,[]);});
test('busy preset switch stages atomically and applies once idle without waking models',async t=>{const f=await fixture(t);f.busy.add('main');const r=await f.e.applyPreset(f.team.id,'work-review',1,{work:'main'});assert.equal(r.pending,true);assert.equal(f.e.snapshot().teams[0]!.members.length,1);await f.e.flushPending();assert.equal(f.owned.size,0);await assert.rejects(f.e.pause(f.team.id,false),/待切换/);f.busy.clear();await Promise.all([f.e.flushPending(),f.e.flushPending()]);assert.equal(f.owned.size,1);assert.equal(f.e.snapshot().teams[0]!.pending,undefined);assert.deepEqual(f.calls,[]);});
test('restart retains pending snapshot but requires explicit reapply, never autostarts',async t=>{const f=await fixture(t);f.busy.add('main');await f.e.applyPreset(f.team.id,'work-review',1,{work:'main'});f.busy.clear();await f.e.dispose();const restored=new TeamEngine(f.file,f.host);await restored.load();await restored.flushPending();assert.match(restored.snapshot().teams[0]!.pending!.error!,/重启/);assert.equal(f.owned.size,0);await restored.dispose();});
test('native context changes per member and empty presets do not introduce work roles',async t=>{const f=await fixture(t);await f.e.applyPreset(f.team.id,'work-review',1,{work:'main'});const c=f.e.snapshot().teams[0]!.configuration!,peer=c.bindings.review!;assert.match(teamRouting(f.e.membership('main'),'main'),/推进任务/);assert.match(teamRouting(f.e.membership(peer),peer),/独立监督与检查/);assert.equal(f.e.context('unrelated'),'');await f.e.applyPreset(f.team.id,'free-team',1,{main:'main',peer});assert.doesNotMatch(f.e.context('main'),/推进任务|本成员的协作提示词/);assert.match(f.e.context('main'),/先前版本/);});
test('invalid bindings and stale versions reject before creating or altering any session',async t=>{const f=await fixture(t);const before=f.e.snapshot();for(const bindings of [{work:'peer'},{work:'main',review:'main'},{work:'outside'},{work:'main',unknown:'peer'}])await assert.rejects(f.e.applyPreset(f.team.id,'work-review',1,bindings));await assert.rejects(f.e.applyPreset(f.team.id,'work-review',2,{work:'main'}));assert.deepEqual(f.e.snapshot(),before);assert.equal(f.owned.size,0);});
test('local edits mark a custom configuration and can be saved as a portable preset',async t=>{const f=await fixture(t);await f.e.applyPreset(f.team.id,'work-review',1,{work:'main'});await f.e.memberPrompt(f.team.id,'main','Local instruction');await f.e.rename(f.team.id,'Local name','main');const team=f.e.snapshot().teams[0]!;assert.equal(team.configuration!.modified,true);const portable=presetFromTeam(team);assert.equal(portable.members[0]!.prompt,'Local instruction');assert.ok(portable.members.every(m=>m.key!==m.label));assert.ok(!JSON.stringify(portable).includes(team.configuration!.bindings.review!));validatePreset(portable);});
test('v1 migration backs up exact old state, keeps briefings and never replays instructions',async t=>{const f=await fixture(t),old={...f.e.snapshot(),version:1} as Record<string,unknown>;delete old.presets;delete old.events;await f.e.dispose();await writeFile(f.file,JSON.stringify(old));await f.e.dispose();const e=new TeamEngine(f.file,f.host);await e.load();assert.equal(e.snapshot().version,6);assert.equal(e.snapshot().presets.length,3);assert.deepEqual(JSON.parse(await readFile(f.file+'.pre-v6.json','utf8')),old);assert.deepEqual(f.calls,[]);await e.dispose();});
test('newer schema and invalid portable presets fail closed without overwriting data',async t=>{const f=await fixture(t);const future=JSON.stringify({...f.e.snapshot(),version:99});await f.e.dispose();await writeFile(f.file,future);await assert.rejects(new TeamEngine(f.file,f.host).load(),/Unsupported/);assert.equal(await readFile(f.file,'utf8'),future);for(const p of [{...defaultPresets()[0],entry:'missing'},{...defaultPresets()[0],members:[]}])assert.throws(()=>validatePreset(p));});
test('retries of the same application request never create duplicate conversations',async t=>{const f=await fixture(t);await Promise.all([f.e.applyPreset(f.team.id,'work-review',1,{work:'main'},false,'request-one'),f.e.applyPreset(f.team.id,'work-review',1,{work:'main'},false,'request-one')]);assert.equal(f.owned.size,1);assert.equal(f.e.snapshot().events.filter(e=>e.kind==='configuration').length,1);await f.e.dispose();const restarted=new TeamEngine(f.file,f.host);await restarted.load();await restarted.applyPreset(f.team.id,'work-review',1,{work:'main'},false,'request-one');assert.equal(f.owned.size,1);await restarted.dispose();});

test('preset persona rules apply before start, remain optional, and unchanged edits preserve manual choices',async t=>{
 const f=await fixture(t);let prepared=0,applied=0;f.host.preparePersonas=async requests=>{prepared++;assert.equal(requests.length,2);return requests;};f.host.applyPersonas=async()=>{assert.equal(f.calls.length,0);applied++;};
 const p=structuredClone(defaultPresets()[0]!);p.id='souls';p.members[0]!.soul={persona:{mode:'persona',personaId:'demo-a'},children:{mode:'parent'}};p.members[1]!.soul={persona:{mode:'none'},children:{mode:'persona',personaId:'demo-b'}};
 const saved=await f.e.savePreset(p);assert.equal(f.e.snapshot().version,7);assert.equal(JSON.parse(await readFile(f.file+'.pre-v7.json','utf8')).version,6);await f.e.applyPreset(f.team.id,saved.id,saved.revision,{work:'main'});assert.equal(applied,1);const team=f.e.snapshot().teams[0]!,captured=presetFromTeam(team);assert.deepEqual(captured.members[0]!.soul,p.members[0]!.soul);
 captured.name='Only renamed';await f.e.configure(team.id,captured,team.configuration!.bindings,team.configuration!.contextRevision);assert.equal(applied,1);assert.equal(prepared,1);
 const invalid=structuredClone(p);invalid.members[0]!.soul={persona:{mode:'parent'}};assert.throws(()=>validatePreset(invalid));
 delete f.host.preparePersonas;delete f.host.applyPersonas;await f.e.applyPreset(team.id,saved.id,saved.revision,team.configuration!.bindings);assert.equal(applied,1);
});

test('idle-to-running race preserves current-edit semantics when pending configuration resumes',async t=>{
 const f=await fixture(t);let applications=0;f.host.preparePersonas=async requests=>requests;f.host.applyPersonas=async()=>{applications++;};
 const p=structuredClone(defaultPresets()[0]!);p.id='race-persona';p.members[0]!.soul={persona:{mode:'persona',personaId:'original'}};
 const saved=await f.e.savePreset(p);await f.e.applyPreset(f.team.id,saved.id,saved.revision,{work:'main'});assert.equal(applications,1);
 const before=f.e.snapshot().teams[0]!,edit=presetFromTeam(before);edit.name='Independent edit';let checks=0;f.host.status=()=>++checks<=before.members.length?'idle':'running';
 await assert.rejects(f.e.configure(before.id,edit,before.configuration!.bindings,before.configuration!.contextRevision),/成员正在运行/);
 assert.ok(f.e.snapshot().teams[0]!.pending);f.host.status=()=> 'idle';await f.e.flushPending();
 assert.equal(f.e.snapshot().teams[0]!.pending,undefined);assert.equal(applications,1,'Retry must not reapply unchanged preset personas over later manual choices');assert.equal(f.e.snapshot().teams[0]!.configuration!.modified,true);
});

test('the default presets bind their entry to the main session and remain editable without persona overrides',async t=>{
 const f=await fixture(t),presets=defaultPresets();assert.deepEqual(presets.map(p=>p.id),['work-review','reverse-analysis','reverse-supervised']);
 for(const preset of presets){validatePreset(preset);assert.equal(preset.entry,preset.members[0]!.key);assert.ok(preset.members.every(m=>m.soul===undefined));await f.e.applyPreset(f.team.id,preset.id,preset.revision,{[preset.entry]:'main'});const team=f.e.snapshot().teams[0]!;assert.match(teamRouting(team,'main'),/分工服从用户授权/);assert.equal(team.configuration!.bindings[preset.entry],'main');assert.equal(team.members.filter(m=>m.active!==false).length,preset.members.length);for(const m of team.members.filter(m=>m.active!==false))assert.deepEqual(m.targets,preset.members.find(slot=>slot.key===m.slot)!.targets.map(key=>team.configuration!.bindings[key]));}
});
test('applying a preset activates the whole configuration with no synthetic model task',async t=>{
 const f=await fixture(t);await f.e.applyPreset(f.team.id,'work-review',1,{work:'main'});
 const team=f.e.snapshot().teams[0]!,peer=team.configuration!.bindings.review!;
 assert.equal(team.paused,false);assert.ok(team.members.every(m=>m.active===true));
 assert.ok(f.e.roster('main').find(m=>m.sessionId===peer)?.canSend);
 assert.match(teamRouting(f.e.membership(peer),peer),/独立监督与检查/);assert.equal(team.start,undefined);assert.deepEqual(f.calls,[]);
 for(const key of ['first-user-task','later-user-task']){const m=await f.e.send('main',peer,'Scoped task',key);await f.e.settle(peer);assert.equal(f.e.snapshot().messages.find(x=>x.id===m.id)?.state,'accepted');}
 await f.e.startTeam(team.id);await f.e.startTeam(team.id);assert.deepEqual(f.calls,[]);assert.equal(f.e.snapshot().teams[0]!.start,undefined);
});
test('saved activation and manual pause both survive restart without starting any model',async t=>{
 const f=await fixture(t);await f.e.applyPreset(f.team.id,'work-review',1,{work:'main'});await f.e.dispose();
 const restored=new TeamEngine(f.file,f.host);await restored.load();assert.equal(restored.snapshot().teams[0]!.paused,false);assert.deepEqual(f.calls,[]);
 await restored.pause(f.team.id,true);await restored.dispose();const paused=new TeamEngine(f.file,f.host);try{await paused.load();assert.equal(paused.snapshot().teams[0]!.paused,true);}finally{await paused.dispose();}
});
test('saving edits applies names, prompts and routes atomically and reactivates the saved configuration',async t=>{
 const f=await fixture(t);await f.e.applyPreset(f.team.id,'work-review',1,{work:'main'});await f.e.pause(f.team.id,true);
 const team=f.e.snapshot().teams[0]!,preset=presetFromTeam(team);preset.members[0]!.label='Coordinator';preset.members[0]!.prompt='New scope';preset.members[0]!.targets=[];
 await f.e.configure(team.id,preset,team.configuration!.bindings,team.configuration!.contextRevision);
 const next=f.e.snapshot().teams[0]!;assert.equal(next.paused,false);assert.equal(next.members[0]!.label,'Coordinator');assert.match(f.e.context('main'),/New scope/);assert.deepEqual(next.members[0]!.targets,[]);assert.deepEqual(f.calls,[]);
 await assert.rejects(f.e.configure(team.id,preset,team.configuration!.bindings,team.configuration!.contextRevision),/变化/);
});
test('restart keeps configuration active but does not replay queued wakeup requests',async t=>{
 const f=await fixture(t);await f.e.applyPreset(f.team.id,'work-review',1,{work:'main'});const team=f.e.snapshot().teams[0]!,peer=team.configuration!.bindings.review!;
 await f.e.pause(team.id,true);const saved=f.e.snapshot();saved.teams[0]!.paused=false;
 saved.messages.push({id:'old',key:'old',teamId:team.id,epoch:team.epoch!,sender:'main',target:peer,text:'Old work',time:Date.now(),state:'queued',kind:'request',wakeup:true,delivery:'next-turn'});
 await f.e.dispose();await writeFile(f.file,JSON.stringify(saved));const restored=new TeamEngine(f.file,f.host);try{await restored.load();await restored.flushDeliveries();assert.equal(restored.snapshot().teams[0]!.paused,false);assert.equal(restored.snapshot().messages[0]!.state,'cancelled');assert.deepEqual(f.calls,[]);}finally{await restored.dispose();}
});

test('saving current configuration preserves graph coordinates, split layout and session history',async t=>{
 const f=await fixture(t);await f.e.applyPreset(f.team.id,'work-review',1,{work:'main'},true);
 let team=f.e.snapshot().teams[0]!;await f.e.graphPosition(team.id,'main',123,456);await f.e.dockResize(team.id,'',63);
 team=f.e.snapshot().teams[0]!;const preset=presetFromTeam(team);preset.members[0]!.prompt='Updated only';
 await f.e.configure(team.id,preset,team.configuration!.bindings,team.configuration!.contextRevision);
 const saved=f.e.snapshot().teams[0]!;assert.deepEqual(saved.graph,team.graph);assert.deepEqual(saved.dock,team.dock);assert.deepEqual(saved.configuration!.bindings,team.configuration!.bindings);assert.deepEqual(saved.order,team.order);assert.deepEqual(saved.hidden,team.hidden);assert.deepEqual(f.calls,[]);
});

test('each seat gets its own packaged duty once, with one shared dispatch protocol; examples agree',async t=>{
 const f=await fixture(t);
 for(const p of defaultPresets()){
  const example=JSON.parse(await readFile(join('examples','presets',p.id+'.json'),'utf8'));
  assert.deepEqual(example.members,p.members);
  await f.e.applyPreset(f.team.id,p.id,1,{[p.entry]:'main'});
  const team=f.e.membership('main')!;
  for(const role of p.members){
   const id=team.configuration!.bindings[role.key]!,stable=teamRouting(team,id),runtime=f.e.context(id);
   assert.ok(stable.includes(role.prompt));
   assert.equal((stable+runtime).split(role.prompt).length,2);
   assert.ok(!role.prompt.includes('team_send_message'));
   assert.ok(stable.includes('"self":"'+role.key+'"'));
   assert.match(stable,/尽早实际派给对方/);assert.match(stable,/原生 subagent 属于创建它的会话/);
   assert.doesNotMatch(stable,/交给自己的助手|额外人手|优先创建子代理/);
   for(const other of p.members.filter(m=>m!==role))assert.ok(!stable.includes(other.prompt));
  }
  assert.equal(teamRouting(team,'unrelated'),'');
 }
});
test('a custom role stays at the start of runtime context; volatile data and user text stay out of system',async t=>{
 const f=await fixture(t);await f.e.applyPreset(f.team.id,'reverse-supervised',1,{supervisor:'main'});
 await f.e.memberPrompt(f.team.id,'main','自定义 {{role}}');await f.e.rename(f.team.id,'自定义 {{title}}','main');
 const team=f.e.membership('main')!,sys=teamRouting(team,'main');
 assert.doesNotMatch(sys,/自定义 \{\{/);assert.ok(f.e.context('main').startsWith('本成员的协作提示词：\n自定义 {{role}}'));
 const altered=structuredClone(team);altered.configuration!.contextRevision++;
 altered.changes=[];altered.members[0]!.label='Another name';assert.equal(teamRouting(altered,'main'),sys);
 altered.members[0]!.operations=['read'];assert.match(teamRouting(altered,'main'),/没有可派发任务的连接/);assert.doesNotMatch(teamRouting(altered,'main'),/尽早实际派给对方/);assert.match(teamRouting(altered,'main'),/原生 subagent 属于创建它的会话/);
 await f.e.pause(team.id,true);assert.equal(teamRouting(f.e.membership('main'),'main'),'');assert.doesNotMatch(f.e.context('main'),/自定义 \{\{role/);
});
test('restoring a released role migrates only exact text, once, and preserves local overrides and pending assignments',async t=>{
 const f=await fixture(t);await f.e.applyPreset(f.team.id,'work-review',1,{work:'main'});
 const state=f.e.snapshot(), team=state.teams[0]!, cfg=team.configuration!;
 const previous='收到成果后独立检查，回复证据和具体问题或通过依据。不自行编造任务；信息不够先询问工作成员。';
 const role=cfg.preset.members.find(m=>m.key==='review')!, current=role.prompt;
 const library=state.presets.find(p=>p.id==='work-review')!;library.members[1]!.prompt=previous;
 role.prompt=previous;team.pending={preset:structuredClone(cfg.preset),bindings:{...cfg.bindings},applyLayout:false};
 const review=team.members.find(m=>m.slot==='review')!;review.prompt=previous+' ';
 const custom=structuredClone(library);custom.id='my-copy';state.presets.push(custom);
 const revision=cfg.contextRevision;const {upgradeBuiltinDuties}=await import('../src/domain/preset-upgrade.ts');
 upgradeBuiltinDuties(state,123);
 assert.equal(library.members[1]!.prompt,current);assert.equal(library.revision,2);
 assert.equal(cfg.preset.members[1]!.prompt,current);assert.equal(cfg.contextRevision,revision+1);
 assert.equal(team.pending.preset.members[1]!.prompt,current);assert.equal(review.prompt,previous+' ');
 assert.equal(custom.members[1]!.prompt,previous);const once=structuredClone(state);upgradeBuiltinDuties(state,456);assert.deepEqual(state,once);
});

test('seat settings round-trip, apply to the bound conversations, and preserve independent native choices on later edits',async t=>{
 const f=await fixture(t),applied:Array<[string,unknown]>=[];
 f.host.validateSeats=async()=>{};f.host.applySeat=async(id,settings)=>{applied.push([id,settings]);};
 const preset=structuredClone(defaultPresets()[0]!);preset.id='seat-options';
 preset.members[0]!.native={mode:'ptc',permission:'read-only'};preset.members[1]!.native={mode:'standard',permission:'workspace-write'};
 const saved=await f.e.savePreset(preset);await f.e.applyPreset(f.team.id,saved.id,saved.revision,{work:'main'});
 const team=f.e.snapshot().teams[0]!,config=team.configuration!,copy=presetFromTeam(team);
 assert.deepEqual(copy.members.map(m=>m.native),preset.members.map(m=>m.native));
 assert.deepEqual(applied,[['main',preset.members[0]!.native],[config.bindings.review,preset.members[1]!.native]]);
 copy.members[0]!.native={mode:'minimal'};await f.e.configure(team.id,copy,config.bindings,config.contextRevision);
 assert.deepEqual(applied.slice(2),[['main',{mode:'minimal'}]]);
 delete copy.members[0]!.native;
 await f.e.configure(team.id,copy,config.bindings,config.contextRevision+1);assert.equal(applied.length,3);
});
test('unavailable or unacknowledged native presets fail before pausing or allocating conversations',async t=>{
 const f=await fixture(t);const preset=structuredClone(defaultPresets()[0]!);preset.id='seat-check';preset.members[0]!.native={mode:'ptc',permission:'auto'};
 const saved=await f.e.savePreset(preset),before=f.e.snapshot();f.host.validateSeats=async()=>{throw Error('locked native mode');};f.host.applySeat=async()=>{assert.fail();};
 await assert.rejects(f.e.applyPreset(f.team.id,saved.id,saved.revision,{work:'main'}),/确认/);
 await assert.rejects(f.e.applyPreset(f.team.id,saved.id,saved.revision,{work:'main'},false,undefined,JSON.stringify([['work','main','auto']])),/locked native mode/);
 assert.deepEqual(f.e.snapshot(),before);
 const invalid=structuredClone(preset);Object.assign(invalid.members[0]!.native!,{sandbox:'anything'});assert.throws(()=>validatePreset(invalid));
});
