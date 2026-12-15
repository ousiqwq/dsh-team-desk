import {test} from 'node:test';import assert from 'node:assert/strict';
import {sidebarTeamTarget,retainPaneSession,settingsSessionTarget} from '../src/client/session-navigation.ts';
import type {SessionId} from '@deepseek-ai/dsh-session/types';
import type {Team} from '../src/domain/types.ts';
import type {ISessions,SessionReference,SessionTarget} from '@deepseek-ai/dsh-api-session-controller/client';
const fixture={id:'paused-team',paused:true,hidden:[],members:[{sessionId:'root',active:true},{sessionId:'inactive',active:false}]} as unknown as Team;
test('settings follow the native main conversation after leaving a team, including a new or absent draft',()=>{
 assert.equal(settingsSessionTarget(undefined,'conversation','old-member','new-draft'),'new-draft');
 assert.equal(settingsSessionTarget(undefined,'conversation','old-member',undefined),'');
 assert.equal(settingsSessionTarget(undefined,'team-desk','team-member','old-main'),'team-member');
 assert.equal(settingsSessionTarget('explicit','conversation','old-member','new-draft'),'explicit');
 assert.equal(settingsSessionTarget('','conversation','old-member','new-draft'),'');
});
test('a paused or existing team cannot take over an ordinary sidebar navigation',()=>{
 for(const panel of [null,'settings','files'])assert.equal(sidebarTeamTarget([fixture],panel,fixture.id,'root' as SessionId),undefined);
 assert.equal(sidebarTeamTarget([fixture],'team-desk','other','root' as SessionId),undefined);
 assert.equal(sidebarTeamTarget([fixture],'team-desk',fixture.id,'unknown'),undefined);
 assert.equal(sidebarTeamTarget([fixture],'team-desk',fixture.id,'inactive'),undefined);
 assert.equal(sidebarTeamTarget([{...fixture,hidden:['root']}],'team-desk',fixture.id,'root' as SessionId),undefined);
 assert.equal(sidebarTeamTarget([fixture],'team-desk',fixture.id,'root' as SessionId),fixture);
});
function client(retain:ISessions['retain'],refresh:()=>Promise<void>){return {retain,refresh} as Pick<ISessions,'retain'|'refresh'>;}
test('a cold root pane refreshes the catalog once before reacquiring its native reference',async()=>{
 let attempts=0,refreshes=0;const ref={} as SessionReference;
 const result=await retainPaneSession(client((_target, options)=>{
   assert.deepEqual(options,{source:'teamDesk',facets:{conversation:true}});
   if(++attempts===1)throw Error('sessions.retain: unknown session root');
   return ref;
 },async()=>{refreshes++;}),'root' as SessionId);
 assert.equal(result,ref);assert.equal(attempts,2);assert.equal(refreshes,1);
});
test('an available pane does not add catalog requests or duplicate references',async()=>{
 let refreshes=0;const ref={} as SessionReference;assert.equal(await retainPaneSession(client(()=>ref,async()=>{refreshes++;}),'root' as SessionId),ref);assert.equal(refreshes,0);
});
test('returning to a previously opened split restores it without activating unrelated team memberships',()=>{
 const other={...fixture,id:'other',members:[{sessionId:'outside'}]} as Team;
 for(const panel of [null,'conversation','team-desk']){
  const remembered=(id:string)=>id===fixture.id;
  assert.equal(sidebarTeamTarget([fixture,other],panel,'other','root',remembered),fixture);
  assert.equal(sidebarTeamTarget([fixture,other],panel,'','outside',remembered),undefined);
  assert.equal(sidebarTeamTarget([fixture],panel,'','inactive',remembered),undefined);
  assert.equal(sidebarTeamTarget([fixture],panel,'','new-draft',remembered),undefined);
 }
 const hidden={...fixture,hidden:['root']};assert.equal(sidebarTeamTarget([hidden],null,'','root',()=>true),hidden);
});
test('a truly removed root stays an error and is never recreated or retried forever',async()=>{
 let attempts=0,refreshes=0;await assert.rejects(retainPaneSession(client(()=>{attempts++;throw Error('sessions.retain: unknown session root');},async()=>{refreshes++;}),'root' as SessionId),/unknown session root/);assert.equal(attempts,2);assert.equal(refreshes,1);
});
test('unrelated acquisition errors and explicit native child routes are not rewritten',async()=>{
 for(const target of ['root',{parentSessionId:'parent',childSessionId:'child'}] as SessionTarget[]){let refreshes=0;const error=Error(typeof target==='string'?'access denied':'sessions.retain: unknown session child');await assert.rejects(retainPaneSession(client(()=>{throw error;},async()=>{refreshes++;}),target),e=>e===error);assert.equal(refreshes,0);}
});
