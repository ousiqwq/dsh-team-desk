import {test} from 'node:test';
import assert from 'node:assert/strict';
import {workspaceView,type TeamWorkspaceView} from '../src/client/workspace-view.ts';

test('sidebar selection distinguishes a seat from its child and releases on unmount',()=>{
  const events=new EventTarget(),storage={getItem:()=>'{"root":false}',setItem(){}};
  const view=workspaceView(events,storage);
  const read=()=>{const detail:{view?:TeamWorkspaceView}={};events.dispatchEvent(new CustomEvent('dsh:team-view-read',{detail}));return detail.view;};
  let changed=0;events.addEventListener('dsh:team-view-change',()=>changed++);
  assert.equal(read()?.expansion.root,false);
  view.focus('seat','child');const old=read();view.focus('seat','child');
  assert.equal(read(),old);assert.equal(changed,1);
  view.toggle('root');assert.equal(read()?.expansion.root,true);assert.equal(read()?.session,'child');
  view.focus();assert.equal(read()?.seat,undefined);assert.equal(read()?.session,undefined);
  view.dispose();assert.equal(read(),undefined);
});

test('a different selected seat reveals its team once while a deliberate fold stays closed on child updates',()=>{
  const view=workspaceView(new EventTarget(),{getItem:()=>null,setItem(){}});
  view.focus('a','a','root');view.toggle('root');
  view.focus('a','subagent','root');assert.equal(view.get().expansion.root,false);
  view.focus('b','b','root');assert.equal(view.get().expansion.root,true);
  view.toggle('root');view.focus('root','root');assert.equal(view.get().expansion.root,false);
  view.dispose();
});
