import test from 'node:test';import assert from 'node:assert/strict';
import {DisplayPreferences} from '../src/client/display-preferences.ts';
test('focus indicator defaults off and persists both explicit choices across client restarts',()=>{
 let value:string|null=null;const storage={getItem:()=>value,setItem:(_key:string,v:string)=>{value=v;}};
 const p=new DisplayPreferences(storage);assert.equal(p.showFocusIndicator,false);
 p.setFocusIndicator(true);assert.equal(new DisplayPreferences(storage).showFocusIndicator,true);
 p.setFocusIndicator(false);assert.equal(new DisplayPreferences(storage).showFocusIndicator,false);
 for(const bad of ['{','null','{}','{"showFocusIndicator":"true"}']){value=bad;assert.equal(new DisplayPreferences(storage).showFocusIndicator,false);}
 const unavailable=new DisplayPreferences({getItem(){throw Error('denied');},setItem(){throw Error('denied');}});
 unavailable.setFocusIndicator(true);assert.equal(unavailable.showFocusIndicator,true);
});
