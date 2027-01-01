import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Context} from '@deepseek-ai/cordis';
import type {Agent} from '@deepseek-ai/dsh-agent';
import type {AgentToolRegistry} from '@deepseek-ai/dsh-tools/pipeline';
import {TeamEngine} from '../src/domain/engine.ts';
import type {NativeHost} from '../src/domain/types.ts';
import {SnapshotCommitError, snapshotStore, type SnapshotStore} from '../src/domain/storage.ts';
import {ConnectionsStore} from '../src/domain/connections.ts';
import {NativeConnections} from '../src/adapter/connections.ts';
import {gitScope} from '../src/adapter/git-actions.ts';
import {GitEngine} from '../src/domain/git/engine.ts';
import {nativeContext} from '../src/adapter/native-context.ts';
import {internalMail} from '../src/adapter/internal-mail.ts';
import type {ToolDefinition} from '@deepseek-ai/dsh-tools';

async function fixture(t:TestContext, store:SnapshotStore=snapshotStore) {
  const dir=await mkdtemp(join(tmpdir(),'team-projections-'));
  const host:NativeHost={
    owns:()=>false,exists:async()=>true,create:async()=>{},release:async()=>{},
    deliver:async()=> 'admitted',brief:async()=>{},status:()=> 'idle',stopOwned:async()=>{},
  };
  const engine=new TeamEngine(join(dir,'state.json'),host,store);
  const connections=new ConnectionsStore(join(dir,'connections.json'));
  t.after(async()=>{
    await connections.dispose();
    await engine.dispose();
    await rm(dir,{recursive:true,force:true});
  });
  await engine.load(); await connections.load();
  assert.equal(engine.membership('A'),undefined);
  const team=await engine.create('A',dir,'First');
  const other=await engine.create('Z',dir,'Second');
  await engine.add(team.id,'Guest','B',false);
  await engine.pause(team.id,false);
  return {engine,team,other,dir,connections};
}

test('membership follows committed state on write failures and read permission revocation',async t=>{
  let failure='none';
  const {engine,team}=await fixture(t,{
    read:snapshotStore.read,
    async write(file,value){
      if(failure==='before')throw Error('disk unavailable');
      await snapshotStore.write(file,value);
      if(failure==='after')throw new SnapshotCommitError('late directory sync failure');
    },
  });
  const agent={id:'B',session:{}} as unknown as Agent;
  const ctx={agents:{get:()=>agent},sessions:{get:()=>agent.session},
    tools:{get:()=>definition,getRegistration:()=>definition}} as unknown as Context;
  const mail=internalMail(ctx,engine);
  const definition=mail.bind({name:'team_members'} as ToolDefinition,agent);
  const safe=()=>mail.service.isSafeRead({agent,definition,name:'team_members',arguments:{},signal:AbortSignal.timeout(1000)});
  assert.equal(safe(),true);
  failure='before';
  await assert.rejects(engine.operation(team.id,'B','read',false),/disk unavailable/);
  assert.equal(safe(),true);
  failure='after';
  await assert.rejects(engine.operation(team.id,'B','read',false),/late directory sync/);
  assert.equal(safe(),false);
  assert.throws(()=>engine.shared('B'),/ROUTE_DENIED/);
  failure='none';
  await engine.operation(team.id,'B','read',true);
  assert.equal(safe(),true);
  await engine.pause(team.id,true);
  assert.equal(safe(),false);
  await engine.detach(team.id,'B');
  assert.equal(engine.membership('B'),undefined);
  assert.equal(safe(),false);
});

test('native roster and Git project checks use isolated summaries even after rebinding',async t=>{
  const {engine,team,other,dir,connections}=await fixture(t);
  const project=await engine.registerProject('A','Project',dir);
  await engine.memberPrompt(team.id,'B','not part of a roster');
  const ctx={agents:{get:()=>undefined},get:()=>undefined} as unknown as Context;
  const bridge=new NativeConnections(ctx,engine,connections);
  t.after(()=>bridge.close());
  engine.snapshot=()=>assert.fail('reading a roster or a Git scope must not clone unrelated message history');
  const roster=engine.nativeRoster(team.id)!;
  const oldBinding=roster.members[1]!.bindingId;
  assert.ok(oldBinding);
  assert.equal('prompt' in roster.members[1]!,false);
  roster.members[1]!.label='forged';
  assert.equal((await bridge.view(team.id)).sessions[1]!.name,'Guest');
  await assert.rejects(bridge.view('missing'),/TEAM_NOT_FOUND/);
  const descriptions=engine.projectDescriptions(team.id)!;
  assert.deepEqual(descriptions,[{id:project.id,name:'Project',root:project.root}]);
  descriptions[0]!.root='forged';
  assert.equal(gitScope(engine,'B','child',project.id).projectRoot,project.root);
  assert.throws(()=>gitScope(engine,'Z','Z',project.id),/PROJECT_SCOPE/);
  await engine.detach(team.id,'B',oldBinding);
  assert.throws(()=>gitScope(engine,'B','B',project.id),/GIT_SCOPE/);
  await engine.add(other.id,'Guest','B',false);
  assert.notEqual(engine.nativeRoster(other.id)!.members[1]?.bindingId,oldBinding);
  assert.throws(()=>gitScope(engine,'B','B',project.id),/PROJECT_SCOPE/);
  await engine.dissolve(other.id);
  assert.equal(engine.membership('B'),undefined);
});

test('live native child sees team-only shared data with one read and loses tool on detach',async t=>{
  const {engine,team,dir}=await fixture(t);
  await engine.registerProject('B','Child project',dir);
  await engine.updateShared('B','visible','published',0,'fixture');
  await engine.updateShared('B','private','owner-only',0,'fixture','value',true);
  let registry:AgentToolRegistry|undefined,prompt:(()=>string)|undefined;
  const parent={id:'B'} as unknown as Agent;
  const child={id:'child',session:{header:{createdAt:Date.now()+1}},ctx:{
    systemPrompt:{context:({text}:{text:()=>string})=>{prompt=text;return ()=>{prompt=undefined;};}},
  }} as unknown as Agent;
  const ctx={
    get:(name:string)=>name==='subagents'?{rootOf:()=>parent}:undefined,
    agents:{get:(id:string)=>id==='child'?child:parent,list:()=>[parent,child]},
    tools:{include:(value:AgentToolRegistry)=>{registry=value;return ()=>{};}},
    on:()=>()=>{},
  } as unknown as Context;
  const stop=nativeContext(ctx,engine,async()=>'');
  t.after(stop);
  engine.snapshot=()=>assert.fail('child context must not clone entire histories');
  assert.match(prompt!(),/Child project/);
  assert.doesNotMatch(prompt!(),/owner-only/);
  const tool=registry!.get('team_shared',child)!;
  assert.ok(tool);
  const read=t.mock.method(engine,'shared');
  const result=JSON.parse(String(await tool.execute({action:'read'},{agent:child} as never)));
  assert.equal(read.mock.callCount(),1);
  assert.deepEqual(result.values.map((row:{key:string})=>row.key),['visible']);
  assert.equal(result.memberSessionId,'B');
  assert.equal(result.actorSessionId,'child');
  await engine.detach(team.id,'B');
  assert.equal(registry!.get('team_shared',child),undefined);
  assert.equal(prompt,undefined);
  await assert.rejects(tool.execute({action:'read'},{agent:child} as never),/NATIVE_CHILD_SCOPE/);
});

test('Git and reference snapshots filter before cloning, retain visible records and isolate writes',async t=>{
  const {engine,team,other,dir,connections}=await fixture(t);
  const file=join(dir,'test-git.json');
  const repositories=[team,other].map(({id})=>({
    id:'r-'+id,teamIds:[id],projectId:'p-'+id,projectRoot:dir,root:dir,commonDir:dir,
    prefix:'',defaultTarget:'main',requireReview:true,
  }));
  const checkouts=repositories.map(r=>({teamId:r.teamIds[0],repositoryId:r.id,sessionId:r.id,path:dir,branch:'main',baseline:''}));
  await writeFile(file,JSON.stringify({version:2,revision:4,repositories,checkouts,proposals:[],operations:[]}));
  const unavailable=async()=>assert.fail('a snapshot must not execute Git');
  const git=new GitEngine(file,{run:unavailable,cwd:unavailable,worktree:unavailable});
  await git.load();
  try{
    const view=git.snapshot(team.id);
    assert.deepEqual(view.repositories,[repositories[0]]);
    assert.deepEqual(view.checkouts,[checkouts[0]]);
    assert.deepEqual(view.archives,[]);
    assert.deepEqual(view.notices,[]);
    view.repositories[0]!.teamIds.length=0;
    assert.deepEqual(git.snapshot().repositories,repositories);
    for(const {anchor,id} of [team,other]){
      await connections.defaults(anchor,0,{model:'model',provider:'sample'});
      await connections.link(anchor,{key:'ref',teamId:id,member:anchor,taskId:'task',taskRevision:1,active:true,evidence:[id]},0);
    }
    const scoped=connections.snapshot(team.id,['A']);
    assert.equal(scoped.defaults.length,1);
    assert.equal(connections.snapshot(team.id,[]).defaults.length,0);
    assert.deepEqual(scoped.links.map(l=>l.teamId),[team.id]);
    scoped.links[0]!.history.length=0;
    assert.equal(connections.snapshot().links.length,2);
    assert.equal(connections.snapshot().links[0]!.history.length,1);
    const spy=t.mock.method(git,'snapshot');
    const ctx={agents:{get:()=>undefined},get:()=>undefined} as unknown as Context;
    const bridge=new NativeConnections(ctx,engine,connections,git);
    try{await bridge.view(team.id);}finally{bridge.close();}
    assert.equal(spy.mock.callCount(),0);
    assert.deepEqual(engine.legacyTeamIds(),[...engine.historicalTeams()].filter(id=>!engine.membershipHistory().some(p=>p.teamId===id)));
  }finally{await git.dispose();}
});


test('first native child step sees scoped tools and context only after runtime ownership is published',async t=>{
  const {engine}=await fixture(t);
  const parent={id:'B'} as Agent;
  let resident=false,registry:AgentToolRegistry|undefined,context='',installs=0;
  const child={id:'child',session:{header:{createdAt:Date.now()+100}},ctx:{
    systemPrompt:{context:({text}:{text:()=>string})=>{context=text();installs++;return ()=>{context='';};}},
  }} as unknown as Agent;
  const listeners=new Map<string,Set<(payload:unknown)=>void>>();
  const emit=(event:string,payload:unknown)=>listeners.get(event)?.forEach(fn=>fn(payload));
  const ctx={
    get:(name:string)=>name==='subagents'?{rootOf:()=>{if(!resident)throw Error('not resident');return parent;}}:undefined,
    agents:{get:(id:string)=>id==='child'?child:parent,list:()=>[parent,child]},
    tools:{include:(value:AgentToolRegistry)=>{registry=value;return ()=>{registry=undefined;};}},
    on:(event:string,fn:(payload:unknown)=>void)=>{
      const group=listeners.get(event)??new Set();group.add(fn);listeners.set(event,group);
      return ()=>group.delete(fn);
    },
  } as unknown as Context;
  const stop=nativeContext(ctx,engine,async()=>'');
  emit('agent/created',{agent:child});
  assert.equal(registry!.get('team_shared',child),undefined);
  assert.equal(context,'');
  resident=true;
  emit('subagent/start',{id:child.id,local:false});
  assert.equal(registry!.get('team_shared',child),undefined);
  emit('subagent/start',{id:child.id,local:true});
  assert.match(context,/Team Desk native context/);
  assert.equal(installs,1);
  assert.ok(registry!.get('team_shared',child));
  assert.equal(registry!.get('team_read_messages',child),undefined);
  assert.equal(registry!.get('team_shared',parent),undefined);
  const tool=registry!.get('team_shared',child)!;
  resident=false;
  await assert.rejects(tool.execute({action:'read'},{agent:child} as never),/NATIVE_CHILD_SCOPE/);
  emit('agent/disposed',{agent:child});
  assert.equal(context,'');
  stop();
  assert.ok([...listeners.values()].every(group=>!group.size));
});
