import {test} from 'node:test';import assert from 'node:assert/strict';
import {displayLayout,activeMember,moveMember,paneTitle} from '../src/client/presentation.ts';
import type {Team} from '../src/domain/types.ts';
test('pane titles keep role labels after native naming without duplicating identical names',()=>{
 assert.equal(paneTitle(undefined,'动态分析'),'动态分析');
 assert.equal(paneTitle('分析结果','动态分析'),'分析结果（动态分析）');
 assert.equal(paneTitle('动态分析','动态分析'),'动态分析');
 assert.equal(paneTitle('分析结果（动态分析）','动态分析'),'分析结果（动态分析）');
 assert.equal(paneTitle('分析结果',undefined),'分析结果');
 assert.equal(paneTitle(undefined,undefined),'新会话');
});
test('four panes adapt to their container, not the whole browser viewport',()=>{
 assert.deepEqual(displayLayout('four-columns',4,1800,900),{columns:4,rows:1,single:false});
 assert.deepEqual(displayLayout('four-columns',4,1100,900),{columns:2,rows:2,single:false});
 assert.deepEqual(displayLayout('grid',4,1100,900),{columns:2,rows:2,single:false});
 assert.equal(displayLayout('grid',4,600,900).single,true);assert.equal(displayLayout('grid',4,1100,450).single,true);
});
test('two panes and vertical arrangement remain native sized',()=>{
 assert.deepEqual(displayLayout('columns',2,1100,700),{columns:2,rows:1,single:false});assert.deepEqual(displayLayout('rows',2,1100,700),{columns:1,rows:2,single:false});
});
test('reordering does not lose or duplicate session identities',()=>{
 const order=['a','b','c','d'];assert.deepEqual(moveMember(order,'a','c'),['b','c','a','d']);assert.deepEqual(moveMember(order,'d','b'),['a','d','b','c']);assert.deepEqual(order,['a','b','c','d']);assert.equal(moveMember(order,'outsider','b'),order);
});
test('hidden or removed focus falls back to a visible member; all hidden is explicit',()=>{
 const team={order:['a','b'],hidden:['a'],members:[{sessionId:'a'},{sessionId:'b'}]} as Team;
 assert.equal(activeMember(team,'a'),'b');assert.equal(activeMember(team,'b'),'b');assert.equal(activeMember({...team,hidden:['a','b']},'b'),'');
});
