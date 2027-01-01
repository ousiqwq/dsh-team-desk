import {childOptions,connectionTools} from '../src/adapter/connection-tools.ts';
import type {Agent} from '@deepseek-ai/dsh-agent';
import type {ToolDefinition} from '@deepseek-ai/dsh-tools';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Context} from '@deepseek-ai/cordis';
import {TeamEngine} from '../src/domain/engine.ts';
import {ConnectionsStore,ownUsage,sumUsage,scopeOverlaps} from '../src/domain/connections.ts';
import {beginOperation,leaseAction,delegateLease,revokeDelegation,finishOperation} from '../src/domain/resources.ts';
import {NativeConnections} from '../src/adapter/connections.ts';
import type {NativeHost} from '../src/domain/types.ts';

async function fixture(t:{after(fn:()=>Promise<void>):void}){
 const dir=await mkdtemp(join(tmpdir(),'native-connections-')),host:NativeHost={owns:()=>false,exists:async()=>true,create:async()=>{},release:async()=>{},deliver:async()=>{},brief:async()=>{},status:()=> 'idle',stopOwned:async()=>{}};
 const engine=new TeamEngine(join(dir,'state.json'),host);await engine.load();const team=await engine.create('A',dir,'Native references'),b=await engine.add(team.id,'B');await engine.connection(team.id,'A',b,true);await engine.connection(team.id,b,'A',true);await engine.pause(team.id,false);
 const store=new ConnectionsStore(join(dir,'connections.json'));await store.load();t.after(async()=>{await store.dispose();await engine.dispose();await rm(dir,{recursive:true,force:true});});
 await engine.configureResource({id:'debugger',label:'Debugger',instance:'debug://fixture',mode:'guarded',bindings:[{tool:'write_debugger',mode:'write'},{tool:'read_debugger',mode:'read'}],maxReaders:4},0);
 return {dir,engine,store,team,b};
}
test('references use CAS, retain history across restart and reject stale concurrent edits',async t=>{
 const f=await fixture(t),base={key:'task-ref',teamId:f.team.id,member:'A',taskId:'task-1',taskRevision:1,active:true,evidence:['reports/result.md']};
 await f.store.link('A',base,0);const results=await Promise.allSettled([f.store.link('A',{...base,evidence:['new.md']},1),f.store.link(f.b,{...base,evidence:['other.md']},1)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.store.snapshot().links[0]?.history.length,2);
 await f.store.dispose();const next=new ConnectionsStore(join(f.dir,'connections.json'));await next.load();try{assert.equal(next.snapshot().links[0]?.revision,2);assert.equal(next.snapshot().links[0]?.history.length,2);}finally{await next.dispose();}
});
test('future reference formats remain byte-identical and cannot be overwritten after load refusal',async t=>{
 const f=await fixture(t);await f.store.dispose();const path=join(f.dir,'future.json'),bytes='{"version":99,"links":[],"defaults":[],"revision":8}\n';await writeFile(path,bytes);const next=new ConnectionsStore(path);await assert.rejects(next.load(),/VERSION/);await assert.rejects(next.defaults('A',0,{}),/unavailable/);assert.equal(await readFile(path,'utf8'),bytes);await next.dispose();
});
test('child defaults are per actual session and preserve an empty native-inheritance default',async t=>{
 const f=await fixture(t);assert.deepEqual(f.store.options('A'),{});await f.store.defaults('A',0,{provider:'fixture',model:'one',reasoningEffort:'high'});assert.deepEqual(f.store.options(f.b),{});await assert.rejects(f.store.defaults('A',0,{}),/REVISION/);await assert.rejects(f.store.defaults('A',1,{model:'one'}),/together/);await f.store.defaults('A',1,{});assert.deepEqual(f.store.options('A'),{});
});
test('usage excludes fork prefixes and duplicate event sequences without inventing missing model usage',()=>{
 const events=[{seq:0,type:'assistant/message',time:1,data:{usage:{inputTokens:999,outputTokens:999}}},{seq:1,type:'step/start',time:10,data:{turn:2,step:0}},{seq:2,type:'assistant/message',time:20,data:{usage:{inputTokens:100,outputTokens:20,totalTokens:120,reasoningTokens:5,cacheReadTokens:30}}},{seq:2,type:'assistant/message',time:20,data:{usage:{inputTokens:100,outputTokens:20}}},{seq:3,type:'step/end',time:21,data:{turn:2,step:0}},{seq:4,type:'assistant/message',time:22,data:{}},{seq:5,type:'assistant/message',time:23,data:{usage:{inputTokens:-1,outputTokens:7}}}];
 const own=ownUsage(events,1);assert.equal(own.inputTokens,100);assert.equal(own.totalTokens,120);assert.equal(own.outputTokens,20);assert.equal(own.reasoningTokens,5);assert.equal(own.missingUsage,2);assert.equal(own.llmMs,10);assert.equal(own.steps,1);assert.equal(sumUsage([own,own]).totalTokens,240);
});
test('planned scope warnings respect path components and distinct worktree checkouts',()=>{
 const item={member:'A',taskId:'task-1',cwd:'/repo',path:'src'},items=[item,{member:'B',taskId:'task-2',cwd:'/repo',path:'src/main.ts'},{member:'C',taskId:'task-3',cwd:'/repo',path:'src-other/main.ts'},{member:'D',taskId:'task-4',cwd:'/worktree/other',path:'src/main.ts'},{member:'E',taskId:'task-5',cwd:'/repo',path:'../outside'}];
 const warnings=scopeOverlaps(items);assert.equal(warnings.length,1);assert.equal(warnings[0]?.right.member,'B');
});
test('delegation admits only the exact target; the grantor cannot race its own active delegate',async t=>{
 const f=await fixture(t),lease=await f.engine.resourceLease('A','debugger','acquire',{mode:'write'});assert.ok('id'in lease);const grant=await f.engine.delegateResource('A','A','debugger',lease.id,f.b,f.b,60000);
 await assert.rejects(f.engine.beginResource('A','write_debugger','parent'),/RESOURCE_BUSY/);await assert.rejects(f.engine.beginResource('other','write_debugger','outsider'),/RESOURCE_BUSY/);const op=await f.engine.beginResource(f.b,'write_debugger','child');assert.ok(op);assert.equal(op.operation.owner,f.b);assert.equal(op.operation.delegationId,grant.id);
 assert.ok(!JSON.stringify(f.engine.resourceStatus(f.b)).includes(lease.id));await assert.rejects(f.engine.resourceLease(f.b,'debugger','release',{token:lease.id}),/LEASE_STALE/);
 await f.engine.revokeResource('A','A','debugger',lease.id,grant.id);await assert.rejects(f.engine.resourceLease('A','debugger','release',{token:lease.id}),/RESOURCE_BUSY/);await assert.rejects(f.engine.beginResource('A','write_debugger','too-early'),/RESOURCE_BUSY/);await f.engine.finishResource('debugger',op.operation.id,true);assert.ok(await f.engine.beginResource('A','write_debugger','after-completion'));
});
test('revoked and expired grants never free unknown operations, including across restart',async t=>{
 const f=await fixture(t),s=f.engine.snapshot(),lease=leaseAction(s,'A','debugger','acquire',{ttlMs:1000},1000);assert.ok('id'in lease);const scope={member:f.b,grantorMember:'A',teamId:f.team.id,epoch:s.teams[0]!.epoch!};const grant=delegateLease(s,'A','debugger',lease.id,{actor:'child',...scope},1000,1000);
 const op=beginOperation(s,'child','write_debugger','call',1100,{member:f.b,teamId:f.team.id,epoch:scope.epoch});assert.ok(op);revokeDelegation(s,'A','debugger',lease.id,grant.id,1200);finishOperation(s,'debugger',op.operation.id,false,'Result unknown');assert.throws(()=>leaseAction(s,'other','debugger','acquire',{},9000),/RESOURCE_BUSY/);assert.equal(s.resources![0]!.leases[0]?.id,lease.id);
});
test('changed direction and epoch invalidate delegation at the tool entrance',async t=>{
 const f=await fixture(t),s=f.engine.snapshot(),team=s.teams[0]!,lease=leaseAction(s,'A','debugger','acquire',{},1000);assert.ok('id'in lease);delegateLease(s,'A','debugger',lease.id,{actor:f.b,member:f.b,grantorMember:'A',teamId:team.id,epoch:team.epoch!},1000,1000);team.members.find(m=>m.sessionId==='A')!.targets=[];
 assert.throws(()=>beginOperation(s,f.b,'write_debugger','denied',1100,{member:f.b,teamId:team.id,epoch:team.epoch!}),/RESOURCE_BUSY/);
});
test('native task associations do not complete or edit native tasks and reject foreign roots',async t=>{
 const f=await fixture(t),task={id:'task-1',revision:1,subject:'Native work',description:'',status:'completed',blockedBy:[],writeScopes:[],ready:false,writeScopeWarnings:[]};let disposed=0;
 const ctx={agents:{get:()=>undefined},get:(key:string)=>key==='sessionQuery'?{observeSession:async()=>({header:{cwd:f.dir},cursor:0,inheritedEventCount:0,events:[],projections:{values:{agentTeam:{enabled:true,tasks:[task]},workingDirectory:f.dir}},[Symbol.dispose](){disposed++;}})}:undefined};
 const bridge=new NativeConnections(ctx as unknown as Context,f.engine,f.store);await bridge.action('A','A','link-task',{key:'linked',member:f.b,taskId:'task-1',taskRevision:1,expected:0,evidence:['result.md']});assert.equal(task.revision,1);assert.equal(task.status,'completed');assert.ok(disposed>0);await assert.rejects(bridge.action('A','A','link-task',{key:'foreign',member:'unrelated',taskId:'task-1',taskRevision:1,expected:0}),/outside/);await assert.rejects(bridge.action('A','A','link-task',{key:'stale',taskId:'task-1',taskRevision:0,expected:0}),/REVISION/);
});

test('retry usage uses the last cumulative chunk and own timings reuse native stream timestamps',()=>{
 const stream=[{type:'chunk',time:12,chunk:{type:'text-delta',text:'x'}},{type:'chunk',time:14,chunk:{type:'usage',usage:{inputTokens:3,outputTokens:1}}},{type:'chunk',time:16,chunk:{type:'usage',usage:{inputTokens:5,outputTokens:2,totalTokens:7}}}];
 const usage=ownUsage([{seq:0,type:'step/start',time:10,data:{turn:1,step:0}},{seq:1,type:'assistant/attempt',time:16,data:{turn:1,step:0,stream}},{seq:2,type:'assistant/message',time:20,data:{turn:1,step:0,stream:[],usage:{inputTokens:7,outputTokens:4,totalTokens:11}}},{seq:3,type:'tool/call',time:21,data:{callId:'constructor'}},{seq:4,type:'tool/result',time:25,data:{message:{source:{callId:'constructor'}}}},{seq:5,type:'step/end',time:26,data:{turn:1,step:0}}],0);
 assert.equal(usage.totalTokens,18);assert.equal(usage.responses,2);assert.equal(usage.reported,2);assert.equal(usage.llmMs,10);assert.equal(usage.toolMs,4);assert.equal(usage.steps,1);assert.equal(usage.ttftMs,2);assert.equal(usage.decodeMs,8);
});

test('recipient can return its exact delegation without receiving the grantor lease token',async t=>{
 const f=await fixture(t),lease=await f.engine.resourceLease('A','debugger','acquire',{mode:'write'});assert.ok('id'in lease);const grant=await f.engine.delegateResource('A','A','debugger',lease.id,f.b,f.b,60000);
 await assert.rejects(f.engine.returnResource('A','A','debugger',grant.id),/LEASE_STALE/);const op=await f.engine.beginResource(f.b,'write_debugger','child');assert.ok(op);const result=await f.engine.returnResource(f.b,f.b,'debugger',grant.id);assert.equal(result.pending,true);await assert.rejects(f.engine.beginResource('A','write_debugger','still-running'),/RESOURCE_BUSY/);await f.engine.finishResource('debugger',op.operation.id,true);assert.ok(await f.engine.beginResource('A','write_debugger','returned'));
});

test('delegating a read lease cannot escalate to write access',async t=>{
 const f=await fixture(t),lease=await f.engine.resourceLease('A','debugger','acquire',{mode:'read'});assert.ok('id'in lease);await f.engine.delegateResource('A','A','debugger',lease.id,f.b,f.b,60000);await assert.rejects(f.engine.beginResource(f.b,'write_debugger','escalate'),/LEASE_STALE/);assert.ok(await f.engine.beginResource(f.b,'read_debugger','safe-read'));
});

test('Team Desk only describes explicit actor-local defaults; generic delegation guidance belongs to Soul enhancement',async t=>{
 const f=await fixture(t),bridge=new NativeConnections({agents:{get:()=>({})},tools:{execute:()=>{},get:()=>({})}} as unknown as Context,f.engine,f.store);
 assert.equal(bridge.delegationContext('A'),'');
 await f.store.defaults('A',0,{provider:'fixture',model:'one'},f.engine.membership('A')!.members[0]!.bindingId);assert.match(bridge.delegationContext('A'),/team_delegate/);assert.doesNotMatch(bridge.delegationContext(f.b),/User-saved defaults/);
 await f.store.defaults('A',1,{});assert.doesNotMatch(bridge.delegationContext('A'),/User-saved defaults/);
});

test('malformed reference history is retained and cannot acquire a new write path',async t=>{
 const f=await fixture(t),path=join(f.dir,'broken.json'),bytes=JSON.stringify({version:1,revision:1,defaults:[],links:[{key:'x',teamId:f.team.id,member:'A',taskId:'task',taskRevision:1,revision:1,active:true,evidence:[],history:[]}]});await writeFile(path,bytes);const store=new ConnectionsStore(path);await assert.rejects(store.load(),/history/);await assert.rejects(store.defaults('A',0,{}),/unavailable/);assert.equal(await readFile(path,'utf8'),bytes);await store.dispose();
});


test('missing authoritative totals remain unknown instead of re-adding cache or guessing token totals',()=>{const usage=ownUsage([{seq:0,type:'assistant/message',time:1,data:{usage:{inputTokens:2,outputTokens:3,cacheReadTokens:40,reasoningTokens:2}}}],0);assert.equal(usage.totalTokens,0);assert.equal(usage.missingTotal,1);assert.equal(usage.inputTokens,2);assert.equal(usage.cacheReadTokens,40);});


test('saved delegation hints stay silent when the native preset has no child tools',async t=>{const f=await fixture(t);await f.store.defaults('A',0,{provider:'fixture',model:'one'});const bridge=new NativeConnections({agents:{get:()=>({})},tools:{get:()=>undefined}} as unknown as Context,f.engine,f.store);assert.equal(bridge.delegationContext('A'),'');assert.deepEqual(f.store.options('A'),{provider:'fixture',model:'one'});});


test('delegation convenience follows native visibility while read-only native views stay available', async t=>{
 const f=await fixture(t),agent={id:'A'} as Agent, visible=new Set<string>();
 let entries:{getAll(scope:Agent):readonly ToolDefinition[]}|undefined;
 const hooks=new Map<string,()=>void>();
 const ctx={agents:{get:(id:string)=>id==='A'?agent:undefined,list:()=>[agent]},
  on:(name:string,fn:()=>void)=>{hooks.set(name,fn);return()=>hooks.delete(name);},
  tools:{execute:()=>{},get:(name:string,scope:Agent)=>{assert.equal(scope,agent);return visible.has(name)?{}:undefined;},
    include:(r:typeof entries)=>{entries=r;return()=>{entries=undefined;};}}} as unknown as Context;
 const stop=connectionTools(ctx,f.engine,{} as NativeConnections);
 const check=(expected:boolean)=>{hooks.get('tools/change')!();const names=entries!.getAll(agent).map(x=>x.name);
  assert.ok(names.includes('team_native'));assert.equal(names.includes('team_delegate'),expected);};
 try{check(false);visible.add('subagent');check(true);visible.clear();visible.add('subagent_fork');check(true);visible.clear();check(false);}
 finally{stop();}assert.equal(entries,undefined);assert.equal(hooks.size,0);
});

test('a host without the public native batch capability never advertises saved delegation defaults',async t=>{const f=await fixture(t);await f.store.defaults('A',0,{provider:'fixture',model:'one'});const bridge=new NativeConnections({agents:{get:()=>({})},tools:{get:()=>({})}} as unknown as Context,f.engine,f.store);assert.equal(bridge.delegationContext('A'),'');});

test('native child model controls never fall back to the ordinary-session controller',async t=>{const f=await fixture(t);let edits=0;const ctx={agents:{get:()=>undefined},get:(key:string)=>key==='sessionQuery'?{observeSession:async()=>({header:{origin:'subagent',cwd:f.dir},cursor:0,inheritedEventCount:0,events:[],projections:{values:{}},[Symbol.dispose](){}})}:undefined,sessionController:{selectModel:async()=>{edits++;}}} as unknown as Context;const bridge=new NativeConnections(ctx,f.engine,f.store);const view=await bridge.session('A','A','A','root');assert.equal(view.ordinaryControls,false);await assert.rejects(bridge.select('A','A',{action:'model',provider:'fixture',model:'one'}),/NATIVE_SUBAGENT_OPTIONS/);assert.equal(edits,0);});

test('ordinary session model controls retain the public native selection route',async t=>{const f=await fixture(t);let edited='';const ctx={agents:{get:()=>undefined},get:(key:string)=>key==='sessionQuery'?{observeSession:async()=>({header:{cwd:f.dir},cursor:0,inheritedEventCount:0,events:[],projections:{values:{}},[Symbol.dispose](){}})}:undefined,sessionController:{selectModel:async(input:{sessionId:string})=>{edited=input.sessionId;return{selected:{provider:'fixture',model:'one'}};}}} as unknown as Context;const bridge=new NativeConnections(ctx,f.engine,f.store);assert.equal((await bridge.session('A','A','A','root')).ordinaryControls,true);await bridge.select('A','A',{action:'model',provider:'fixture',model:'one'});assert.equal(edited,'A');});

test('a preset switch retracts delegation until the native registry returns',async()=>{
 const {ToolRegistryUnavailableError}=await import('@deepseek-ai/dsh-tools');
 const {nativeDelegationTools}=await import('../src/adapter/native-delegation.ts');
 let error:Error|undefined=new ToolRegistryUnavailableError();
 const ctx={tools:{execute(){},get(name:string){if(error)throw error;return name==='subagent'?{name}:undefined;}}} as unknown as Context;
 const agent={} as Agent;
 assert.deepEqual(nativeDelegationTools(ctx,agent),[]);
 error=undefined;
 assert.deepEqual(nativeDelegationTools(ctx,agent),['subagent']);
 error=new Error('bad registration');
 assert.throws(()=>nativeDelegationTools(ctx,agent),/bad registration/);
});


test('child model overrides never mix routes or efforts with the saved selection',()=>{
 const schema={provider:{},model:{},reasoning_effort:{},agent_preset:{}};
 const saved={provider:'provider-a',model:'one',reasoningEffort:'high',agentPreset:'standard'};
 const options=(args:Record<string,unknown>)=>childOptions('subagent',schema,saved,args);
 assert.deepEqual(options({}),{provider:'provider-a',model:'one',reasoning_effort:'high',agent_preset:'standard'});
 assert.deepEqual(options({provider:'',model:''}),options({}));
 assert.deepEqual(options({provider:'provider-b',model:'two'}),{provider:'provider-b',model:'two',agent_preset:'standard'});
 // Incomplete requests stay incomplete so the host can reject them.
 assert.deepEqual(options({provider:'provider-b'}),{provider:'provider-b',agent_preset:'standard'});
 assert.deepEqual(options({model:'two'}),{model:'two',agent_preset:'standard'});
 assert.deepEqual(options({reasoning_effort:'low'}),{reasoning_effort:'low',agent_preset:'standard'});
 assert.deepEqual(childOptions('subagent_fork',schema,saved,{}),{});
 assert.deepEqual(childOptions('subagent',{},saved,{}),{});
 assert.throws(()=>options({cwd:'/tmp'}),/Unsupported/);
 assert.throws(()=>options({prompt:'overwrite'}),/Unsupported/);
 assert.throws(()=>childOptions('subagent',{},saved,{provider:'provider-b',model:'two'}),/Unsupported/);
});
