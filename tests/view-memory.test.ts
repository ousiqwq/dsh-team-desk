import {test} from 'node:test';import assert from 'node:assert/strict';
import {ViewMemory} from '../src/client/view-memory.ts';import type {Team} from '../src/domain/types.ts';
const team=(id='one',hidden:string[]=[])=>({id,order:['a','b','c'],hidden,members:['a','b','c'].map(sessionId=>({sessionId}))}) as Team;
function storage(){let value:string|null=null;return {getItem:()=>value,setItem:(_key:string,next:string)=>{value=next;}};}
test('leaving and revisiting independent teams keeps focused pane and maximization across reload',()=>{
 const s=storage(),m=new ViewMemory(s);m.remember({teamId:'one',sessionId:'b',maximized:'b'});m.leave();m.remember({teamId:'two',sessionId:'c',maximized:''});const restored=new ViewMemory(s);
 assert.equal(restored.current?.teamId,'two');assert.deepEqual(restored.forTeam(team('one')),{teamId:'one',sessionId:'b',maximized:'b'});assert.equal(restored.forTeam(team('two')).sessionId,'c');restored.leave();assert.equal(new ViewMemory(s).current,null);assert.equal(new ViewMemory(s).forTeam(team('one')).sessionId,'b');
});
test('restoring a view never unhides or reintroduces a removed pane, including an empty layout',()=>{
 const m=new ViewMemory(storage());m.remember({teamId:'one',sessionId:'b',maximized:'b'});const t=team('one',['b']);assert.deepEqual(m.forTeam(t,'b'),{teamId:'one',sessionId:'a',maximized:''});assert.deepEqual(t.hidden,['b']);assert.equal(m.forTeam(team('one',['a','b','c'])).sessionId,'');
});
test('bad or unavailable browser storage cannot break navigation',()=>{
 assert.equal(new ViewMemory({getItem:()=>'{',setItem:()=>{}}).current,null);const m=new ViewMemory({getItem:()=>{throw Error('blocked');},setItem:()=>{throw Error('blocked');}});m.remember({teamId:'one',sessionId:'b',maximized:''});assert.equal(m.forTeam(team()).sessionId,'b');m.leave();
});
test('a saved split survives leaving and a fresh client, while explicit single view opts out',()=>{
 const s=storage(),m=new ViewMemory(s);
 assert.equal(m.hasSplit('one'),false);
 m.remember({teamId:'one',sessionId:'b',maximized:''});m.leave();
 const reopened=new ViewMemory(s);assert.equal(reopened.hasSplit('one'),true);assert.equal(reopened.current,null);
 reopened.preferSingle('one');assert.equal(new ViewMemory(s).hasSplit('one'),false);
 reopened.remember({teamId:'one',sessionId:'b',maximized:''});assert.equal(new ViewMemory(s).hasSplit('one'),true);
});
test('a reloaded team tab keeps its own view when another tab selects single conversation',()=>{
 const shared=storage(),firstTab=storage(),secondTab=storage();
 const first=new ViewMemory(shared,firstTab);
 first.remember({teamId:'one',sessionId:'b',maximized:''});
 const second=new ViewMemory(shared,secondTab);
 second.preferSingle('one');
 const reopened=new ViewMemory(shared,firstTab);
 assert.deepEqual(reopened.current,{teamId:'one',sessionId:'b',maximized:''});
 assert.equal(reopened.hasSplit('one'),true);
 assert.equal(new ViewMemory(shared,secondTab).current,null);
 assert.equal(new ViewMemory(shared,secondTab).hasSplit('one'),false);
});
test('cold start migrates the shared selection; separate tabs retain different teams without dropping shared entries',()=>{
 const shared=storage(),legacy=new ViewMemory(shared);
 legacy.remember({teamId:'one',sessionId:'a',maximized:'a'});
 const a=storage(),b=storage(),first=new ViewMemory(shared,a),second=new ViewMemory(shared,b);
 second.remember({teamId:'two',sessionId:'c',maximized:''});
 first.remember({teamId:'one',sessionId:'b',maximized:'b'});
 assert.equal(new ViewMemory(shared,b).current?.teamId,'two');
 assert.equal(new ViewMemory(shared,a).current?.maximized,'b');
 const cold=new ViewMemory(shared,storage());
 assert.equal(cold.hasSplit('two'),true);assert.equal(cold.hasSplit('one'),true);
});
