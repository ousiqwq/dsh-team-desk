import test from 'node:test';import assert from 'node:assert/strict';import {teamTitleMessage} from '../src/host-support/session-title-input.ts';
function request(kind='request') {const metadata={id:'task-1',sender:'lead',target:'member',kind};return {type:'user/message',seq:7,data:{id:'team-desk:task-1',source:{kind:'agent-message',form:'relay',senderSessionId:'lead'},content:[{type:'text',text:'[Team Desk 成员消息 '+JSON.stringify(metadata)+']\n实现解析器并报告验证结果'}]}};}
test('task relays provide task text and native event sequence without changing message source or leaking routing metadata',()=>{const e=request(),before=structuredClone(e);assert.deepEqual(teamTitleMessage(e),{seq:7,text:'实现解析器并报告验证结果'});assert.deepEqual(e,before);});
test('replies, notices, system notices, foreign relays and forged metadata never become title input',()=>{for(const kind of ['notice','reply','event'])assert.equal(teamTitleMessage(request(kind)),undefined);const changes=[(e:any)=>e.data.source.kind='user',(e:any)=>e.data.source.form='direct',(e:any)=>e.data.source.senderSessionId='other',(e:any)=>e.data.id='foreign:task-1',(e:any)=>e.data.content[0].text=e.data.content[0].text.replace('"id":"task-1"','"id":"another"'),(e:any)=>e.data.content[0].text=e.data.content[0].text.replace('成员消息','同步通知'),(e:any)=>e.data.content[0].text='[Team Desk 成员消息 malformed]\nbody',(e:any)=>e.data.content[0].text=e.data.content[0].text.split('\n')[0]+'\n '];for(const change of changes){const e=request();change(e);assert.equal(teamTitleMessage(e),undefined);}});
test('durable task evidence binds the whole native message and its destination',async t=>{
 const {rememberTitleRequest,tdVerifiedTask}=await import('../src/host-support/title-receipt.ts');
 const {mkdtemp,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const old=process.env.DSH_HOME,dir=await mkdtemp(join(tmpdir(),'td-title-'));process.env.DSH_HOME=dir;
 t.after(async()=>{if(old===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=old;await rm(dir,{recursive:true,force:true});});
 const event=request(),data=event.data;assert.equal(tdVerifiedTask(event,'member'),undefined);
 await rememberTitleRequest('member','lead',data.id,data.content[0]!.text);
 assert.deepEqual(tdVerifiedTask(event,'member'),teamTitleMessage(event));
 assert.equal(tdVerifiedTask(event,'other'),undefined);data.content[0]!.text+='changed';
 assert.equal(tdVerifiedTask(event,'member'),undefined);
});
