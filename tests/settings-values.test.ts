import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conditionValue,conditionValues,needsManualModel,nativeFormKeys,parseNativeLimit} from '../src/client/settings-values.ts';
import {routeAllowed} from '../src/domain/coordination.ts';

test('UI permission choices round-trip every subset without widening routes',()=>{
 for(const key of ['kinds','priorities'] as const){
  const all=key==='kinds'?['notice','request','reply','event']:['normal','high','critical'];
  const values:(string[]|undefined)[]=[undefined,...Array.from({length:1<<all.length},(_,mask)=>all.filter((_,i)=>mask&(1<<i)))];
  for(const subset of values){
   const restored=conditionValues(conditionValue(subset));assert.deepEqual(restored,subset);
   for(const v of all){const base={members:[{sessionId:'a',operations:['send'],targets:['b']},{sessionId:'b',operations:['send'],targets:[]}]};const before={...base,coordination:{routes:[{from:'a',to:'b',[key]:subset}]}},after={...base,coordination:{routes:[{from:'a',to:'b',[key]:restored}]}};
    assert.equal(routeAllowed(after as never,'a','b',{[key==='kinds'?'kind':'priority']:v} as never),routeAllowed(before as never,'a','b',{[key==='kinds'?'kind':'priority']:v} as never));}
  }
 }
});

test('native parent/default routing allows an empty manual list without changing native-only fields',()=>{
 const base={enabled:true,allowedModels:[]};
 const defaultModel={provider:'fixture',model:'pinned'};
 for(const allowParentModel of [true,false]){
  for(const route of [undefined,defaultModel]){
   const value=Object.freeze({...base,allowParentModel,defaultModel:route,maxDepth:2,maxActiveSubagents:8});
   assert.equal(needsManualModel(value),false);
   assert.deepEqual(nativeFormKeys(true,value),['enabled','allowedModels']);
   assert.deepEqual(nativeFormKeys(false,value),['maxDepth','maxActiveSubagents']);
  }
 }
 assert.equal(needsManualModel(base),true);
 assert.equal(needsManualModel({...base,defaultModel}),true);
 assert.equal(needsManualModel({...base,allowParentModel:'false'}),true);
 assert.equal(needsManualModel({...base,allowedModels:[defaultModel]}),false);
 assert.equal(needsManualModel({...base,enabled:false}),false);
 assert.deepEqual(nativeFormKeys(true,{enabled:false,defaultModel}),['enabled']);
});

test('native delegation limits distinguish empty drafts from an explicit depth of zero',()=>{
 for(const bad of [null,undefined,true,'',' ','0x10','0.2','2e2',-1,Infinity,Number.MAX_SAFE_INTEGER+1]){
  assert.equal(parseNativeLimit(bad,0),undefined);
 }
 assert.equal(parseNativeLimit(0,0),0);
 assert.equal(parseNativeLimit('0',1),undefined);
 assert.equal(parseNativeLimit(' 12 ',1),12);
});
