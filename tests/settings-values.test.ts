import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conditionValue,conditionValues} from '../src/client/settings-values.ts';
import {routeAllowed} from '../src/domain/coordination.ts';

test('UI permission choices round-trip every subset without widening routes',()=>{
 for(const key of ['kinds','priorities'] as const){
  const all=key==='kinds'?['notice','request','reply','event']:['normal','high','critical'];
  const values:(string[]|undefined)[]=[undefined,...Array.from({length:1<<all.length},(_,mask)=>all.filter((_,i)=>mask&(1<<i)))];
  for(const subset of values){
   const restored=conditionValues(conditionValue(subset));assert.deepEqual(restored,subset);
   for(const v of all){const base={members:[{sessionId:'a',operations:['send'],targets:['b']},{sessionId:'b',operations:['send'],targets:[]}]};const before={...base,coordination:{routes:[{from:'a',to:'b',[key]:subset}]}},after={...base,coordination:{routes:[{from:'a',to:'b',[key]:restored}]}};
    assert.equal(routeAllowed(after as never,'a','b',{[key==='kinds'?'kind':'priority']:v} as never),routeAllowed(before as never,'a','b',{[key==='kinds'?'kind':'priority']:v} as never));}
  }
 }
});
