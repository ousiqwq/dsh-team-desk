import {test} from 'node:test';import assert from 'node:assert/strict';import type {Context} from '@deepseek-ai/cordis';import type {TeamEngine} from '../src/domain/engine.ts';import {refreshMissingTeamTitles} from '../src/adapter/titles.ts';
test('missing-title maintenance never overwrites native or user-pinned titles and skips inactive members',async()=>{const resolved:string[]=[],refreshed:string[]=[],sessions=new Map(['blank','auto','manual','inactive'].map(id=>[id,{id}]));const ctx={get:()=>({get:(s:{id:string})=>s.id==='auto'?{title:'automatic',source:{kind:'provider'}}:s.id==='manual'?{title:'user choice',source:{kind:'user'}}:undefined,refresh:async(s:{id:string})=>{refreshed.push(s.id);return{title:'native generated'};}}),sessionController:{resolveAgent:async(id:string)=>{resolved.push(id);return{agent:{session:sessions.get(id)}};}}} as unknown as Context,engine={snapshot:()=>({teams:[{id:'team',members:['blank','auto','manual','inactive'].map(sessionId=>({sessionId,active:sessionId!=='inactive'}))}]})} as unknown as TeamEngine;const result=await refreshMissingTeamTitles(ctx,engine,'team');assert.deepEqual(refreshed,['blank']);assert.deepEqual(resolved,['blank','auto','manual']);assert.deepEqual(result.map(r=>r.status),['generated','existing','existing']);});
test('missing-title maintenance fails before resolving sessions when team or native capability is absent',async()=>{let resolved=0;const ctx={get:()=>undefined,sessionController:{resolveAgent:async()=>{resolved++;}}} as unknown as Context,engine={snapshot:()=>({teams:[{id:'team',members:[]}]})} as unknown as TeamEngine;await assert.rejects(refreshMissingTeamTitles(ctx,engine,'foreign'),/Team not found/);await assert.rejects(refreshMissingTeamTitles(ctx,engine,'team'),/Native session title service unavailable/);assert.equal(resolved,0);});

import {fallbackHeading} from '../src/adapter/titles.ts';
test('only expand the actual clipped fallback from a matching complete team task heading',()=>{
 const request='【第四轮 · 动态席位任务：独立校验和对账】\n本轮工作';
 assert.equal(fallbackHeading('【第四轮 · 动态席位任务：独',request),'独立校验和对账');
 assert.equal(fallbackHeading('【第四轮 · 动态席位任务：错',request),undefined);
 assert.equal(fallbackHeading('用户标题',request),undefined);
 assert.equal(fallbackHeading('【完整标题】','【完整标题】\n正文'),undefined);
});

import {taskHeading} from '../src/adapter/titles.ts';
import {teamSessionTitle} from '../src/domain/session-title.ts';
test('relay-only member gets an optional task heading and immediately yields to any native title',()=>{
 const heading=taskHeading('【第四轮 · 工作席位任务：统计展台】\n完整任务说明')!;
 assert.equal(heading,'统计展台');
 assert.equal(teamSessionTitle(undefined,'工作',{raw:'',heading}),'统计展台（工作）');
 assert.equal(teamSessionTitle('手工新标题','工作',{raw:'',heading}),'手工新标题（工作）');
 assert.equal(taskHeading('按日期排列\n其它数据'),'按日期排列');
 assert.equal(Array.from(taskHeading('🦋'.repeat(65))!).length,64);
});
