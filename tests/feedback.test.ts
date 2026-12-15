import test from 'node:test';
import assert from 'node:assert/strict';
import {TeamFeedback} from '../src/client/feedback.ts';

test('a repeated notification shares one toast and a late dismissal cannot remove the next one',()=>{
  const feedback=new TeamFeedback();
  feedback.notify('one');
  feedback.notify('two');
  feedback.notify('one');
  const first=feedback.currentNotice()!;
  feedback.finish(first.id);
  const second=feedback.currentNotice()!;
  assert.equal(second.text,'two');
  feedback.finish(first.id);
  assert.equal(feedback.currentNotice(),second);
  feedback.finish(second.id);
  assert.equal(feedback.currentNotice(),undefined);
});

test('replacing a pane recovery action keeps team ownership and survives stale cleanup',()=>{
  const feedback=new TeamFeedback();
  const retry={teamId:'A',key:'retry/1',text:'failed',label:'retry',apply(){}};
  const old=feedback.register(retry);
  const other=feedback.register({...retry,teamId:'B'});
  const updated=feedback.register({...retry,text:'updated'});
  old();
  assert.deepEqual(feedback.editorActions().map(a=>[a.teamId,a.text]),[['B','failed'],['A','updated']]);
  other();updated();
  assert.equal(feedback.editorActions().length,0);
  assert.equal(feedback.currentNotice(),undefined);
});

test('pending member notices leave with their conversation while general feedback stays queued',()=>{
  const feedback=new TeamFeedback();
  feedback.notify('blocked','work');
  const first=feedback.currentNotice()!;
  feedback.notify('saved');
  feedback.notify('other block','work');
  feedback.focusMember('work');
  assert.equal(feedback.currentNotice(),first);
  feedback.focusMember('supervisor');
  assert.equal(feedback.currentNotice()?.text,'saved');
  feedback.finish(first.id);
  feedback.finish(feedback.currentNotice()!.id);
  assert.equal(feedback.currentNotice(),undefined);
});
