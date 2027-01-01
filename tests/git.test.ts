import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,chmod,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {GitEngine} from '../src/domain/git/engine.ts';
import type {GitHost,GitScope} from '../src/domain/git/types.ts';
import {parseStatus} from '../src/domain/git/repository.ts';

async function setup(t:{after(fn:()=>Promise<void>):void}){
 const dir=await mkdtemp(join(tmpdir(),'team-git-')),root=join(dir,'project'),file=join(dir,'state.json');await mkdir(root);
 const cwd=new Map([['A',root],['B',root]]);
 const host:GitHost={removeTemporaryIndex:async(_actor,path)=>{await rm(path,{force:true});},cwd:async actor=>cwd.get(actor)!,run:async(_actor,path,args,options={})=>{
  const p=spawn('git',args,{cwd:path,env:{...process.env,GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid',GIT_CONFIG_NOSYSTEM:'1',GIT_CEILING_DIRECTORIES:dir,...options.env},stdio:['pipe','pipe','pipe'],signal:options.signal});let stdout='',stderr='';p.stdout.on('data',b=>stdout+=b);p.stderr.on('data',b=>stderr+=b);p.stdin.end(options.input);
  const code=await new Promise<number>((r,j)=>{p.on('error',j);p.on('close',c=>r(c??-1));});if(!(options.allow??[0]).includes(code))throw Error(stderr||'git failed');return {stdout,stderr,exitCode:code};
 },worktree:async(actor,request)=>{const name=request.name??'task-'+actor,path=join(dir,name);await host.run(actor,cwd.get(actor)!,['worktree','add','-b',name,path,request.from??'HEAD']);cwd.set(actor,path);return {path,branch:name,baseCommit:(await host.run(actor,path,['rev-parse','HEAD'])).stdout.trim(),repositoryRoot:root};}};
 await host.run('A',root,['init','-b','main']);await writeFile(join(root,'code.txt'),'v1\n');await writeFile(join(root,'user.txt'),'user baseline\n');await host.run('A',root,['add','--','code.txt','user.txt']);await host.run('A',root,['commit','-m','Initial fixture']);
 const engine=new GitEngine(file,host);await engine.load();t.after(async()=>{await engine.dispose();await rm(dir,{recursive:true,force:true});});
 const scope=(actor:string):GitScope=>({actor,teamId:'TEAM',projectId:'PROJECT',projectRoot:root});
 return {dir,root,file,host,engine,scope,cwd};
}
async function partialFixture(t:{after(fn:()=>Promise<void>):void}){
 const f=await setup(t),a=f.scope('A'),file='code.txt',original=Array.from({length:40},(_,i)=>`line ${i+1}`).join('\n')+'\n';
 await writeFile(join(f.root,file),original);await f.host.run('A',f.root,['add',file]);await f.host.run('A',f.root,['commit','-m','Long baseline']);
 const changed=original.replace('line 2\n','changed first\nextra first\n').replace('line 32\n','changed second\n');await writeFile(join(f.root,file),changed);
 const preview=await f.engine.partial(a,[file]);assert.equal(preview.files[0]!.hunks.length,2);
 return {...f,a,original,changed,preview,input:{key:'partial',expectedHead:preview.head,paths:preview.paths,snapshot:preview.snapshot,hunks:[preview.files[0]!.hunks[1]!.id],message:'Select second hunk'}};
}
test('selected hunks commit exactly their content and preserve working bytes and unrelated staged data',async t=>{
 const f=await partialFixture(t);await writeFile(join(f.root,'user.txt'),'user stage\n');await f.host.run('A',f.root,['add','user.txt']);
 const result=await f.engine.commitHunks(f.a,f.input) as {sha:string};
 assert.equal((await f.host.run('A',f.root,['show','HEAD:code.txt'])).stdout,f.original.replace('line 32\n','changed second\n'));
 assert.equal(await readFile(join(f.root,'code.txt'),'utf8'),f.changed);assert.equal((await f.host.run('A',f.root,['show',':user.txt'])).stdout,'user stage\n');
 assert.equal((await f.host.run('A',f.root,['diff','--cached','--name-only'])).stdout,'user.txt\n');assert.deepEqual(await f.engine.commitHunks(f.a,f.input),result);
 const left=await f.engine.partial(f.a,['code.txt']);assert.equal(left.files[0]!.hunks.length,1);await f.engine.commitHunks(f.a,{...f.input,key:'remaining',expectedHead:left.head,snapshot:left.snapshot,hunks:[left.files[0]!.hunks[0]!.id]});assert.equal((await f.host.run('A',f.root,['show','HEAD:code.txt'])).stdout,f.changed);
});
test('a stale partial preview does not commit or block a refreshed selection',async t=>{
 const f=await partialFixture(t);await writeFile(join(f.root,'code.txt'),f.changed+'new tail\n');
 await assert.rejects(f.engine.commitHunks(f.a,f.input),/GIT_PARTIAL_STALE/);assert.equal((await f.engine.status(f.a)).head,f.preview.head);assert.equal(f.engine.snapshot().operations.at(-1)!.state,'failed');
 const next=await f.engine.partial(f.a,['code.txt']);assert.ok(await f.engine.commitHunks(f.a,{...f.input,key:'fresh',snapshot:next.snapshot,hunks:[next.files[0]!.hunks[0]!.id]}));
});
test('partial selectors reject unknown or duplicate IDs and staged selected paths without touching index',async t=>{
 const f=await partialFixture(t),index=(await f.host.run('A',f.root,['write-tree'])).stdout;
 await assert.rejects(f.engine.commitHunks(f.a,{...f.input,key:'forged',hunks:['a'.repeat(64)]}),/GIT_PARTIAL_STALE/);
 await assert.rejects(f.engine.commitHunks(f.a,{...f.input,hunks:[...f.input.hunks,...f.input.hunks]}),/GIT_ARGUMENT/);
 assert.equal((await f.host.run('A',f.root,['write-tree'])).stdout,index);
 await f.host.run('A',f.root,['add','code.txt']);const staged=(await f.host.run('A',f.root,['write-tree'])).stdout;
 const preview=await f.engine.partial(f.a,['code.txt']);assert.ok(preview.files[0]!.unavailable);assert.equal(preview.files[0]!.hunks.length,0);
 await assert.rejects(f.engine.commitHunks(f.a,{...f.input,key:'staged'}),/GIT_PARTIAL_STALE/);assert.equal((await f.host.run('A',f.root,['write-tree'])).stdout,staged);
});
test('partial commit requires explicit shared-checkout consent and enforces project paths',async t=>{
 const f=await partialFixture(t);await f.engine.status(f.scope('B'));await assert.rejects(f.engine.commitHunks(f.a,f.input),/GIT_SHARED_CHECKOUT/);
 await assert.rejects(f.engine.partial(f.a,['../outside']),/GIT_PROJECT_SCOPE/);assert.ok(await f.engine.commitHunks(f.a,{...f.input,shared:true}));
});
test('partial commit honors failing hooks and leaves real index and working changes intact',async t=>{
 const f=await partialFixture(t),index=(await f.host.run('A',f.root,['write-tree'])).stdout;
 await writeFile(join(f.root,'.git/hooks/pre-commit'),'#!/bin/sh\nexit 1\n',{mode:0o755});await assert.rejects(f.engine.commitHunks(f.a,f.input));
 assert.equal((await f.engine.status(f.a)).head,f.preview.head);assert.equal((await f.host.run('A',f.root,['write-tree'])).stdout,index);assert.equal(await readFile(join(f.root,'code.txt'),'utf8'),f.changed);
});
test('lost partial commit response reconciles selected index hunks after restart without duplicating commit',async t=>{
 const f=await partialFixture(t),run=f.host.run;let failed=false;f.host.run=async(...args)=>{const value=await run(...args);if(args[2][0]==='commit'&&args[3]?.env?.GIT_INDEX_FILE&&!failed){failed=true;throw Error('Lost partial response');}return value;};
 await assert.rejects(f.engine.commitHunks(f.a,f.input),/Lost partial response/);const op=f.engine.snapshot().operations.at(-1)!;assert.equal(op.state,'uncertain');await f.engine.dispose();
 const engine=new GitEngine(f.file,f.host);await engine.load();try{const resolved=await engine.reconcile(f.a,op.id);assert.equal(resolved.state,'completed');assert.equal((await f.host.run('A',f.root,['diff','--cached','--name-only'])).stdout,'');assert.equal((await f.host.run('A',f.root,['rev-list','--count','HEAD'])).stdout.trim(),'3');assert.deepEqual(await engine.commitHunks(f.a,f.input),resolved.result);}finally{await engine.dispose();}
});
test('concurrent staging after partial commit is preserved and requires explicit index recovery',async t=>{
 const f=await partialFixture(t),run=f.host.run;let changed=false;f.host.run=async(...args)=>{const value=await run(...args);if(args[2][0]==='commit'&&args[3]?.env?.GIT_INDEX_FILE&&!changed){changed=true;await run('A',f.root,['add','code.txt']);}return value;};
 await assert.rejects(f.engine.commitHunks(f.a,f.input),/GIT_PARTIAL_INDEX_PENDING/);assert.equal((await f.host.run('A',f.root,['show',':code.txt'])).stdout,f.changed);
 const op=f.engine.snapshot().operations.at(-1)!;await assert.rejects(f.engine.reconcile(f.a,op.id),/GIT_PARTIAL_INDEX_PENDING/);assert.equal((await f.host.run('A',f.root,['show',':code.txt'])).stdout,f.changed);
 await f.host.run('A',f.root,['reset','--quiet',f.preview.head,'--','code.txt']);assert.equal((await f.engine.reconcile(f.a,op.id)).state,'completed');assert.equal(await readFile(join(f.root,'code.txt'),'utf8'),f.changed);
});
test('hooks changing the selected commit tree cannot be reported as a successful partial selection',async t=>{
 const f=await partialFixture(t);await writeFile(join(f.root,'user.txt'),'hook-added\n');await writeFile(join(f.root,'.git/hooks/pre-commit'),'#!/bin/sh\ngit add user.txt\n',{mode:0o755});
 await assert.rejects(f.engine.commitHunks(f.a,f.input),/GIT_OPERATION_UNCERTAIN/);const op=f.engine.snapshot().operations.at(-1)!;await assert.rejects(f.engine.reconcile(f.a,op.id),/GIT_OPERATION_UNCERTAIN/);
 assert.equal((await f.host.run('A',f.root,['show',':user.txt'])).stdout,'user baseline\n');assert.equal(op.state,'uncertain');
});
test('partial previews mark binary, new, removed, mode-only and LFS files as whole-file selections',async t=>{
 const f=await partialFixture(t);await writeFile(join(f.root,'bin'),'before\0bytes');await writeFile(join(f.root,'asset'),'version https://git-lfs.github.com/spec/v1\noid sha256:'+'a'.repeat(64)+'\nsize 3\n');await writeFile(join(f.root,'.gitattributes'),'asset filter=lfs\n');await f.host.run('A',f.root,['add','bin','asset','.gitattributes']);await f.host.run('A',f.root,['commit','-m','Other formats']);await writeFile(join(f.root,'bin'),'after\0bytes');await writeFile(join(f.root,'asset'),'new entity');await writeFile(join(f.root,'new'),'new');await rm(join(f.root,'user.txt'));await chmod(join(f.root,'code.txt'),0o755);
 const p=await f.engine.partial(f.a,['bin','asset','new','user.txt','code.txt']);assert.ok(p.files.every(file=>file.unavailable&&file.hunks.length===0));
});
test('two Team Desk conversations exchange, review and integrate real Git commits through separate worktrees',async t=>{
 const f=await setup(t),a=f.scope('A'),b=f.scope('B'),initial=await f.engine.status(a);await f.engine.status(b);
 await f.engine.worktree(a,{key:'work-a',expectedHead:initial.head,name:'task-a'});
 await writeFile(join(f.cwd.get('A')!,'code.txt'),'v2 from A\n');const commit=await f.engine.commit(a,{key:'commit-a',expectedHead:initial.head,paths:['code.txt'],message:'Implement task A'}) as {sha:string};
 const proposal=await f.engine.propose(a,{sourceSha:commit.sha,targetRef:'refs/heads/main',expectedTarget:initial.head,summary:'Task A implementation',evidence:['code.txt']});
 const reviewed=await f.engine.review(b,{proposalId:proposal.id,expected:proposal.revision,sourceSha:commit.sha,targetSha:initial.head,outcome:'passed',note:'Read exact commit and checked output'});
 const result=await f.engine.integrate(b,{key:'integrate-a',proposalId:proposal.id,expected:reviewed.revision,strategy:'ff-only',requireReview:true}) as {sha:string};
 assert.equal(result.sha,commit.sha);assert.equal(await readFile(join(f.root,'code.txt'),'utf8'),'v2 from A\n');
 assert.equal(f.engine.snapshot().proposals[0]!.integratedSha,commit.sha);
 assert.equal((await f.engine.commit(a,{key:'commit-a',expectedHead:initial.head,paths:['code.txt'],message:'Implement task A'}) as {sha:string}).sha,commit.sha);
});
test('native Git commit preserves unrelated staged user content and stale writes cannot create a second managed commit',async t=>{
 const f=await setup(t),a=f.scope('A'),initial=await f.engine.status(a);
 await writeFile(join(f.root,'user.txt'),'user staged work\n');await f.host.run('A',f.root,['add','--','user.txt']);const staged=(await f.host.run('A',f.root,['show',':user.txt'])).stdout;
 await writeFile(join(f.root,'code.txt'),'task work\n');await f.engine.commit(a,{key:'one',expectedHead:initial.head,paths:['code.txt'],message:'Only task file'});
 assert.equal((await f.host.run('A',f.root,['show',':user.txt'])).stdout,staged);assert.equal((await f.host.run('A',f.root,['show','HEAD:user.txt'])).stdout,'user baseline\n');
 await assert.rejects(f.engine.commit(a,{key:'stale',expectedHead:initial.head,paths:['code.txt'],message:'stale'}),/GIT_STALE_HEAD/);
 await assert.rejects(f.engine.commit(a,{key:'outside',expectedHead:(await f.engine.status(a)).head,paths:['../state.json'],message:'outside'}),/GIT_PROJECT_SCOPE/);
});
test('shared checkout requires an explicit joint commit; no implicit capture of another conversation',async t=>{
 const f=await setup(t),a=f.scope('A'),initial=await f.engine.status(a);await f.engine.status(f.scope('B'));await writeFile(join(f.root,'code.txt'),'joint work\n');
 await assert.rejects(f.engine.commit(a,{key:'deny',expectedHead:initial.head,paths:['code.txt'],message:'task'}),/GIT_SHARED_CHECKOUT/);
 assert.ok(await f.engine.commit(a,{key:'joint',expectedHead:initial.head,paths:['code.txt'],message:'Joint task',shared:true}));
});
test('source branch advances invalidate an earlier exact-commit review',async t=>{
 const f=await setup(t),a=f.scope('A'),b=f.scope('B'),initial=await f.engine.status(a);await f.engine.worktree(a,{key:'work',expectedHead:initial.head,name:'task'});
 await writeFile(join(f.cwd.get('A')!,'code.txt'),'v2\n');const v2=await f.engine.commit(a,{key:'v2',expectedHead:initial.head,paths:['code.txt'],message:'v2'}) as {sha:string};
 const p=await f.engine.propose(a,{sourceSha:v2.sha,targetRef:'refs/heads/main',expectedTarget:initial.head,summary:'v2'});
 await writeFile(join(f.cwd.get('A')!,'code.txt'),'v3\n');await f.engine.commit(a,{key:'v3',expectedHead:v2.sha,paths:['code.txt'],message:'v3'});
 await assert.rejects(f.engine.review(b,{proposalId:p.id,expected:p.revision,sourceSha:p.sourceSha,targetSha:p.targetSha,outcome:'passed',note:'old'}),/GIT_REVIEW_STALE/);
});
test('uncertain commit recovers from exact native Git evidence after restart without repeating it',async t=>{
 const f=await setup(t),a=f.scope('A'),initial=await f.engine.status(a),run=f.host.run;let injected=false;
 f.host.run=async(...args)=>{const r=await run(...args);if(args[2][0]==='commit'&&!injected){injected=true;throw Error('Lost response after native commit');}return r;};
 await writeFile(join(f.root,'code.txt'),'recover\n');await assert.rejects(f.engine.commit(a,{key:'recover',expectedHead:initial.head,paths:['code.txt'],message:'Recover once'}),/Lost response/);
 const op=f.engine.snapshot().operations[0]!;assert.equal(op.state,'uncertain');await f.engine.dispose();
 const resumed=new GitEngine(f.file,f.host);await resumed.load();try{const record=await resumed.reconcile(a,op.id);assert.equal(record.state,'completed');const count=(await f.host.run('A',f.root,['rev-list','--count','HEAD'])).stdout.trim();assert.equal(count,'2');}finally{await resumed.dispose();}
});
test('porcelain parser preserves spaces, newlines and rename source paths',()=>{
 assert.deepEqual(parseStatus(' M file with spaces\0R  new\nname\0old name\0'),[{status:' M',path:'file with spaces'},{status:'R ',path:'new\nname',from:'old name'}]);
});
test('Git outbox survives notification failure and restart without repeating Git mutation',async t=>{
 const f=await setup(t),a=f.scope('A'),initial=await f.engine.status(a);await writeFile(join(f.root,'code.txt'),'durable fact\n');const committed=await f.engine.commit(a,{key:'durable',expectedHead:initial.head,paths:['code.txt'],message:'Fact'});await f.engine.dispose();
 let unavailable=true;const seen:string[]=[];const engine=new GitEngine(f.file,f.host,async n=>{if(unavailable)throw Error('core writer temporarily unavailable');seen.push(n.id);});await engine.load();try{
  await assert.rejects(engine.flushNotices(),/temporarily unavailable/);assert.equal(engine.snapshot().notices?.filter(n=>!n.deliveredAt).length,1);unavailable=false;await engine.flushNotices();await engine.flushNotices();assert.equal(seen.length,1);assert.deepEqual(await engine.commit(a,{key:'durable',expectedHead:initial.head,paths:['code.txt'],message:'Fact'}),committed);assert.equal((await f.host.run('A',f.root,['rev-list','--count','HEAD'])).stdout.trim(),'2');
 }finally{await engine.dispose();}
});
test('a later request for changes revokes an earlier approval of the same pinned proposal',async t=>{
 const f=await setup(t),a=f.scope('A'),b=f.scope('B'),initial=await f.engine.status(a);await f.engine.worktree(a,{key:'tree',expectedHead:initial.head,name:'revocation'});await writeFile(join(f.cwd.get('A')!,'code.txt'),'v2\n');const c=await f.engine.commit(a,{key:'commit',expectedHead:initial.head,paths:['code.txt'],message:'v2'}) as {sha:string};
 let p=await f.engine.propose(a,{sourceSha:c.sha,targetRef:'refs/heads/main',expectedTarget:initial.head,summary:'Review'});
 p=await f.engine.review(b,{proposalId:p.id,expected:p.revision,sourceSha:p.sourceSha,targetSha:p.targetSha,outcome:'passed',note:'Initially passed'});p=await f.engine.review(b,{proposalId:p.id,expected:p.revision,sourceSha:p.sourceSha,targetSha:p.targetSha,outcome:'changes_requested',note:'Found an issue'});
 await assert.rejects(f.engine.integrate(b,{key:'blocked',proposalId:p.id,expected:p.revision,strategy:'ff-only',requireReview:true}),/GIT_REVIEW_REQUIRED/);
});
test('merge conflicts retain real files and require explicit verified resolution after native abort',async t=>{
 const f=await setup(t),a=f.scope('A'),b=f.scope('B'),initial=await f.engine.status(a);await f.engine.worktree(a,{key:'tree',expectedHead:initial.head,name:'conflict'});await writeFile(join(f.cwd.get('A')!,'code.txt'),'task version\n');const c=await f.engine.commit(a,{key:'a',expectedHead:initial.head,paths:['code.txt'],message:'task'}) as {sha:string};
 await writeFile(join(f.root,'code.txt'),'target version\n');const target=await f.engine.commit(b,{key:'b',expectedHead:initial.head,paths:['code.txt'],message:'target'}) as {sha:string};const p=await f.engine.propose(a,{sourceSha:c.sha,targetRef:'refs/heads/main',expectedTarget:target.sha,summary:'Conflicting task'});
 await assert.rejects(f.engine.integrate(b,{key:'merge',proposalId:p.id,expected:p.revision,strategy:'merge'}));const op=f.engine.snapshot().operations.find(o=>o.action==='integrate')!;assert.equal(op.state,'uncertain');assert.match(await readFile(join(f.root,'code.txt'),'utf8'),/<<<<<<</);
 await assert.rejects(f.engine.resolve(b,{operationId:op.id,expectedHead:target.sha,reason:'not yet resolved'}),/GIT_CHECKOUT_BUSY/);
 await f.host.run('B',f.root,['merge','--abort']);const resolved=await f.engine.resolve(b,{operationId:op.id,expectedHead:target.sha,reason:'Verified native abort; original target content restored'});assert.equal(resolved.state,'resolved');assert.equal(await readFile(join(f.root,'code.txt'),'utf8'),'target version\n');assert.equal(f.engine.snapshot().proposals[0]?.integratedSha,undefined);
});
test('unsupported Git store versions and malformed nested records remain byte-for-byte intact',async t=>{
 const f=await setup(t);await f.engine.dispose();for(const raw of [{version:3,revision:0,repositories:[],checkouts:[],proposals:[],operations:[]},{version:1,revision:0,repositories:[{id:'bad'}],checkouts:[],proposals:[],operations:[]}]){
  const original=JSON.stringify(raw);await writeFile(f.file,original);const engine=new GitEngine(f.file,f.host);await assert.rejects(engine.load(),/GIT_STATE_VERSION/);assert.equal(await readFile(f.file,'utf8'),original);
 }
});
test('explicit initialization stages no files and two initial-commit retries remain one real commit',async t=>{
 const f=await setup(t),root=join(f.dir,'fresh');await mkdir(root);await writeFile(join(root,'selected.txt'),'selected\n');await writeFile(join(root,'keep.txt'),'not selected\n');const a={...f.scope('A'),projectId:'FRESH',projectRoot:root};f.cwd.set('A',root);
 const initialized=await f.engine.initialize(a,{key:'init'});assert.equal(initialized.head,'');assert.equal(initialized.files.length,2);assert.equal((await f.host.run('A',root,['diff','--cached','--name-only'])).stdout,'');
 const input={key:'first',expectedHead:'',paths:['selected.txt'],message:'Initial selected task file'};const first=await f.engine.commit(a,input);assert.deepEqual(await f.engine.commit(a,input),first);assert.equal((await f.host.run('A',root,['rev-list','--count','HEAD'])).stdout.trim(),'1');assert.equal((await f.host.run('A',root,['ls-tree','--name-only','HEAD'])).stdout,'selected.txt\n');
});
test('an empty outbox flush cannot disable notification delivery for subsequent commits',async t=>{
 const f=await setup(t);await f.engine.dispose();const seen:string[]=[];const engine=new GitEngine(f.file,f.host,async n=>{seen.push(n.id);});await engine.load();try{await engine.flushNotices();const a=f.scope('A'),initial=await engine.status(a);await writeFile(join(f.root,'code.txt'),'later\n');await engine.commit(a,{key:'later',expectedHead:initial.head,paths:['code.txt'],message:'Later fact'});await engine.flushNotices();assert.equal(seen.length,1);}finally{await engine.dispose();}
});
test('different native actors within the same outer member cannot satisfy independent Git review',async t=>{
 const f=await setup(t),a={...f.scope('A'),memberSessionId:'ROOT-A'},sibling={...f.scope('B'),memberSessionId:'ROOT-A'},b={...f.scope('B'),memberSessionId:'ROOT-B'},initial=await f.engine.status(a);await f.engine.worktree(a,{key:'tree',expectedHead:initial.head,name:'native-independent'});await writeFile(join(f.cwd.get('A')!,'code.txt'),'child work\n');const c=await f.engine.commit(a,{key:'commit',expectedHead:initial.head,paths:['code.txt'],message:'Native actor work'}) as {sha:string};let p=await f.engine.propose(a,{sourceSha:c.sha,targetRef:'refs/heads/main',expectedTarget:initial.head,summary:'Independent review'});
 p=await f.engine.review(sibling,{proposalId:p.id,expected:p.revision,sourceSha:p.sourceSha,targetSha:p.targetSha,outcome:'passed',note:'Sibling claim'});await assert.rejects(f.engine.integrate(b,{key:'deny',proposalId:p.id,expected:p.revision,strategy:'ff-only',requireReview:true}),/GIT_REVIEW_REQUIRED/);
 p=await f.engine.review(b,{proposalId:p.id,expected:p.revision,sourceSha:p.sourceSha,targetSha:p.targetSha,outcome:'passed',note:'Different outer member'});assert.ok(await f.engine.integrate(b,{key:'allow',proposalId:p.id,expected:p.revision,strategy:'ff-only',requireReview:true}));
});
test('Git archives preserve commit retry identity and reject corrupted evidence',async t=>{
 const f=await setup(t),a=f.scope('A'),initial=await f.engine.status(a);await writeFile(join(f.root,'code.txt'),'archived task\n');const input={key:'archive',expectedHead:initial.head,paths:['code.txt'],message:'Archived commit'},result=await f.engine.commit(a,input);const ref=await f.engine.archive(a,Date.now());assert.ok('id'in ref);if(!('id'in ref))return;
 assert.equal(f.engine.snapshot().operations.length,0);assert.deepEqual(await f.engine.commit(a,input),result);assert.equal((await f.engine.history(a,ref.id)).operations.length,1);const path=join(f.file+'.archives',ref.id+'.json');await writeFile(path,'{}');await assert.rejects(f.engine.history(a,ref.id),/GIT_ARCHIVE_INTEGRITY/);assert.equal(f.engine.snapshot().archives?.length,1);
});
test('new file commits preserve unrelated staged bytes and treat Git pathspec syntax literally',async t=>{
 const f=await setup(t),a=f.scope('A'),initial=await f.engine.status(a);await writeFile(join(f.root,'user.txt'),'keep staged\n');await f.host.run('A',f.root,['add','user.txt']);await writeFile(join(f.root,'literal[1].txt'),'new literal path\n');await writeFile(join(f.root,'literal1.txt'),'not selected\n');await f.engine.commit(a,{key:'literal',expectedHead:initial.head,paths:['literal[1].txt'],message:'New literal file'});
 assert.equal((await f.host.run('A',f.root,['show',':user.txt'])).stdout,'keep staged\n');assert.equal((await f.host.run('A',f.root,['show','HEAD:literal[1].txt'])).stdout,'new literal path\n');assert.equal((await f.host.run('A',f.root,['ls-files','--','literal1.txt'])).stdout,'');
});
test('legacy Git store migration preserves evidence, backs up original bytes and requires a current review',async t=>{
 const f=await setup(t),a=f.scope('A'),b=f.scope('B'),initial=await f.engine.status(a);await f.engine.worktree(a,{key:'tree',expectedHead:initial.head,name:'legacy'});await writeFile(join(f.cwd.get('A')!,'code.txt'),'legacy proposal\n');const c=await f.engine.commit(a,{key:'commit',expectedHead:initial.head,paths:['code.txt'],message:'Legacy proposal'}) as {sha:string};let p=await f.engine.propose(a,{sourceSha:c.sha,targetRef:'refs/heads/main',expectedTarget:initial.head,summary:'Legacy proposal'});p=await f.engine.review(b,{proposalId:p.id,expected:p.revision,sourceSha:p.sourceSha,targetSha:p.targetSha,outcome:'passed',note:'Legacy review'});await f.engine.dispose();
 const old=JSON.parse(await readFile(f.file,'utf8'));old.version=1;for(const proposal of old.proposals)for(const review of proposal.reviews)delete review.protocol;const bytes=JSON.stringify(old);await writeFile(f.file,bytes);
 const resumed=new GitEngine(f.file,f.host);await resumed.load();try{assert.equal(resumed.snapshot().version,2);assert.equal(resumed.snapshot().proposals[0]!.reviews[0]!.note,'Legacy review');const backups=(await import('node:fs/promises')).readdir;const names=await backups(f.dir);assert.equal(await readFile(join(f.dir,names.find(n=>n.includes('.schema1-'))!),'utf8'),bytes);await assert.rejects(resumed.integrate(b,{key:'old-review',proposalId:p.id,expected:p.revision,strategy:'ff-only',requireReview:true}),/GIT_REVIEW_REQUIRED/);}finally{await resumed.dispose();}
});

test('pinned proposal comparison ignores dirty worktrees and advanced source refs without touching index',async t=>{
 const f=await setup(t),a=f.scope('A'),b=f.scope('B'),base=await f.engine.status(a);
 await f.engine.worktree(a,{key:'cmp-work',expectedHead:base.head,name:'compare-work'});
 await writeFile(join(f.cwd.get('A')!,'code.txt'),'pinned result\n');const result=await f.engine.commit(a,{key:'cmp-commit',expectedHead:base.head,paths:['code.txt'],message:'pinned'}) as {sha:string};
 const p=await f.engine.propose(a,{sourceSha:result.sha,targetRef:'refs/heads/main',expectedTarget:base.head,summary:'Compare fixed commits'});
 await writeFile(join(f.root,'user.txt'),'unrelated dirty bytes\n');await f.host.run('B',f.root,['add','user.txt']);const before=(await f.host.run('B',f.root,['write-tree'])).stdout;
 await writeFile(join(f.cwd.get('A')!,'code.txt'),'later source change\n');await f.engine.commit(a,{key:'later',expectedHead:result.sha,paths:['code.txt'],message:'later'});
 const diff=await f.engine.compare(b,p.id,p.revision);assert.equal(diff.targetSha,base.head);assert.equal(diff.sourceSha,result.sha);assert.match(diff.patch,/\+pinned result/);assert.doesNotMatch(diff.patch,/later source|unrelated dirty/);assert.equal((await f.host.run('B',f.root,['write-tree'])).stdout,before);
 await assert.rejects(f.engine.compare(b,p.id,999),/GIT_COMPARE_STALE/);await assert.rejects(f.engine.compare({...b,teamId:'other'},p.id,p.revision),/GIT_COMPARE_STALE/);
});
test('LFS inspection works without git-lfs and distinguishes pointers, verified content, changes, missing and bounded reads',async t=>{
 const f=await setup(t),a=f.scope('A'),{createHash}=await import('node:crypto');const content=Buffer.from('fixture entity'),oid=createHash('sha256').update(content).digest('hex'),pointer='version https://git-lfs.github.com/spec/v1\noid sha256:'+oid+'\nsize '+content.length+'\n';
 for(const name of ['pointer.bin','entity.bin','modified.bin','missing.bin','big.bin'])await writeFile(join(f.root,name),pointer);
 await f.host.run('A',f.root,['add','.']);await writeFile(join(f.root,'entity.bin'),content);await writeFile(join(f.root,'modified.bin'),'changed');await rm(join(f.root,'missing.bin'));
 f.host.readWorkingFile=async(_id,root,path)=>{if(path==='big.bin')return {kind:'unchecked'};try{return {kind:'bytes',bytes:await readFile(join(root,path))};}catch{return {kind:'missing'};}};
 const report=await f.engine.lfs(a),states=Object.fromEntries(report.files.map(f=>[f.path,f.state]));assert.deepEqual(states,{'big.bin':'unchecked','entity.bin':'materialized','missing.bin':'missing','modified.bin':'modified','pointer.bin':'pointer'});assert.equal(report.complete,true);
});

test('partial commits preserve Unicode names, CRLF and no-final-newline bytes across multiple files and worktrees',async t=>{
 const f=await setup(t),a=f.scope('A');const paths=['空 格.txt','end.txt','empty.txt'],before=['甲\r\n乙\r\n','last line',''];
 for(let i=0;i<paths.length;i++)await writeFile(join(f.root,paths[i]!),before[i]!);
 await f.host.run('A',f.root,['add','--',...paths]);await f.host.run('A',f.root,['commit','-m','Line endings']);const head=(await f.engine.status(a)).head;
 await f.engine.worktree(a,{key:'partial-worktree',expectedHead:head,name:'partial-branch'});
 const after=['甲\r\n丙\r\n','last changed','first line'];
 for(let i=0;i<paths.length;i++)await writeFile(join(f.cwd.get('A')!,paths[i]!),after[i]!);
 const p=await f.engine.partial(a,paths);assert.ok(p.files.every(v=>v.hunks.length===1));
 await f.engine.commitHunks(a,{key:'multi-partial',expectedHead:p.head,paths:p.paths,snapshot:p.snapshot,hunks:p.files.flatMap(v=>v.hunks.map(h=>h.id)),message:'Exact bytes'});
 for(let i=0;i<paths.length;i++){assert.equal((await f.host.run('A',f.cwd.get('A')!,['show','HEAD:'+paths[i]])).stdout,after[i]);assert.equal(await readFile(join(f.root,paths[i]!),'utf8'),before[i]);}
 assert.equal((await f.host.run('A',f.cwd.get('A')!,['status','--porcelain'])).stdout,'');
 const indexPath=(await f.host.run('A',f.cwd.get('A')!,['rev-parse','--path-format=absolute','--git-dir'])).stdout.trim();assert.ok((await readdir(indexPath)).every(n=>!n.startsWith('team-desk-index-')));
});
test('removing all content is a text hunk and preserves the empty working file',async t=>{
 const f=await setup(t),a=f.scope('A');await writeFile(join(f.root,'code.txt'),'');const p=await f.engine.partial(a,['code.txt']);
 await f.engine.commitHunks(a,{key:'empty',expectedHead:p.head,paths:p.paths,snapshot:p.snapshot,hunks:p.files.flatMap(v=>v.hunks.map(h=>h.id)),message:'Empty existing file'});
 assert.equal((await f.host.run('A',f.root,['show','HEAD:code.txt'])).stdout,'');assert.equal((await f.host.run('A',f.root,['status','--porcelain'])).stdout,'');
});
test('Git discovery errors never turn a failed status into a repository initialization',async t=>{
 const {host,engine,scope}=await setup(t);const calls:string[][]=[];
 for(const diagnostic of ['fatal: detected dubious ownership in repository','fatal: unable to access working directory: Permission denied']){
   host.run=async(_actor,_dir,args)=>{calls.push(args);return {exitCode:128,stdout:'',stderr:diagnostic};};
   await assert.rejects(engine.initialize(scope('A'),{key:'must-not-write'}),{code:'GIT_DISCOVERY_FAILED'});
 }
 assert.deepEqual(calls,[['rev-parse','--show-toplevel'],['rev-parse','--show-toplevel']]);
 assert.equal(engine.snapshot().operations.length,0);
});
