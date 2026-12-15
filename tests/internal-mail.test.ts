import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Context} from '@deepseek-ai/cordis';
import type {Agent} from '@deepseek-ai/dsh-agent';
import type {ToolDefinition,ToolExecution} from '@deepseek-ai/dsh-tools';
import type {TeamEngine} from '../src/domain/engine.ts';
import {internalMail} from '../src/adapter/internal-mail.ts';

test('mail review requires an active seat, the admitted definition and a live recipient in the same team',()=>{
  const source={id:'A',session:{cwd:'/a',preset:'auto',approval:'ask'}} as unknown as Agent;
  const dest={cwd:'/a',preset:'auto',approval:'ask'};
  const team={id:'team',epoch:'epoch',paused:false,members:[{sessionId:'A',active:true},{sessionId:'B',active:true}]};
  let exists=true;
  const ctx={sessions:{get:(id:string)=>id==='B'&&exists?dest:undefined}} as unknown as Context;
  const mail=internalMail(ctx,{membership:()=>team} as unknown as TeamEngine);
  const def={name:'team_members'} as ToolDefinition, other={name:'team_members'} as ToolDefinition;
  mail.bind(def,source);
  function check(name:string,args:unknown={},resolved=mail.bind({name} as ToolDefinition,source),owner=source) {
    return mail.service.isInternal({name,arguments:args,agent:owner,definition:resolved,signal:new AbortController().signal} as unknown as ToolExecution);
  }
  assert.ok(check('team_send_message',{target:'B'}));
  assert.ok(check('team_members'));
  assert.equal(check('team_task',{action:'claim'},def),false);
  assert.ok(check('team_protocol',{action:'publish',targets:'["B"]'}));
  assert.ok(check('team_task',{action:'claim'}));
  for(const name of ['bash','read','run_code','team_git','team_shared','team_control','team_resource','team_delegate','team_new'])assert.equal(check(name),false,name);
  assert.equal(check('team_members',{},other),false);
  assert.equal(check('team_members',{},def,{...source} as Agent),false);
  assert.equal(check('team_send_message',{target:'external'}),false);
  assert.equal(check('team_task',{action:'future'}),false);
  assert.equal(check('team_protocol',{action:'publish',targets:'["B","external"]'}),false);
  assert.equal(check('team_protocol',{action:'publish',targets:'bad JSON'}),false);
  dest.cwd='/b';assert.ok(check('team_send_message',{target:'B'}));dest.cwd='/a';
  for(const preset of ['auto','read-only','workspace-write','danger-full-access','custom']){
    dest.preset=preset;
    assert.ok(check('team_send_message',{target:'B'}));
    assert.ok(check('team_protocol',{action:'publish',targets:'["B"]'}));
  }
  exists=false;
  assert.equal(check('team_send_message',{target:'B'}),false);
  exists=true;
  team.members[1]!.active=false;assert.equal(check('team_send_message',{target:'B'}),false);
  team.paused=true;assert.equal(check('team_read_messages'),false);
});

test('only registered coordination actions can skip Auto review in a live native member or scoped child',()=>{
  const member={id:'M'} as Agent, child={id:'child'} as Agent, outsider={id:'unrelated'} as Agent;
  const agents=new Map([member,child,outsider].map(a=>[a.id,a]));
  const ctx={agents, get:()=>({rootOf:(a:Agent)=>a===child?member:undefined})} as unknown as Context;
  const team={members:[{sessionId:'M',active:true}],paused:false};
  const engine={membership:(id:string)=>id==='M'?team:undefined} as unknown as TeamEngine;
  const mail=internalMail(ctx,engine);
  function check(name:string, action?:string, agent=member, tool=mail.bind({name} as ToolDefinition)){
    return mail.service.isInternal({name,agent,arguments:action?{action}:{},signal:new AbortController().signal,
      definition:tool} as unknown as ToolExecution);
  }
  const actions:Record<string,string[]>={
    team_shared:['read','set','batch','variables','history','changes','projects','subscribe','checkpoint','report_change'],
    team_resource:['status','acquire','renew','release','delegate','revoke-delegation','return-delegation'],
    team_native:['status','tasks','usage','defaults','link-task'],team_control:['grants','interrupt'],
    team_git:['state','history'],team_protocol:['definitions','preview','variables'],
  };
  for(const [tool,names] of Object.entries(actions)){
    for(const action of names)assert.ok(check(tool,action),tool+'/'+action);
    assert.equal(check(tool,'future-action'),false);
  }
  assert.ok(check('team_reference'));
  assert.ok(check('team_shared','changes',child));
  assert.equal(check('team_shared','changes',outsider),false);
  assert.equal(check('team_shared','changes',member,{} as ToolDefinition),false);
  const owned=mail.bind({} as ToolDefinition,member);
  assert.equal(check('team_shared','changes',child,owned),false);
  for(const [tool,action] of [['team_shared','project_register'],['team_native','save-defaults'],['team_git','status'],
    ['team_git','commit'],['team_git','commit-hunks'],['team_git','integrate'],['team_delegate','subagent'],['bash','status']]){
    assert.equal(check(tool!,action),false);
  }
  team.paused=true;assert.equal(check('team_shared','changes',child),false);
  team.paused=false;team.members[0]!.active=false;assert.equal(check('team_shared','changes',member),false);
});
