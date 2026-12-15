import{test}from'node:test';import assert from'node:assert/strict';
import{NativeEvidence,intentRecord,mutationRecord,batchRecord}from'../src/adapter/native-recovery.ts';
import type{SessionEvent}from'@deepseek-ai/dsh-session/types';
const origin={id:'invocation-2',teamId:'T',epoch:'E',actorSessionId:'CHILD',observedAt:1},intent={caller:'ROOT',origin,callId:'reused-call',tool:'apply_patch',evidence:'fixture://call'};
const event=(type:string,data:unknown)=>({type,data,seq:1,time:1,ignorable:type.startsWith('plugin:')}) as unknown as SessionEvent;
const start=(id=origin.id)=>event(intentRecord,{callId:intent.callId,originId:id});
const changed=(path:string,id=origin.id)=>event(mutationRecord,{callId:intent.callId,item:{caller:intent.caller,origin:{...origin,id},resource:path,version:'v2',summary:'Native fact',details:{}}});
const end=(count:number,complete=true)=>event(batchRecord,{callId:intent.callId,originId:origin.id,count,complete});
test('native recovery requires complete batch evidence and preserves partial effects without closing gaps',()=>{
 const partial=new NativeEvidence(intent);partial.consume(start());partial.consume(changed('/one'));partial.consume(end(2));const result=partial.result();assert.equal(result.kind,'changed');assert.ok(result.kind==='changed'&&!result.complete);
 const full=new NativeEvidence(intent);for(const e of [start(),changed('/one'),changed('/two'),end(2)])full.consume(e);assert.ok(full.result().kind==='changed');assert.equal((full.result() as {complete:boolean}).complete,true);
 const unknown=new NativeEvidence(intent);for(const e of [start(),changed('/one'),end(1,false)])unknown.consume(e);assert.equal((unknown.result() as {complete:boolean}).complete,false);
});
test('a reused provider call id cannot import an earlier mutation or refusal into a new invocation',()=>{
 const evidence=new NativeEvidence(intent);for(const e of [start('invocation-1'),changed('/old','invocation-1'),event('tool/result',{message:{toolCallId:intent.callId,isError:true},error:{code:'FS_STALE_VERSION'}}),start()])evidence.consume(e);assert.deepEqual(evidence.result(),{kind:'unknown'});
 evidence.consume(changed('/new'));evidence.consume(end(1));const r=evidence.result();assert.ok(r.kind==='changed'&&r.complete);if(r.kind==='changed')assert.deepEqual(r.items.map(i=>i.resource),['/new']);
});
test('only a refusal after the exact native invocation marker proves no mutation',()=>{
 const evidence=new NativeEvidence(intent);evidence.consume(start());evidence.consume(event('tool/result',{message:{toolCallId:intent.callId,isError:true},error:{code:'FS_STALE_VERSION'}}));assert.equal(evidence.result().kind,'unchanged');
});
test('legacy intents only close for one exact timed native call with a definitive non-mutation refusal',()=>{
 const call=()=>event('tool/call',{callId:intent.callId,name:intent.tool}),refused=()=>event('tool/result',{message:{toolCallId:intent.callId,isError:true},error:{code:'UNKNOWN_TOOL'}});
 const one=new NativeEvidence(intent);one.consume(call());one.consume(refused());assert.equal(one.result().kind,'unchanged');
 const reused=new NativeEvidence(intent);for(const e of [call(),refused(),call()])reused.consume(e);assert.equal(reused.result().kind,'unknown');
 const contradicted=new NativeEvidence(intent);for(const e of [call(),changed('/effect'),refused()])contradicted.consume(e);assert.equal(contradicted.result().kind,'unknown');
});
