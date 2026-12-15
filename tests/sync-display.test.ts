import{test}from'node:test';import assert from'node:assert/strict';import{mkdtemp,rm,mkdir,readFile,writeFile}from'node:fs/promises';import{tmpdir}from'node:os';import{join}from'node:path';
import {workingOnFile} from '../src/adapter/harness.ts';
import{TeamEngine}from'../src/domain/engine.ts';import{validateSyncSummary}from'../src/domain/sync-summary.ts';import{syncMessageSource,displaySyncPath,legacySyncDiff,syncChangeLanguage}from'../src/client/sync-message.ts';import type{NativeHost,Message}from'../src/domain/types.ts';
async function fixture(t:any){const dir=await mkdtemp(join(tmpdir(),'team-sync-view-')),file=join(dir,'state.json'),owned=new Set<string>(),inbox=new Map<string,Message>();const host:NativeHost={owns:id=>owned.has(id),exists:async()=>true,create:async id=>{owned.add(id);},release:async()=>{},deliver:async m=>{inbox.set(m.id,structuredClone(m));return'queued';},retract:async m=>inbox.delete(m.id),probe:async m=>inbox.has(m.id)?'queued':'absent',status:()=> 'idle',stopOwned:async()=>{},brief:async()=>{}};let e=new TeamEngine(file,host);await e.load();const team=await e.create('A',dir,'Reverse workspace'),b=await e.add(team.id,'静态分析'),c=await e.add(team.id,'动态分析');await e.pause(team.id,false);t.after(async()=>{await e.dispose();await rm(dir,{recursive:true,force:true});});return{get e(){return e;},dir,file,host,team,b,c,inbox,async reopen(update?:(s:any)=>void){await e.dispose();if(update){const s=JSON.parse(await readFile(file,'utf8'));update(s);await writeFile(file,JSON.stringify(s));}e=new TeamEngine(file,host);await e.load();}};}
const summary=(f:Awaited<ReturnType<typeof fixture>>,target:string)=>f.e.snapshot().messages.find(m=>m.target===target&&m.system&&m.state==='queued'&&!m.cancellation&&m.syncKey?.startsWith('resource-digest:'))!;
test('sync diff provides readable legacy ranges and a native copyable hunk, including empty sides',()=>{
 assert.deepEqual(legacySyncDiff('@@ 旧 12–12 / 新 12–12 @@\n-old\n+new'),{code:'@@ -12 +12 @@\n-old\n+new',before:'12',after:'12'});
 assert.deepEqual(legacySyncDiff('@@ 旧 12–12 / 新 12–14 @@\n-old\n+one\n+two\n+three'),{code:'@@ -12 +12,3 @@\n-old\n+one\n+two\n+three',before:'12',after:'12–14'});
 assert.deepEqual(legacySyncDiff('@@ 旧 1–0 / 新 1–1 @@\n\n+first'),{code:'@@ -0,0 +1 @@\n\n+first',before:undefined,after:'1'});
 assert.deepEqual(legacySyncDiff('@@ 旧 4–5 / 新 4–3 @@\n-one\n-two\n'),{code:'@@ -4,2 +3,0 @@\n-one\n-two\n',before:'4–5',after:undefined});
});
test('sync diff leaves existing native patches, text, and malformed ranges intact',()=>{
 for(const source of ['@@ -2 +2 @@\n-a\n+b','摘要\n@@ 旧 2–2 / 新 2–2 @@','@@ 旧 2–0 / 新 2–2 @@','内容未变化']){
  assert.equal(legacySyncDiff(source),undefined);
 }
});
test('sync changes select native presentation from the available content',()=>{
 assert.equal(syncChangeLanguage('@@ 旧 12–12 / 新 12–12 @@\n-old\n+new'),'diff');
 assert.equal(syncChangeLanguage('前内容未知／新建：\n+new file'),'diff');
 assert.equal(syncChangeLanguage('内容较大；请按前后 SHA-256 与原生工具记录核对。'),'text');
 assert.equal(syncChangeLanguage('内容未变化'),'text');
});
test('sync payload identifies all actual authors, operations and file versions instead of attributing the batch to its last sender',async t=>{const f=await fixture(t);await f.e.subscribeResource(f.c,'*');await f.e.reportChange('A',join(f.dir,'a.py'),'v1','new','native-file',{operation:'create'});await f.e.reportChange(f.b,join(f.dir,'a.py'),'v2','fix','native-file',{operation:'update',beforeVersion:'v1'});const notices=f.e.snapshot().messages.filter(m=>m.system&&m.target===f.c);assert.equal(notices.length,2);
 for(const m of notices){validateSyncSummary(m.syncSummary);assert.deepEqual(m.syncSummary!.authors.map(a=>a.id),[m.sender]);assert.equal(m.syncSummary!.recordIds.length,1);}
 assert.equal(notices[0]!.syncSummary!.operations.create,1);assert.equal(notices[1]!.syncSummary!.operations.update,1);assert.match(notices[1]!.text,/"v1" → "v2"/);assert.equal((await f.e.synchronization(f.c,notices[1]!.id)).items[0]!.version,'v2');});
test('recipient-specific summaries keep exact subscribed records and cannot leak a skipped file inside the sequence interval',async t=>{const f=await fixture(t);const root=join(f.dir,'project');await mkdir(root);const p=await f.e.registerProject('A','Project',root);await f.e.subscribeResource(f.c,'allowed',p.id);const batch=f.e.observationOrigin('A',root)!;await f.e.reportChange('A',join(root,'allowed-a'),'v1','write','native-file',{resourceId:'allowed'},batch);await f.e.reportChange('A',join(root,'skipped-secret'),'v1','write','native-file',{resourceId:'skipped'},batch);await f.e.reportChange('A',join(root,'allowed-b'),'v1','write','native-file',{resourceId:'allowed'},batch);const m=summary(f,f.c),d=await f.e.synchronization(f.c,m.id);assert.equal(m.syncSummary!.recordIds.length,2);assert.equal(d.items.length,2);assert.ok(d.items.every(c=>!c.resource.includes('skipped')));assert.ok(!m.text.includes('skipped-secret'));assert.equal(m.syncSummary!.scope.projectId,p.id);await assert.rejects(f.e.synchronization(f.b,m.id),/同步消息不属于/);});
test('repeated versions are deduplicated, distinct revisions of the same file remain distinct changes',async t=>{const f=await fixture(t);await f.e.subscribeResource(f.c,'*');const batch=f.e.observationOrigin('A',f.dir)!;for(const version of ['v1','v1','v2'])await f.e.reportChange('A',join(f.dir,'same'),'v'+version,'write','native-file',{operation:'update'},batch);const m=summary(f,f.c);assert.equal(m.syncSummary!.recordIds.length,2);assert.deepEqual((await f.e.synchronization(f.c,m.id)).items.map(c=>c.version),['vv1','vv2']);});
test('bounded model preview and paged UI enumerate the same immutable record IDs without replacing earlier versions',async t=>{const f=await fixture(t);await f.e.subscribeResource(f.c,'*');const batch=f.e.observationOrigin('A',f.dir)!;for(let i=0;i<31;i++)await f.e.reportChange('A',join(f.dir,'file-'+i),'v'+i,'write','native-file',{operation:'create'},batch);const m=summary(f,f.c);assert.equal(m.syncSummary!.preview.length,8);assert.match(m.text,/另有 23 条/);const ids:string[]=[];let cursor=0;do{const d=await f.e.synchronization(f.c,m.id,cursor,10);ids.push(...d.items.map(c=>c.id));cursor=d.hasMore?d.cursor:0;}while(cursor);assert.deepEqual(ids,m.syncSummary!.recordIds);f.host.status=id=>id===f.c?'running':'idle';await f.e.activateResourceDigests(f.c);const sent=structuredClone(f.inbox.get(m.id));await f.e.reportChange('A',join(f.dir,'file-30'),'later','write','native-file');assert.deepEqual(f.inbox.get(m.id),sent);assert.equal((await f.e.synchronization(f.c,m.id,30,10)).items[0]!.version,'v30');});
test('synchronization details resolve archived immutable changes and their message',async t=>{const f=await fixture(t);await f.e.subscribeResource(f.c,'*');await f.e.reportChange('A',join(f.dir,'archived'),'v1','write','native-file',{beforeVersion:'v0',diff:'-old\n+new'});const m=summary(f,f.c);await f.e.receipt(m.id,'admitted');await new Promise(r=>setTimeout(r,5));await f.e.archive(f.team.id,Date.now());const d=await f.e.synchronization(f.c,m.id);assert.equal(d.items[0]!.version,'v1');assert.equal(d.items[0]!.diff,'-old\n+new');assert.equal(d.missing,0);});
test('legacy individual notices show the exact recorded version and missing records remain explicit',async t=>{const f=await fixture(t);await f.e.subscribeResource(f.c,'*');await f.e.reportChange('A',join(f.dir,'old'),'v1','report');const m=f.e.snapshot().messages.find(m=>m.target===f.c&&m.system)!;await f.e.reportChange('A',join(f.dir,'old'),'v2','new report');const d=await f.e.synchronization(f.c,m.id);assert.equal(d.items[0]!.version,'v1');assert.equal(d.total,1);await f.reopen(s=>{s.messages.find((x:Message)=>x.id===m.id).text='资源变化：'+JSON.stringify({record:'missing',resource:'/old',version:'old-version'})+'。';});const missing=await f.e.synchronization(f.c,m.id);assert.equal(missing.items.length,0);assert.equal(missing.missing,1);assert.ok(missing.text.includes('old-version'));});
test('legacy sequence-only summaries never invent a file list from later or unrelated records',async t=>{const f=await fixture(t);await f.e.subscribeResource(f.c,'*');await f.e.reportChange('A',join(f.dir,'real'),'v1','write','native-file');const id=summary(f,f.c).id;await f.reopen(s=>{const m=s.messages.find((m:Message)=>m.id===id);delete m.syncSummary;m.text='文件变更摘要：资源记录已更新（序号 1–999）。';});const d=await f.e.synchronization(f.c,id);assert.equal(d.kind,'legacy-summary');assert.deepEqual(d.items,[]);assert.equal(d.total,0);});
test('shared-value notifications read their recorded revision, never silently substitute the newest value',async t=>{const f=await fixture(t);await f.e.updateShared('A','criteria',{done:false},0,'initial','decision');await new Promise(r=>setTimeout(r,110));await f.e.flushDeliveries();const m=f.e.snapshot().messages.find(m=>m.target===f.c&&m.syncKey?.startsWith('value:'))!;await f.e.updateShared('A','criteria',{done:true},1,'finished','decision');const d=await f.e.synchronization(f.c,m.id);assert.equal(d.kind,'shared');assert.equal(d.shared!.revision,1);assert.deepEqual(d.shared!.value,{done:false});});
test('sync renderer accepts only matching native relay metadata and leaves user text, requests and foreign sources alone',()=>{const meta={id:'notice',sender:'A',target:'C',kind:'notice'},content=[{type:'text',text:'[Team Desk 同步通知 '+JSON.stringify(meta)+']\n资源变化'}],source={kind:'agent-message',form:'relay',senderSessionId:'A'};assert.equal(syncMessageSource(content,source,'C')?.id,'notice');for(const wrong of [{kind:'user'}, {...source,senderSessionId:'other'},{...source,form:'direct'}])assert.equal(syncMessageSource(content,wrong,'C'),undefined);assert.equal(syncMessageSource(content,source,'B'),undefined);assert.equal(syncMessageSource([{type:'text',text:content[0]!.text.replace('"kind":"notice"','"kind":"request"')}],source,'C'),undefined);assert.equal(displaySyncPath('/project/a.py','/project'),'a.py');assert.equal(displaySyncPath('/project-other/a.py','/project'),'/project-other/a.py');});
test('one native operation yields recipient-specific batches and keeps private child changes under their actual owner',async t=>{
 const f=await fixture(t),origin={...f.e.observationOrigin('A',f.dir)!,actorSessionId:'child-42',actorLabel:'索引整理'};
 const tmp=join(f.dir,'_seats','scratch.txt');
 await f.e.subscribeResource(f.b,tmp);
 for(const id of [f.b,f.c])await f.e.subscribeResource(id,join(f.dir,'public.txt'));
 const item=(resource:string,version:string)=>({caller:'A',origin,resource,version,summary:'write',details:{operation:'create' as const}});
 await f.e.recordNativeBatch([item(tmp,'v1'),item(join(f.dir,'public.txt'),'v1')]);
 const notices=()=>f.e.snapshot().messages.filter(m=>m.syncBatch);
 assert.deepEqual(notices().map(m=>[m.target,m.syncSummary!.recordIds.length]),[['A',2],[f.b,2],[f.c,1]]);
 assert.ok(notices().every(m=>m.syncSummary!.authors[0]!.label.endsWith(' › 索引整理')));
 assert.ok(!notices().find(m=>m.target===f.c)!.text.includes('scratch.txt'));
 const other={...origin,id:'separate-call'};
 await f.e.recordNativeBatch([{...item(join(f.dir,'public.txt'),'v2'),origin:other}]);
 assert.equal(notices().length,6);
 assert.equal((await f.e.changes('A')).changes.length,3);
 await f.e.recordNativeBatch([{...item(join(f.dir,'_seats','own.txt'),'v1'),origin:{...other,id:'owner-write',actorSessionId:'A'}}]);
 assert.equal(notices().length,6);
 assert.equal((await f.e.changes('A')).changes.length,4);
});

test('archived display index is scoped to the addressed member and excludes bodies and file paths',async t=>{
 const f=await fixture(t);
 for(const id of [f.b,f.c])await f.e.subscribeResource(id,'*');
 await f.e.reportChange('A',join(f.dir,'private-path'),'v1','write','native-file',{beforeVersion:'v0'});
 const notice=summary(f,f.c),other=summary(f,f.b);
 await f.reopen(s=>{for(const m of s.messages.filter((m:Message)=>[notice.id,other.id].includes(m.id))){m.native='admitted';m.state='accepted';m.expiresAt=1;m.time=1;}});
 await f.e.archive(f.team.id,Date.now());
 const archive=f.e.snapshot().archivedKeys?.find(k=>k.id===notice.id)!.archive!;
 assert.ok(archive);
 await f.reopen();
 const index=await f.e.archivedSyncIndex(archive,f.c);
 assert.deepEqual(index.map(h=>h.id),[notice.id]);
 assert.deepEqual(index[0]!.recordIds,notice.syncSummary!.recordIds);
 assert.ok(!JSON.stringify(index).includes('private-path'));
 const named=await f.e.archivedSyncIndex(archive,f.c,true);
 assert.equal(named[0]?.files?.[0]?.resource,'private-path');
 assert.ok(!JSON.stringify(named).includes(f.dir));
 assert.deepEqual((await f.e.archivedSyncIndex(archive,f.b)).map(h=>h.id),[other.id]);
 await assert.rejects(f.e.archivedSyncIndex(archive,'not-a-member'));
});

test('workspace writes notify resource participants once while unrelated seats only see the ledger',async t=>{
 const f=await fixture(t),other=await f.e.add(f.team.id,'监督');
 const path=join(f.dir,'answer_three.py'),base=f.e.observationOrigin('A',path)!;
 const write=(id:string,workingMembers:string[],actor='A')=>f.e.recordNativeBatch([{caller:'A',resource:path,version:id,
  origin:{...base,id,workingMembers,actorSessionId:actor},details:{resourceId:'native-file-1'},summary:'write'}]);
 await write('v1',[]);
 assert.equal(f.e.snapshot().messages.filter(m=>m.syncSummary).length,0);
 await f.e.subscribeResource(f.b,'native-file-1');
 await write('v2',[f.b,f.c]);
 await write('v3',[],'child');
 const notices=f.e.snapshot().messages.filter(m=>m.syncSummary);
 const ordered=(version:string)=>notices.filter(m=>m.syncSummary!.preview[0]!.version===version);
 const v2=ordered('v2');
 assert.deepEqual(v2.map(m=>m.target).sort(),[f.b,f.c].sort());
 assert.deepEqual(v2.map(m=>m.syncSummary!.receivedBecause![m.syncSummary!.recordIds[0]!]),[['subscription','working'],['working']]);
 assert.deepEqual(ordered('v3').map(m=>m.target).sort(),['A',f.b].sort());
 assert.ok(!notices.some(m=>m.target===other));
 assert.equal((await f.e.changes(other)).changes.length,3);
 const hidden=join(f.dir,'_seats','private.txt');
 await f.e.recordNativeBatch([{caller:'A',resource:hidden,version:'v4',origin:{...base,id:'v4',workingMembers:[other]},details:{},summary:'write'}]);
 assert.ok(!f.e.snapshot().messages.some(m=>m.target===other&&m.syncSummary));
 assert.equal((await f.e.changes(other)).changes.length,4);
});

test('active file interests follow the task owner checkout and end when the native task is complete',async t=>{
 const f=await fixture(t),team=f.e.snapshot().teams[0]!;
 const sessions=new Map(['A',f.b,f.c,'child'].map(id=>[id,{id,header:{cwd:id==='child'?join(f.dir,'checkout'):f.dir}}]));
 const task={status:'in_progress',ownerId:'child',writeScopes:['docs']};
 const ctx={sessions:{get:(id:string)=>sessions.get(id)},get:()=>({snapshot:(session:{id:string})=>({values:{agentTeam:{tasks:session.id===f.b?[task]:[]}}})})};
 const check=(path:string)=>workingOnFile(ctx as never,team,join(f.dir,path));
 assert.deepEqual(check('checkout/docs/a.md'),[f.b]);
 for(const outside of ['docs/a.md','checkout/docs-other/a.md'])assert.deepEqual(check(outside),[]);
 task.status='completed';assert.deepEqual(check('checkout/docs/a.md'),[]);
});
