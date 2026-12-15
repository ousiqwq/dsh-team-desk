import {test} from 'node:test';
import assert from 'node:assert/strict';
import {accepts,overlayStyle} from '../src/host-support/attachment-drop.ts';
class NodeStub {
 nodeType=1;isConnected=true;shown=true;blocked=false;visibility='visible';parent:NodeStub|undefined;
 constructor(readonly doc:DocStub,readonly kind:string,readonly rect={left:0,top:0,width:100,height:100}){doc.nodes.push(this);}
 get ownerDocument(){return this.doc as unknown as Document;}
 closest(selector:string):NodeStub|null{for(let e:NodeStub|undefined=this;e;e=e.parent){if(selector==='[hidden], [inert]'&&e.blocked)return e;if(selector==='[data-composer-card]'&&e.kind==='card')return e;if(selector==='[data-team-session]'&&e.kind==='pane')return e;if(selector==='header[data-window-drag]'&&e.kind==='header')return e;}return null;}
 getClientRects(){return this.shown?[this.rect]:[];}
 getBoundingClientRect(){return this.rect;}
}
class DocStub {
 nodes:NodeStub[]=[];defaultView={getComputedStyle:(e:NodeStub)=>({visibility:e.visibility})};
 querySelectorAll(selector:string){return this.nodes.filter(n=>selector==='[data-composer-card]'?n.kind==='card':n.kind==='team');}
}
function fixture(){const doc=new DocStub(),team=new NodeStub(doc,'team'),panes=[0,1,2].map(n=>new NodeStub(doc,'pane',{left:n*300,top:80,width:300,height:500})),cards=panes.map(p=>{const n=new NodeStub(doc,'card');n.parent=p;p.parent=team;return n;}),owners=cards.map(p=>{const n=new NodeStub(doc,'owner');n.parent=p;return n;});return {doc,team,panes,cards,owners};}
const event=(target:NodeStub|undefined,path:NodeStub[]=target?[target]:[])=>({target,composedPath:()=>path}) as unknown as DragEvent;
const element=(n:NodeStub)=>n as unknown as HTMLElement;
test('a file dropped in one team composer is accepted exactly once even when another pane is active',()=>{
 const f=fixture();assert.deepEqual(f.owners.map(n=>accepts(event(f.cards[1]),element(n))),[false,true,false]);
});
test('the whole pane can receive a file without broadcasting to its peer composers',()=>{
 const f=fixture();assert.deepEqual(f.owners.map(n=>accepts(event(f.panes[2]),element(n))),[false,false,true]);
});
test('shared header and outside-team drops cannot leak into a retained main composer',()=>{
 const f=fixture(),card=new NodeStub(f.doc,'card'),owner=new NodeStub(f.doc,'owner');owner.parent=card;
 for(const n of [...f.owners,owner])assert.equal(accepts(event(f.team),element(n)),false);
});
test('the fixed shared header cannot receive a file through its active-pane DOM ancestor',()=>{
 const f=fixture(),header=new NodeStub(f.doc,'header');header.parent=f.panes[0];assert.deepEqual(f.owners.map(n=>accepts(event(header),element(n))),[false,false,false]);
});
test('hidden, detached and inactive composers refuse drops',()=>{
 const f=fixture(),owner=f.owners[1]!,card=f.cards[1]!;card.blocked=true;assert.equal(accepts(event(card),element(owner)),false);card.blocked=false;card.shown=false;assert.equal(accepts(event(card),element(owner)),false);card.shown=true;card.isConnected=false;assert.equal(accepts(event(card),element(owner)),false);card.isConnected=true;card.visibility='hidden';assert.equal(accepts(event(card),element(owner)),false);
});
test('a standalone composer retains page-wide file dropping and two visible composers require an exact target',()=>{
 const doc=new DocStub(),card=new NodeStub(doc,'card'),owner=new NodeStub(doc,'owner');owner.parent=card;assert.equal(accepts(event(undefined),element(owner)),true);
 const other=new NodeStub(doc,'card');assert.equal(accepts(event(undefined),element(owner)),false);assert.equal(accepts(event(card),element(owner)),true);assert.equal(accepts(event(other),element(owner)),false);
});
test('composed-path target takes priority over a retargeted event element',()=>{
 const f=fixture();assert.deepEqual(f.owners.map(n=>accepts(event(f.team,[f.cards[0]!,f.panes[0]!,f.team]),element(n))),[true,false,false]);
});
test('native overlay bounds cover just the receiving pane and follow changed geometry',()=>{
 const f=fixture(),owner=element(f.owners[1]!);assert.deepEqual(overlayStyle(owner),{left:300,top:80,width:300,height:500,right:'auto',bottom:'auto'});f.panes[1]!.rect.width=600;assert.equal(overlayStyle(owner)?.width,600);
 const doc=new DocStub(),plain=new NodeStub(doc,'owner');assert.equal(overlayStyle(element(plain)),undefined);
});
