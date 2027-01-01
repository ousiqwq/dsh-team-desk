import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { TeamEngine } from '../src/domain/engine.ts';
import { SyncJournal } from '../src/adapter/sync-journal.ts';
import { recoverNativeIntent, intentRecord, mutationRecord, batchRecord } from '../src/adapter/native-recovery.ts';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'team-poll-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const opens: string[] = [], trace: string[] = [], changes: unknown[] = [];
  const issues: string[] = [];
  const revisions = new Map<string, string>();
  const events = new Map<string, unknown[]>();
  const probe = {
    mode: 'ok', persistenceId: 'store', onRead: () => {}, onStat: async () => {},
    async flush() { trace.push('flush'); },
    async stat(actor: string) {
      trace.push('stat');
      await probe.onStat();
      if (probe.mode === 'no-stat') return;
      if (probe.mode === 'stat-error') throw Error('no token');
      return {revision: revisions.get(actor) ?? 'r1'};
    },
    async open(actor: string, mode: string) {
      assert.equal(mode, 'read');
      trace.push('open');
      opens.push(actor);
      return {
        async read(offset: number, count: number) {
          if (probe.mode === 'read-error') throw Error('read failed');
          probe.onRead();
          return {events:(events.get(actor) ?? []).slice(offset,offset + count)};
        },
        async [Symbol.asyncDispose]() {},
      };
    },
  };
  const engine = {
    syncFailure: (e: unknown) => issues.push(String(e)), syncRecovered: () => issues.push('recovered'),
    observedChangeExists: async () => !!changes.length,
    recordNativeBatch: async (items: unknown[]) => changes.push(...items),
  } as unknown as TeamEngine;
  const create = () => new SyncJournal(dir, engine, recoverNativeIntent({sessionPersistence:probe} as unknown as Context));
  const j = create();
  async function add(actor: string, id: string) {
    const origin = {id,teamId:'team',epoch:'epoch',observedAt:1,actorSessionId:actor};
    const name = await j.begin('root',origin,id,'write');
    j.releaseAttempt(name);
    return {name,origin};
  }
  const files = async () => (await readdir(dir)).sort();
  return {dir, j, create, opens, changes, issues, revisions, trace, events, probe, add, files};
}

test('timer polls 392 gaps across 26 actors without rescanning stable logs or closing any gap', async t => {
  const {j,create,opens,issues,add,files,trace,revisions} = await fixture(t);
  for(let i=0;i<392;i++) await add('child-'+(i%26),'call-'+i);
  const original = await files();
  assert.equal(original.length,392);
  await j.replay();
  assert.equal(opens.length,26);
  await j.poll(); await j.poll();
  assert.equal(opens.length,26);
  assert.deepEqual(await files(),original);
  assert.ok(!issues.includes('recovered'));
  revisions.set('child-12','r2');
  await j.poll();
  assert.deepEqual(opens.slice(26),['child-12']);
  await add('child-2','new');
  await j.poll();
  assert.deepEqual(opens.slice(27),['child-2']);
  for (const [index,value] of trace.entries()) if(value==='stat')assert.equal(trace[index-1],'flush');
  await j.replay('team');
  await j.replay();
  assert.equal(opens.length,80);
  await j.drain();
  const reopened = create();
  await reopened.replay();
  assert.equal(opens.length,106);
  assert.equal((await files()).length,393);
  await reopened.drain();
});

test('same filename with changed pending intent and same token on another store invalidate the timer hint', async t => {
  const {j,dir,probe,opens,add,files} = await fixture(t);
  const {name}=await add('child','one');
  await j.replay();
  const path=join(dir,name);
  const data=JSON.parse(await readFile(path,'utf8'));
  await writeFile(path,JSON.stringify({...data,callId:'two'}));
  await j.poll();
  probe.persistenceId='another';
  await j.poll(); await j.poll();
  assert.equal(opens.length,3);
  assert.deepEqual(await files(),[name]);
  await j.drain();
});

test('unavailable or failing revision probes, unstable scans and failed reads never suppress recovery', async t => {
  const {j,probe,opens,revisions,issues,add,files} = await fixture(t);
  const {name}=await add('child','pending');
  probe.mode='no-stat';
  await j.replay(); await j.poll();
  probe.mode='stat-error';
  await j.poll(); await j.poll();
  probe.mode='read-error';
  await j.poll(); await j.poll();
  assert.ok(issues.some(s=>s.includes('read failed')));
  probe.mode='ok';
  probe.onRead=()=>{revisions.set('child','r2');};
  await j.poll(); await j.poll(); await j.poll();
  assert.equal(opens.length,8);
  assert.deepEqual(await files(),[name]);
  await j.drain();
});

test('a manual request queued during a timer cache hit still reads all native evidence',async t=>{
  const {j,probe,opens,add}=await fixture(t);
  await add('child','one'); await j.replay();
  let start!:()=>void,go!:()=>void;
  const entered=new Promise<void>(resolve=>{start=resolve;});
  const resume=new Promise<void>(resolve=>{go=resolve;});
  probe.onStat=async()=>{start();await resume;};
  const timer=j.poll();
  await entered;
  const manual=j.replay();
  go();
  await Promise.all([timer,manual]);
  assert.equal(opens.length,2);
  await j.drain();
});

test('revised logs accept only complete matching evidence and retry partial batches on each poll',async t=>{
  const {j,revisions,events,opens,add,files,changes,issues}=await fixture(t);
  const {origin,name}=await add('child','one');
  const event=(type:string,data:object)=>({type,data,seq:1,time:1,ignorable:true});
  const marker={callId:'one',originId:'one'};
  const item={caller:'root',origin,resource:'/project/file',version:'v1',summary:'test',details:{}};
  await j.replay();await j.poll();
  revisions.set('child','r2');
  events.set('child',[event(intentRecord,marker),event(mutationRecord,{callId:'one',item})]);
  await j.poll();await j.poll();
  assert.equal(opens.length,3);
  assert.deepEqual(changes,[item]);
  assert.deepEqual(await files(),[name]);
  events.get('child')!.push(event(batchRecord,{...marker,count:1,complete:true}));
  revisions.set('child','r3');
  await j.poll();
  assert.deepEqual(await files(),[]);
  assert.equal(changes.length,1);
  assert.equal(issues.at(-1),'recovered');
  await j.drain();
});
