import assert from 'node:assert/strict';
import {test} from 'node:test';
import {installMemberCatalog} from '../src/client/member-catalog.ts';
import type {SnapshotStore} from '@deepseek-ai/dsh-client-store';
import type {ViewData} from '../src/client/contracts.ts';

test('native catalog scope follows active members, renames, unrelated sessions and plugin disposal',t=>{
 const events=new EventTarget();
 const original=Object.getOwnPropertyDescriptor(globalThis,'window');
 Object.defineProperty(globalThis,'window',{configurable:true,value:events});
 t.after(()=>{if(original)Object.defineProperty(globalThis,'window',original);else Reflect.deleteProperty(globalThis,'window');});
 const members=[{sessionId:'s',label:'监督'},{sessionId:'w',label:'工作'},{sessionId:'old',label:'旧席位',active:false}];
 let teams=[{members}], listener=()=>{},changed=0;
 events.addEventListener('dsh:subagent-owners-changed',()=>changed++);
 const stop=installMemberCatalog({
  getSnapshot:()=>({state:{teams}}),subscribe:(fn:()=>void)=>{listener=fn;return ()=>{listener=()=>{};};}
 } as unknown as SnapshotStore<ViewData>);
 function roots(sessionId:string){
  const detail={sessionId,owners:''};events.dispatchEvent(new CustomEvent('dsh:subagent-owners',{detail}));
  return detail.owners?JSON.parse(detail.owners):[];
 }
 assert.deepEqual(roots('s'),members.slice(0,2));assert.deepEqual(roots('w'),roots('s'));
 assert.deepEqual(roots('ordinary'),[]);assert.deepEqual(roots('old'),[]);
 teams=[{members:[...members]}];listener();assert.equal(changed,1);
 teams=[{members:[members[0]!,{sessionId:'w',label:'校对'}]}];listener();assert.equal(roots('s')[1].label,'校对');
 stop();assert.deepEqual(roots('s'),[]);assert.equal(changed,3);
});
