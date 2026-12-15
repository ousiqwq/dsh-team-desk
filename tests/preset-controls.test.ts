import {test} from 'node:test';
import assert from 'node:assert/strict';
import {controls,stage} from '../src/host-support/preset-controls.ts';
test('native mode controls admit ordinary team views while keeping native children read-only',()=>{
 assert.equal(controls({}, {retainedBy:{teamDesk:1}}),true);
 assert.equal(controls({}, {retainedBy:{mainView:1}}),true);
 assert.equal(controls({}, {retainedBy:{sidebar:1}}),false);
 assert.equal(controls({origin:'subagent'}, {retainedBy:{teamDesk:1,mainView:1}}),false);
 assert.equal(controls(undefined, {retainedBy:{teamDesk:1}}),false);
});
test('each docked mode stage is independent and the ordinary main-view stage stays native',()=>{
 const shared={id:'ptc',introduce:true},a=stage({retainedBy:{teamDesk:1}},shared),b=stage({retainedBy:{teamDesk:1}},shared);
 a.id='minimal';assert.equal(b.id,undefined);assert.equal(shared.id,'ptc');assert.notEqual(a,b);
 assert.equal(stage({retainedBy:{mainView:1}},shared),shared);
});
