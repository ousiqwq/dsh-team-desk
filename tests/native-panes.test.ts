import{test}from'node:test';import assert from'node:assert/strict';
import{NativePanes,targetId,nativeAddress}from'../src/client/native-panes.ts';
import type{SubagentAddress}from'@deepseek-ai/dsh-subagent/client';
test('nested native display remains local to its outer pane across reload and returning home',()=>{
 const store=new Map<string,string>(),storage={getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>{store.set(k,v);}},panes=new NativePanes(storage);
 const child={parentSessionId:'root-a',childSessionId:'child-a',mode:'continuable'} as SubagentAddress;panes.select('root-a',child);
 assert.equal(targetId(panes.target('root-a')),'child-a');assert.equal(panes.target('root-b'),'root-b');assert.equal(panes.owner('child-a'),'root-a');
 const resumed=new NativePanes(storage);assert.deepEqual(resumed.target('root-a'),child);resumed.select('root-a',undefined);assert.equal(resumed.target('root-a'),'root-a');assert.equal(panes.target('root-b'),'root-b');
});
test('unavailable and malformed local navigation cannot break native panes',()=>{
 assert.equal(nativeAddress({parentSessionId:'root',childSessionId:'child',mode:'external'}),false);
 const panes=new NativePanes({getItem(){throw Error('blocked');},setItem(){throw Error('blocked');}});assert.equal(panes.target('root'),'root');assert.doesNotThrow(()=>panes.select('root',undefined));
});
test('only explicit native absence triggers fallback, never temporary transport failure',async()=>{
 const {missingNativeTarget}=await import('../src/client/native-panes.ts');assert.equal(missingNativeTarget({code:'subagent/not-found'}),true);assert.equal(missingNativeTarget({rpcError:{code:'session/not-found'}}),true);assert.equal(missingNativeTarget({code:'transport/disconnected'}),false);assert.equal(missingNativeTarget(Error('not found while offline')),false);
});
test('native navigation follows lineage even when its menu was opened before another pane gained focus',async()=>{
 const {nativeOwner}=await import('../src/client/native-panes.ts');const state={projectionsBySession:{'root-a':{values:{subagentCatalog:[{id:'child-a',mode:'continuable'}]}},'root-b':{values:{subagentCatalog:[{id:'child-b',mode:'continuable'}]}}}} as unknown as import('@deepseek-ai/dsh-api-session-controller/client').SessionListState;
 assert.equal(nativeOwner(state,['root-a','root-b'],{parentSessionId:'root-a',childSessionId:'child-a',mode:'continuable'} as SubagentAddress),'root-a');assert.equal(nativeOwner(state,['root-a','root-b'],'root-b' as import('@deepseek-ai/dsh-session/types').SessionId),'root-b');assert.equal(nativeOwner(state,['root-b'],{parentSessionId:'root-a',childSessionId:'child-a',mode:'continuable'} as SubagentAddress),undefined);
});
test('separate tabs restore their own targets and merge shared defaults one seat at a time',()=>{
 const store=()=>{const data=new Map<string,string>();return {getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>{data.set(key,value);}};};
 const shared=store(),first=store(),second=store(),a=new NativePanes(shared,first),b=new NativePanes(shared,second);
 const child=(id:string)=>({parentSessionId:id,childSessionId:id+'-child',mode:'continuable'}) as SubagentAddress;
 a.select('a',child('a'));b.select('b',child('b'));
 assert.deepEqual(new NativePanes(shared,first).snapshot(),{a:child('a')});
 assert.deepEqual(new NativePanes(shared,second).snapshot(),{b:child('b')});
 assert.deepEqual(new NativePanes(shared,store()).snapshot(),{a:child('a'),b:child('b')});
 a.select('a',undefined);assert.deepEqual(new NativePanes(shared,store()).snapshot(),{b:child('b')});
});
