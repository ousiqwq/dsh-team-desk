import {test} from 'node:test';import assert from 'node:assert/strict';
import {dockIds,tileDock,pruneDock,insertDock,dockRects,resizeDock,validDock,previewDock,fitDock,resizeIntent,mirrorDock} from '../src/domain/docking.ts';
test('closing any split leaf fills the vacated area and preserves all other identities',()=>{const tree=tileDock(['a','b','c','d']);for(const id of dockIds(tree)){const next=pruneDock(tree,new Set(['a','b','c','d'].filter(x=>x!==id)));assert.equal(dockIds(next).length,3);const r=Object.values(dockRects(next).panes);assert.ok(Math.abs(r.reduce((a,x)=>a+x.width*x.height,0)-10000)<.001);}});
test('moving existing windows swaps center or splits an edge without duplicate sessions',()=>{let t=tileDock(['a','b','c','d']);t=insertDock(t,'b','d','center');assert.deepEqual(dockIds(t),['a','d','c','b']);t=insertDock(t,'a','c','bottom');assert.deepEqual(new Set(dockIds(t)),new Set(['a','b','c','d']));assert.equal(dockIds(t).length,4);assert.equal(validDock(t,new Set(dockIds(t))),true);});
test('reopening a hidden window restores only that window; closing the final pane is an empty layout',()=>{let t=tileDock(['a','b']);t=pruneDock(t,new Set(['a']));assert.deepEqual(t,{id:'a'});t=insertDock(t,'b','a','left');assert.deepEqual(dockIds(t),['b','a']);assert.equal(pruneDock(t,new Set()),null);assert.deepEqual(insertDock(null,'b',undefined,'right'),{id:'b'});});
test('nested divider edits retain every other split and bound extreme ratios',()=>{const t=tileDock(['a','b','c','d'])!;const next=resizeDock(t,'0',99);assert.equal('first'in next&&'ratio'in next.first?next.first.ratio:0,85);assert.deepEqual('second'in next?next.second:null,'second'in t?t.second:null);assert.deepEqual(dockIds(next),dockIds(t));});
test('untrusted split trees reject duplicate sessions, unknown ids, bad ratios and null children',()=>{const ids=new Set(['a']);assert.equal(validDock({axis:'x',ratio:50,first:{id:'a'},second:{id:'a'}},ids),false);assert.equal(validDock({id:'outside'},ids),false);assert.equal(validDock({axis:'y',ratio:NaN,first:{id:'a'},second:null},ids),false);});

test('moving either of two panes previews two full halves and can change orientation',()=>{
 const tree=tileDock(['a','b'],'columns');for(const id of ['a','b'])for(const [x,y,axis]of [[2,50,'x'],[98,50,'x'],[50,2,'y'],[50,98,'y']]as const){const preview=previewDock(tree,id,x,y);assert.equal(Object.keys(preview.panes).length,2);for(const r of Object.values(preview.panes)){assert.equal(r.width,axis==='x'?50:100);assert.equal(r.height,axis==='x'?100:50);}assert.deepEqual(preview.panes,dockRects(insertDock(tree,id,preview.target,preview.zone)).panes);}
});
test('adding a third pane or hovering an existing pane previews exactly the committed geometry',()=>{const tree=tileDock(['a','b']);for(const id of ['a','c']){const preview=previewDock(tree,id,45,40);assert.deepEqual(preview.panes,dockRects(insertDock(tree,id,preview.target,preview.zone)).panes);assert.equal(Object.keys(preview.panes).length,id==='c'?3:2);}});


test('the second pane can be added above, below, left or right with matching preview and final placement',()=>{
 for(const [x,y,zone,expected] of [[50,5,'top',{x:0,y:0,width:100,height:50}],[50,95,'bottom',{x:0,y:50,width:100,height:50}],[5,50,'left',{x:0,y:0,width:50,height:100}],[95,50,'right',{x:50,y:0,width:50,height:100}]] as const){
  const p=previewDock({id:'a'},'b',x,y);assert.equal(p.zone,zone);assert.deepEqual(p.panes.b,expected);assert.deepEqual(p.panes,dockRects(insertDock({id:'a'},'b',p.target,p.zone)).panes);
 }
});
test('empty layouts and self drops never create a duplicate window',()=>{
 assert.deepEqual(previewDock(null,'a',50,5).panes,{a:{x:0,y:0,width:100,height:100}});
 assert.deepEqual(previewDock({id:'a'},'a',50,95).panes,{a:{x:0,y:0,width:100,height:100}});
});

test('three or more moving panes exchange the interior of each saved slot',()=>{
 for(const count of [3,4,6]){
  const tree=resizeDock(tileDock(Array.from({length:count},(_,i)=>String(i)))!,'',37),before=dockRects(tree).panes;
  const shapes=Object.values(before).map(r=>JSON.stringify(r)).sort();
  for(const [target,r] of Object.entries(before))for(const [rx,ry] of [[.25,.25],[.75,.75],[.5,.5]]){
   const p=previewDock(tree,'0',r.x+r.width*rx!,r.y+r.height*ry!);
   assert.equal(p.target,target);assert.equal(p.zone,'center');assert.equal(p.kind,target==='0'?'keep':'swap');
   assert.deepEqual(p.panes['0'],r);assert.deepEqual(Object.values(p.panes).map(x=>JSON.stringify(x)).sort(),shapes);
   if(target==='0')assert.deepEqual(insertDock(tree,'0',p.target,p.zone),tree);
  }
 }
});
test('adding a pane only splits the pointed slot into two along its physical long side',()=>{
 const tree=tileDock(['a','b']);const original=dockRects(tree).panes;
 for(const [width,height,coordinates,zones] of [[1800,1200,[[25,20],[25,80]],['top','bottom']],[2400,600,[[10,50],[40,50]],['left','right']]] as const){
  for(let i=0;i<coordinates.length;i++){
   const [x,y]=coordinates[i]!,p=previewDock(tree,'c',x,y,{width,height});assert.equal(p.target,'a');assert.equal(p.zone,zones[i]);assert.equal(p.kind,'split');
   assert.equal(Object.keys(p.panes).length,3);assert.deepEqual(p.panes.b,original.b);assert.deepEqual(p.panes,dockRects(insertDock(tree,'c',p.target,p.zone)).panes);
  }
 }
});
test('pair diagonal and center boundaries resist eight-pixel jitter but follow deliberate motion',()=>{
 const tree=tileDock(['a','b']),first=previewDock(tree,'a',19,20,{width:1000,height:1000});assert.equal(first.zone,'left');
 const jitter=previewDock(tree,'a',20.3,20,{width:1000,height:1000,previous:first});assert.equal(jitter.zone,'left');
 const deliberate=previewDock(tree,'a',25,20,{width:1000,height:1000,previous:jitter});assert.equal(deliberate.zone,'top');
});
test('pane and insertion boundaries have bounded hysteresis without changing the committed tree',()=>{
 const tree=tileDock(['a','b','c','d']),first=previewDock(tree,'a',49,20,{width:1000,height:1000});
 assert.equal(first.target,'a');const jitter=previewDock(tree,'a',50.3,20,{width:1000,height:1000,previous:first});assert.equal(jitter.target,'a');
 const moved=previewDock(tree,'a',52,20,{width:1000,height:1000,previous:jitter});assert.equal(moved.target,'c');assert.deepEqual(moved.panes,dockRects(insertDock(tree,'a',moved.target,moved.zone)).panes);
 const addTree=tileDock(['a','b','c']),add=previewDock(addTree,'e',24,10,{width:1000,height:600});assert.equal(add.zone,'left');
 const middle=previewDock(addTree,'e',25.3,10,{width:1000,height:600,previous:add});assert.equal(middle.zone,'left');
 assert.equal(previewDock(addTree,'e',27,10,{width:1000,height:600,previous:middle}).zone,'right');
});
test('a two-pane exchange preserves divider proportions and same-position drop is a no-op',()=>{
 const tree=resizeDock(tileDock(['a','b'])!,'',37),unchanged=previewDock(tree,'a',5,50),swap=previewDock(tree,'a',95,50);
 assert.deepEqual(unchanged.panes,dockRects(tree).panes);assert.deepEqual(swap.panes.a,dockRects(tree).panes.b);
 const vertical=previewDock(tree,'a',50,5);assert.deepEqual(vertical.panes.a,{x:0,y:0,width:100,height:50});
});
test('drag sweeps never invent panes and preview always matches committed geometry',()=>{
 for(const count of [0,1,2,3,4,8])for(const id of ['0','new']){
  const tree=tileDock(Array.from({length:count},(_,i)=>String(i)));let previous;
  for(let x=0;x<=100;x+=10)for(let y=0;y<=100;y+=10){
   const p=previewDock(tree,id,x,y,{width:1900,height:1100,...(previous?{previous}:{})});
   const committed=insertDock(tree,id,p.target,p.zone);assert.equal(validDock(committed),true);
   assert.deepEqual(new Set(Object.keys(p.panes)),new Set([...dockIds(tree).filter(existing=>p.zone!=='replace'||existing!==p.target),id]));assert.deepEqual(p.panes,dockRects(committed).panes);previous=p;
  }
 }
});

test('three panes mirror via the whole surface edge without an extra split',()=>{
 const tree={axis:'x' as const,ratio:50,first:{id:'a'},second:tileDock(['b','c'],'rows')!};
 const p=previewDock(tree,'a',99,50,{width:1800,height:1000});assert.equal(p.kind,'edge');assert.equal(p.target,undefined);assert.deepEqual(p.panes.a,{x:50,y:0,width:50,height:100});assert.equal(p.panes.b!.x,0);assert.equal(p.panes.c!.x,0);
 assert.deepEqual(mirrorDock(mirrorDock(tree,'x'),'x'),tree);
});
test('edge preview exits after bounded hysteresis and a center swap is still precise',()=>{const tree=tileDock(['a','b','c']);const edge=previewDock(tree,'a',1,50,{width:1000,height:900});const held=previewDock(tree,'a',4,50,{width:1000,height:900,previous:edge});assert.equal(held.kind,'edge');assert.notEqual(previewDock(tree,'a',6,50,{width:1000,height:900,previous:held}).kind,'edge');});
test('extreme divider release closes one leaf; moving back cancels collapse and keeps handles',()=>{const tree=tileDock(['a','b','c','d'])!;const collapsed=resizeIntent(tree,'',0,1500,900);assert.ok(collapsed.collapse);assert.equal(dockIds(collapsed.tree).length,4);assert.equal(dockRects(collapsed.tree).dividers.length,3);assert.equal(resizeIntent(tree,'',50,1500,900).collapse,undefined);assert.equal(resizeIntent(tree,'0',99,1500,900).collapse,'b');});
test('viewport shrink and old tiny ratios fit visibly without changing stored identities',()=>{const tree=resizeDock(tileDock(['a','b'])!,'',15),before=structuredClone(tree);const fitted=fitDock(tree,1000,600)!;assert.ok(dockRects(fitted).panes.a!.width>=28);assert.deepEqual(tree,before);for(const size of [250,500,1000])assert.deepEqual(dockIds(fitDock(tileDock(['a','b','c','d']),size,size)),['a','b','c','d']);});
test('fitted preview matches the real rendered drop even for old narrow saved splits',()=>{for(const width of [450,800,1500]){const tree=resizeDock(tileDock(['a','b','c','d'])!,'',15);for(const id of ['a','new'])for(const [x,y]of [[1,50],[99,50],[50,1],[50,99],[50,50],[20,70]]){const p=previewDock(tree,id,x!,y!,{width,height:700,fitLayout:true});assert.deepEqual(p.panes,dockRects(fitDock(insertDock(tree,id,p.target,p.zone),width,700)).panes);}}});

import {dockHandles,transposeCross} from '../src/domain/dividers.ts';
test('cross divider local and linked hit regions cover both axes in either orientation',()=>{
 const original=resizeDock(tileDock(['a','b','c','d'])!,'',46);
 for(const base of [original,transposeCross(original,'')]){
  assert.deepEqual(dockRects(base).panes,dockRects(original).panes);
  const handles=dockHandles(base);
  for(const axis of ['x','y'] as const){
   const choices=handles.filter(h=>h.axis===axis);assert.equal(choices.length,4);
   const length=axis==='x'?'height':'width';
   assert.equal(choices.reduce((total,h)=>total+h.hit[length],0),100);
   for(const h of choices){
    const prepared=h.rotateAt===undefined?base:transposeCross(base,h.rotateAt);
    const edited=resizeDock(prepared,h.path,58),old=dockRects(base).panes;
    const changed=Object.entries(dockRects(edited).panes).filter(([id,r])=>JSON.stringify(r)!==JSON.stringify(old[id]));
    assert.equal(changed.length,h.scope==='local'?2:4);
   }
  }
 }
});
test('one-pane, two-pane, T, staggered and linear layouts expose their actual dividers',()=>{
 for(const base of [tileDock(['a']),tileDock(['a','b']),tileDock(['a','b','c']),tileDock(['a','b','c','d'],'rows'),resizeDock(tileDock(['a','b','c','d'])!,'0',38)]){
  assert.equal(dockHandles(base).length,dockRects(base).dividers.length);
  assert.ok(dockHandles(base).every(h=>h.scope==='whole'));
 }
});
test('four and six visible windows replace the pointed slot even at the perimeter or in a maximized pane',()=>{
 for(const ids of [['a','b','c','d'],['a','b','c','d','e','f']]){
  const tree=tileDock(ids)!,before=dockRects(tree).panes;
  for(const [id,r] of Object.entries(before)){
   const p=previewDock(tree,'new',r.x+.01,r.y+.01);assert.equal(p.zone,'replace');assert.equal(p.target,id);
   assert.deepEqual(p.panes.new,r);assert.equal(Object.keys(p.panes).length,ids.length);
  }
  const p=previewDock(tree,'new',99,99,{displayedPane:'a'});assert.equal(p.target,'a');assert.deepEqual(p.panes,{new:{x:0,y:0,width:100,height:100}});
 }
});
