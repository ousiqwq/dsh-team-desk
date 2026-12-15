import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Context} from '@deepseek-ai/cordis';
import type {Agent,AgentHandle,AgentRegistry} from '@deepseek-ai/dsh-agent';
import {SessionId} from '@deepseek-ai/dsh-session';
import {ManagedSessions} from '../src/host-support/managed-sessions.ts';

async function setup(t:{after(fn:()=>Promise<void>):void}){
  const home=await mkdtemp(join(tmpdir(),'team-desk-owners-')),prior=process.env.DSH_HOME;process.env.DSH_HOME=home;
  const ctx=new Context(),registry=new ManagedSessions(ctx);let disposed=0;
  const handle:AgentHandle={agent:{id:SessionId('child')} as Agent,async dispose(){disposed++;}};
  const factory={async create(){return handle;},async resume(){return handle;}};
  t.after(async()=>{await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;await rm(home,{recursive:true,force:true});});
  return {ctx,registry,home,factory,handle,get disposed(){return disposed;}};
}
test('competing structural owners cannot silently replace an existing owner',async t=>{
  const f=await setup(t);const first=f.registry.register('first',f.factory),second=f.registry.register('second',f.factory);
  await f.registry.claim({provider:'first',sessionId:'child',parent:'main',label:'A'});
  await assert.rejects(f.registry.claim({provider:'second',sessionId:'child',parent:'main',label:'B'}),/already/);
  assert.equal(f.registry.owned('child')!.provider,'first');await first();await second();
});
test('unloading the provider disposes its handles but preserves durable ownership',async t=>{
  const f=await setup(t),stop=f.registry.register('team',f.factory);await f.registry.claim({provider:'team',sessionId:'child',parent:'main',label:'A'});
  const fallback=f.factory;
  await f.registry.factoryFor(SessionId('child'),fallback).create({sessionId:SessionId('child')});await stop();
  assert.equal(f.disposed,1);assert.equal(f.registry.snapshot()[0]!.available,false);assert.throws(()=>f.registry.assertAvailable('child'),/unavailable/);f.registry.assertAvailable('ordinary');
  assert.match(await readFile(f.registry.file,'utf8'),/child/);
});
test('abrupt restart without a provider keeps ownership and refuses native activation',async t=>{
  const f=await setup(t),stop=f.registry.register('team',f.factory);await f.registry.claim({provider:'team',sessionId:'child',parent:'main',label:'A'});await stop();
  const second=new Context(),registry=new ManagedSessions(second);
  assert.equal(registry.snapshot()[0]!.available,false);assert.throws(()=>registry.factoryFor(SessionId('child'),f.factory),/unavailable/);assert.doesNotThrow(()=>registry.assertAvailable('main'));await second.fiber.dispose();
});
test('provider reinstall resumes through the new owner and release retains native history',async t=>{
  const f=await setup(t),stop=f.registry.register('team',f.factory);await f.registry.claim({provider:'team',sessionId:'child',parent:'main',label:'A'});await stop();
  const again=f.registry.register('team',f.factory);await f.registry.factoryFor(SessionId('child'),f.factory).resume({resumeSessionId:SessionId('child')});
  await f.registry.release('child');assert.equal(f.disposed,1);assert.equal(f.registry.owned('child'),undefined);assert.equal(f.registry.factoryFor(SessionId('child'),f.factory),f.factory);await again();
});
test('a newer registry disables only managed activations and never rewrites data',async t=>{
  const f=await setup(t);await mkdir(join(f.home,'managed-sessions'),{recursive:true});
  const data=JSON.stringify({version:2,owners:[{provider:'team',sessionId:'child',parent:'main',label:'A'}]});await writeFile(f.registry.file,data);
  const next=new Context(),registry=new ManagedSessions(next);assert.throws(()=>registry.register('team',f.factory),/Unsupported/);assert.doesNotThrow(()=>registry.assertAvailable('ordinary'));assert.throws(()=>registry.assertAvailable('child'),/unavailable/);assert.equal(await readFile(f.registry.file,'utf8'),data);await next.fiber.dispose();
});
test('stopping during a pending activation disposes the late handle and rejects publication',async t=>{
  const f=await setup(t);let release!:(h:AgentHandle)=>void;const pending=new Promise<AgentHandle>(resolve=>{release=resolve;});
  const stop=f.registry.register('team',{create:()=>pending,resume:()=>pending});await f.registry.claim({provider:'team',sessionId:'child',parent:'main',label:'A'});
  const creating=f.registry.factoryFor(SessionId('child'),f.factory).create({sessionId:SessionId('child')});
  const rejected=assert.rejects(creating,/stopped/),stopping=stop();release(f.handle);await Promise.all([rejected,stopping]);assert.equal(f.disposed,1);
});
test('existing-session display relations never take ownership and vanish on plugin removal',async t=>{
 const f=await setup(t);const stop=f.registry.register('team',{...f.factory,relations:()=>[{provider:'team',sessionId:'existing',parent:'main',label:'Linked'}]});
 assert.equal(f.registry.snapshot()[0]?.sessionId,'existing');assert.equal(f.registry.owned('existing'),undefined);assert.equal(f.registry.factoryFor(SessionId('existing'),f.factory),f.factory);
 await stop();assert.deepEqual(f.registry.snapshot(),[]);assert.equal(f.disposed,0);
});
test('display relations cannot replace another provider or nest under a managed child',async t=>{
 const f=await setup(t);const stop=f.registry.register('one',f.factory);await f.registry.claim({provider:'one',sessionId:'child',parent:'main',label:'Owned'});
 const other=f.registry.register('two',{...f.factory,relations:()=>[{provider:'two',sessionId:'child',parent:'other',label:'Hijack'},{provider:'two',sessionId:'nested',parent:'child',label:'Nested'}]});
 assert.equal(f.registry.snapshot().length,1);assert.equal(f.registry.snapshot()[0]?.provider,'one');await other();await stop();
});
