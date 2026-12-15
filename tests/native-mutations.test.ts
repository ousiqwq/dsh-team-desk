import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeMutations,mutationDetails} from '../src/adapter/native-mutations.ts';
import {resolveNativeActor} from '../src/adapter/lineage.ts';
import type {Context} from '@deepseek-ai/cordis';
import type {Agent} from '@deepseek-ai/dsh-agent';
import type {TeamEngine} from '../src/domain/engine.ts';

test('partial native patch retains add, move and deletion but invents no unknown effects',()=>{
 const rows=nativeMutations({phase:'commit',operations:[
  {kind:'add',status:'completed',changes:[{path:'/project/new',before:null,after:'new'}]},
  {kind:'move',path:'/project/old',destination:'/project/moved',status:'failed',changes:[{path:'/project/moved',before:null,after:'moved'}]},
  {kind:'delete',status:'completed',changes:[{path:'/project/gone',before:'old',after:null}]},
  {kind:'update',status:'unknown',changes:[{path:'/project/unknown',before:'a',after:'b'}]},
  {kind:'add',status:'skipped',changes:[]},
 ]});
 assert.deepEqual(rows.map(r=>r.operation),['create','rename','delete']);assert.equal(rows[1]!.previousResource,'/project/old');
 assert.equal(mutationDetails(rows[2]!).afterHash,undefined);assert.match(mutationDetails(rows[2]!).diff!,/-old/);
 assert.deepEqual(nativeMutations({phase:'preflight',operations:[]}),[]);
});
test('canonical mutation decoding rejects relative paths and malformed file contents',()=>{
 assert.deepEqual(nativeMutations({path:'../outside',before:null,after:'bad'}),[]);
 assert.deepEqual(nativeMutations({phase:'commit',operations:[{status:'completed',changes:[{path:'/file',before:42,after:'bad'}]}]}),[]);
 assert.equal(nativeMutations({path:'/file',before:'before',after:'after'})[0]?.operation,'update');
});
test('native actor membership needs an exact live agent and an active native root',()=>{
 const root={id:'ROOT'} as Agent,child={id:'CHILD'} as Agent,other={id:'OTHER'} as Agent;
 const live=new Map([['ROOT',root],['CHILD',child],['OTHER',other]]);
 const ctx={agents:{get:(id:string)=>live.get(id)},get:()=>({rootOf:(a:Agent)=>a===child?root:other})} as unknown as Context;
 const engine={membership:(id:string)=>id==='ROOT'?{members:[{sessionId:'ROOT',active:true}]}:undefined} as unknown as TeamEngine;
 assert.equal(resolveNativeActor(ctx,engine,child)?.memberSessionId,'ROOT');
 assert.equal(resolveNativeActor(ctx,engine,child)?.actorSessionId,'CHILD');
 assert.equal(resolveNativeActor(ctx,engine,other),undefined);
 assert.equal(resolveNativeActor(ctx,engine,{id:'CHILD'} as Agent),undefined);
 live.delete('ROOT');assert.equal(resolveNativeActor(ctx,engine,child),undefined);
});
