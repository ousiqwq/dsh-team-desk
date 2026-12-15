import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Context} from '@deepseek-ai/cordis';
import type {TeamEngine} from '../src/domain/engine.ts';
import type {SeatRun} from '../src/domain/types.ts';
import {trackMemberRuns} from '../src/adapter/member-recovery.ts';

test('only an eligible interrupted seat resumes, with nonempty content and bounded attempts',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let event!:(s:{id:string},e:{type:string;data:unknown})=>void;
 const seats=['eligible','busy','new-input','uncertain','auth','silent','stopped','removed'];
 const sent=new Map<string,any[]>(),runs=new Map<string,SeatRun>();
 const agents=Object.fromEntries(seats.map(id=>[id,{status:'idle',inbox:{nextStep:[] as {id:string}[],nextTurn:[] as {id:string}[]},send(message:unknown){sent.set(id,[...(sent.get(id)??[]),message]);}}]));
 const team={epoch:'epoch',members:seats.map(sessionId=>({sessionId,active:true}))};
 const ctx={on(_name:string,cb:typeof event){event=cb;return ()=>{};},agents:{get:(id:string)=>agents[id]}} as unknown as Context;
 const engine={membership:()=>team,seatRun:(id:string)=>runs.get(id),memberInput:(id:string)=>id==='sync'?{system:true}:undefined,async setSeatRun(id:string,run:SeatRun){runs.set(id,run);}} as unknown as TeamEngine;
 t.after(trackMemberRuns(ctx,engine));
 const send=(id:string,type:string,data:unknown)=>event({id},{type,data});
 const input=(id:string)=>send(id,'user/message',{id:'question',source:{kind:'user'}});
 const fail=(id:string,code='STREAM_CLOSED')=>send(id,'turn/end',{reason:{kind:'error',error:{code,message:'connection interrupted'}}});
 for(const seat of seats)input(seat);
 send('uncertain','tool/call',{callId:'in-progress'});
 agents.busy!.status='running';agents['new-input']!.inbox.nextTurn.push({id:'human-next'});
 agents.silent!.inbox.nextStep.push({id:'team-desk:sync'});
 for(const seat of seats)fail(seat,seat==='auth'?'AUTH':'STREAM_CLOSED');
 send('stopped','turn/end',{reason:{kind:'aborted'}});
 team.members.find(m=>m.sessionId==='removed')!.active=false;
 t.mock.timers.tick(2000);
 assert.deepEqual([...sent.keys()].sort(),['eligible','silent']);
 const retry=sent.get('eligible')![0];assert.equal(retry.source.kind,'retry');assert.ok(retry.content[0].text.trim());
 send('eligible','user/message',retry);fail('eligible');t.mock.timers.tick(6000);
 assert.equal(sent.get('eligible')!.length,2);
 send('eligible','user/message',sent.get('eligible')![1]);fail('eligible');t.mock.timers.tick(60000);assert.equal(sent.get('eligible')!.length,2);
});

import {ReviewFailures,historicalReviewBlock} from '../src/adapter/review-failures.ts';
import type {SessionEvent} from '@deepseek-ai/dsh-session/types';
test('historical evidence is scoped to the last finished turn, exact input and structured review failure',()=>{
 const text={type:'text',text:'auto-review: reviewer ended with error CONTEXT_WINDOW_EXCEEDED'};
 const error={name:'AutoReviewFailedError',code:'AUTO_REVIEW_FAILED'};
 const events=[{type:'turn/start'},{type:'user/message',data:{id:'request'}},
  {type:'tool/call',data:{callId:'native',name:'read'}},
  {type:'tool/result',data:{error,message:{toolCallId:'native',content:[text],isError:true}}},
  {type:'turn/end',data:{reason:{kind:'completed'}}}];
 const read=(events:unknown[],input='request')=>historicalReviewBlock(events as SessionEvent[],input);
 assert.deepEqual(read(events),{tool:'read',reason:'review_context_overflow'});
 assert.equal(read(events,'other'),undefined);
 assert.equal(read([...events,{type:'turn/start'}]),undefined);
 assert.equal(read([...events.slice(0,-1),{type:'tool/ptc-dispatch',data:{name:'read',isError:false,content:[text]}},events.at(-1)]),undefined);
 assert.equal(read([...events.slice(0,3),{type:'tool/result',data:{message:{toolCallId:'native',content:[text],isError:true}}},events.at(-1)]),undefined);
});

test('explicit review denials and native approval responses preserve different reasons',()=>{
 for(const [name,code,reason] of [
  ['FsError','FS_SANDBOX_DENIED','file_sandbox_denied'],
  ['ApprovalError','APPROVAL_REJECTED','approval_rejected'],['ApprovalError','APPROVAL_CANCELLED','approval_cancelled'],
  ['ApprovalError','APPROVAL_UNAVAILABLE','approval_unavailable'],['AutoReviewDeniedError','AUTO_REVIEW_DENIED','auto_review_denied'],
 ]){
  const events=[{type:'turn/start'},{type:'user/message',data:{id:'req'}},
    {type:'tool/ptc-dispatch',data:{name:'read',content:[],isError:true,error:{name,code}}},
    {type:'turn/end',data:{reason:{kind:'completed'}}}];
  assert.deepEqual(historicalReviewBlock(events as SessionEvent[],'req'),{tool:'read',reason});
 }
});

test('provider, interruption and user actions have distinct escalation and retry behavior',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let listener!:(s:{id:string},e:{type:string,data:any})=>void;
 const issues:any[]=[], sent:any[]=[];
 const team={epoch:'e',members:[{sessionId:'seat'}]};
 let latest:SeatRun;
 const ctx={on(_name:string,fn:typeof listener){listener=fn;return ()=>{};},agents:{get:()=>({status:'idle',inbox:{nextStep:[],nextTurn:[]},send:(msg:unknown)=>sent.push(msg)})}} as unknown as Context;
 const engine={membership:()=>team,seatRun:()=>latest,memberInput:()=>undefined,async setSeatRun(_id:string,r:SeatRun,issue:unknown){latest=r;if(issue)issues.push(issue);}} as unknown as TeamEngine;
 t.after(trackMemberRuns(ctx,engine));
 const input=()=>listener({id:'seat'},{type:'user/message',data:{id:'q',source:{kind:'user'}}});
 const end=(reason:unknown)=>listener({id:'seat'},{type:'turn/end',data:{reason}});
 for(const code of ['AUTH','RATE_LIMIT','ACCOUNT_QUOTA','CONTEXT_WINDOW_EXCEEDED']){
   input();end({kind:'error',error:{code,message:'private provider response'}});
   assert.deepEqual(issues.at(-1),{stage:'attention',code});
 }
 input();end({kind:'max-tokens'});assert.equal(issues.at(-1).code,'MAX_TOKENS');
 input();end({kind:'aborted',reason:{kind:'user'}});assert.deepEqual(issues.at(-1),{stage:'stopped',code:'USER_STOP'});
 t.mock.timers.tick(10000);assert.equal(sent.length,0);
 input();
 for(let i=0;i<3;i++){
   end({kind:'error',error:{code:'STREAM_CLOSED',message:'interrupted'}});
   if(i<2){assert.equal(issues.at(-1).stage,'retrying');t.mock.timers.tick(i?6000:2000);listener({id:'seat'},{type:'user/message',data:sent.at(-1)});}
 }
 assert.equal(issues.at(-1).stage,'attention');assert.match(issues.at(-1).detail,/上限/);
 t.mock.timers.tick(10000);assert.equal(sent.length,2);
});


test('only a correlated native sandbox denial marks a shell operation as blocked',()=>{
 const reviews=new ReviewFailures();
 const finish=(id:string)=>reviews.observe({type:'tool/ptc-dispatch',data:{name:'bash',subCallId:id,isError:false,content:[{type:'text',text:'[sandbox: file access denied under read-only mode]'}]}} as SessionEvent);
 reviews.observeShell('ok',{kind:'foreground',exitCode:1,sandbox:{denied:false}});
 reviews.observeShell('denied',{kind:'foreground',sandbox:{denied:true}});
 finish('ok');assert.equal(reviews.latest(),undefined);assert.deepEqual(reviews.toolError(),['bash','SHELL_EXIT_1']);
 finish('denied');assert.deepEqual(reviews.latest(),{tool:'bash',reason:'shell_sandbox_denied'});
 finish('retry');assert.equal(reviews.latest(),undefined);
 assert.deepEqual(reviews.observed(),[{stage:'observed',tool:'bash',code:'SHELL_EXIT_1'},{stage:'observed',tool:'bash',code:'shell_sandbox_denied'}]);
});

test('a successful read clears only the failure for that file in both execution modes',()=>{
 for(const mode of ['direct','ptc']){
  const failures=new ReviewFailures();
  function read(callId:string,path:string,denied:boolean){
   const error=denied?{error:{name:'FsError',code:'FS_SANDBOX_DENIED'}}:{};
   const message={toolCallId:callId,isError:denied,content:[]};
   if(mode==='ptc')failures.observe({type:'tool/ptc-dispatch',data:{name:'read',subCallId:callId,arguments:{path},...message,...error}} as any);
   else{
    failures.observe({type:'tool/call',data:{callId,name:'read',arguments:JSON.stringify({path})}} as any);
    failures.observe({type:'tool/result',data:{message,...error}} as any);
   }
  }
  read('a','needed.md',true);read('b','other.md',false);
  assert.equal(failures.latest()?.reason,'file_sandbox_denied',mode);
  read('c','needed.md',false);assert.equal(failures.latest(),undefined,mode);assert.equal(failures.toolError(),undefined,mode);
 }
});
