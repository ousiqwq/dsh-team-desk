import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {Context} from '@deepseek-ai/cordis';
import {defineTool,type ToolRunContext} from '@deepseek-ai/dsh-tools';
import {delegateChild} from '../src/adapter/native-delegation.ts';
import {memberWorkspace} from '../src/adapter/harness.ts';
import {seatHost} from '../src/adapter/seat-settings.ts';
import {TeamEngine} from '../src/domain/engine.ts';
import type {NativeHost} from '../src/domain/types.ts';
import {parseCitations} from '../scripts/host/adapt.ts';

test('workspace selection respects native membership, unique main directory and execution host',async()=>{
 const a={id:'a',sessionIds:['parent'],defaultEnvironmentId:'one'};
 const b={id:'b',sessionIds:[] as string[],defaultEnvironmentId:'two'};
 let host:unknown;
 const registry={list:()=>[a,b],environments:{mainDirectory:()=>'/same'}};
 const ctx={get:(name:string)=>name==='workspaceRegistry'?registry:{host:()=>host,get:()=>'/same'},sessions:{get:()=>({})}} as unknown as Context;
 assert.equal((await memberWorkspace(ctx,'parent','/same')).id,'a');
 await assert.rejects(memberWorkspace(ctx,'legacy','/same'),/唯一/);
 b.sessionIds.push('parent');await assert.rejects(memberWorkspace(ctx,'parent','/same'),/唯一/);
 b.sessionIds.length=0;host={id:'remote'};
 await assert.rejects(memberWorkspace(ctx,'parent','/same'),/本机/);
});

test('legacy alias is retained, native picker and projection gate new seat choices',async()=>{
 let current='standard',selectable=true;
 const registry={resolve:async(id:string)=>({id:id==='cordis'?'standard':id}),
   presetForSession:()=>current,remoteExportList:async()=>({presets:[{id:'ptc'}]})};
 const ctx={get:()=>registry,sessionController:{resolveAgent:async()=>({agent:{session:{}}})},
    agents:{turnBoundaryOf:()=>({openTurnStartSeq:null,lastTurn:42})},
    sessionProjections:{snapshot:()=>({values:{agentPresetSelectable:selectable}})}} as unknown as Context;
 const check=(mode:string)=>seatHost(ctx).validateSeats([{label:'A',sessionId:'A',key:'a',settings:{mode}}]);
 await check('cordis');
 current='';await assert.rejects(check('minimal'),/未启用/);
 await check('ptc');selectable=false;await assert.rejects(check('ptc'),/锁定/);
});

test('permanent deletion refuses active and hidden members, reserves descendants and releases after failure',async t=>{
 const temp=await mkdtemp(join(tmpdir(),'team-delete-'));
 const host:NativeHost={owns:()=>false,exists:async()=>true,create:async()=>{},release:async()=>{},deliver:async()=> 'admitted',brief:async()=>{},status:()=> 'idle',stopOwned:async()=>{}};
 const engine=new TeamEngine(join(temp,'state.json'),host);
 await engine.load();t.after(async()=>{await engine.dispose();await rm(temp,{recursive:true,force:true});});
 const team=await engine.create('anchor',temp,'Test');
 await engine.add(team.id,'Hidden','member',false);
 const refused=async()=>{throw Error('must not delete')};
 await assert.rejects(engine.withDeletion(['anchor'],refused),/先将成员/);
 await assert.rejects(engine.withDeletion(['other','member'],refused),/先将成员/);
 await assert.rejects(engine.withDeletion(['plain','child'],async()=>{
   await assert.rejects(engine.create('child',temp,'Race'));
   throw Error('mock failure');
 }),/mock failure/);
 assert.deepEqual(await engine.withDeletion(['plain','child'],async()=>['plain','child']),['plain','child']);
 assert.equal(engine.membership('member')?.id,team.id);
});

test('native tool pipeline propagates reviewed response identity without synthesizing an ordinary parent',async()=>{
 let calls=0,denied=true;const seen:ToolRunContext[]=[];
 const definition=defineTool({name:'subagent',description:'fixture',parameters:{},output:{schema:{type:'string'},render:(_,v)=>[{type:'text',text:v}]},async execute(){calls++;return 'ok';}});
 const tools={get:()=>definition,execute:()=>assert.fail('independent root must not be created'),checkGuards:()=>undefined};
 const ctx={tools,events:{dispatch:()=>[]},waterfall:async(_target:object,event:string,exec:ToolRunContext,...tail:unknown[])=>{
   if(event==='tools/pre-execute'){
     seen.push(exec);
     if(denied)return {kind:'deny',reason:'review declined'};
   }
   return (tail.at(-1) as ()=>unknown)();
 }} as unknown as Context;
 const exec={agent:{id:'actor'},signal:new AbortController().signal,toolStep:{declares:()=>true},rootCallId:'real-outer',token:Symbol('current')} as unknown as ToolRunContext;
 const failure=await delegateChild(ctx,exec,'subagent',{});
 assert.equal(failure.isError,true);assert.equal(calls,0);
 assert.equal(seen[0]?.rootCallId,'real-outer');assert.equal(seen[0]?.parent,undefined);
 assert.notEqual(seen[0]?.callId,exec.rootCallId);
 denied=false;
 const success=await delegateChild(ctx,exec,'subagent',{});
 assert.equal(success.value,'ok');assert.equal(calls,1);
 const program={...exec,parent:{token:exec.token,host:undefined}} as ToolRunContext;
 await delegateChild(ctx,program,'subagent',{});
 assert.equal(seen[2]?.parent?.token,exec.token);assert.equal(seen[2]?.rootCallId,exec.rootCallId);
});

test('historical citations accept only versioned content hashes',()=>{
 const hash='7'.repeat(64);
 assert.deepEqual(parseCitations(JSON.stringify({version:1,entries:[hash,hash]})),[hash]);
 assert.throws(()=>parseCitations(JSON.stringify({version:1,entries:[hash,'not-a-hash']})));
 assert.throws(()=>parseCitations('{"version":2,"entries":[]}'));
});

import {internalMail} from '../src/adapter/internal-mail.ts';
import type {Agent} from '@deepseek-ai/dsh-agent';
import type {ToolDefinition} from '@deepseek-ai/dsh-tools';

test('safeCalls accepts only the exact registered direct current member reads with explicit permission',()=>{
 const agent={id:'me',session:{}} as unknown as Agent;
 const member={sessionId:'me',active:true,operations:['read']};
 const team={paused:false,pending:false,members:[member]};
 let definition:ToolDefinition;
 let active=agent;
 const ctx={tools:{get:()=>definition,getRegistration:()=>definition},agents:{get:()=>active},sessions:{get:()=>agent.session}} as unknown as Context;
 const mail=internalMail(ctx,{membership:()=>team} as unknown as TeamEngine);
 const controller=new AbortController();
 const safe=(name:string,args:unknown={},owner:Agent|undefined=agent,wrapper?:boolean)=>{
   const tool=mail.bind({name} as ToolDefinition,owner);
   definition=wrapper?{...tool}:tool;
   return mail.service.isSafeRead({definition,agent,name,arguments:args,signal:controller.signal});
 };
 assert.ok(safe('team_members'));assert.ok(safe('team_read_messages'));assert.ok(safe('team_read_messages',{after:2}));
 for(const args of [{sandbox_permissions:'require_escalated'},{member:'other'},{incidents:true},[],null,{options:'{}'},{bad:1}]){
   assert.equal(safe('team_members',args),false);assert.equal(safe('team_read_messages',args),false);
 }
 for(const after of [-1,Infinity,1.2,'1',null])assert.equal(safe('team_read_messages',{after}),false);
 for(const name of ['team_delegate','team_control','team_ack_message','team_task','team_shared','team_send_message','run_code','mcp','memory_write']){
   assert.equal(safe(name),false);
 }
 assert.equal(safe('team_send_message',{target:'me',options:'{"kind":"notice","wakeup":false}'}),false);
 assert.equal(safe('team_members',{},agent,true),false);
 assert.equal(safe('team_members',{}, {...agent} as Agent),false);
 team.paused=true;assert.equal(safe('team_members'),false);team.paused=false;
 team.pending=true;assert.equal(safe('team_members'),false);team.pending=false;
 member.active=false;assert.equal(safe('team_members'),false);member.active=true;
 member.operations=[];assert.equal(safe('team_members'),false);member.operations=['read'];
 active={...agent} as Agent;assert.equal(safe('team_members'),false);active=agent;
 controller.abort();assert.equal(safe('team_members'),false);
});
