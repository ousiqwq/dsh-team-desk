import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {SessionListState} from '@deepseek-ai/dsh-api-session-controller/client';
import type {Team} from '../src/domain/types.ts';
import type {SessionId} from '@deepseek-ai/dsh-session/types';
import {TeamSessionCatalog,reserveTeamDrafts} from '../src/client/session-catalog.ts';

const team=(ids:string[])=>({members:ids.map(sessionId=>({sessionId,label:sessionId+' role'}))}) as Team;
function source(){return {ids:['anchor','member','ordinary','history'],byId:{anchor:{id:'anchor',blank:true,cwd:'/reverse'},member:{id:'member',blank:true,cwd:'/reverse'},ordinary:{id:'ordinary',blank:true,cwd:'/reverse'},history:{id:'history',blank:false,cwd:'/reverse'}}} as unknown as SessionListState;}
const firstBlank=(catalog:SessionListState)=>catalog.ids.find(id=>catalog.byId[id]?.blank);

test('New Session skips both an empty team anchor and an empty member without changing native history',()=>{
 const original=source(),catalog=new TeamSessionCatalog();
 assert.equal(firstBlank(original),'anchor');catalog.setTeams([team(['anchor','member'])]);
 const view=catalog.snapshot(original);assert.equal(firstBlank(view),'ordinary');
 assert.equal(view.byId['member' as SessionId]!.blank,false);assert.equal(original.byId['member' as SessionId]!.blank,true);
 assert.equal(original.byId['anchor' as SessionId]!.blank,true);assert.equal(view.byId['history' as SessionId],original.byId['history' as SessionId]);
 assert.equal(view.ids,original.ids);
});
test('catalog projections remain referentially stable for unchanged team membership',()=>{
 const original=source(),catalog=new TeamSessionCatalog();catalog.setTeams([team(['anchor','member'])]);
 const view=catalog.snapshot(original);assert.equal(catalog.snapshot(original),view);
 assert.equal(catalog.setTeams([team(['member','anchor'])]),false);assert.equal(catalog.snapshot(original),view);
 const next={...original};assert.notEqual(catalog.snapshot(next),view);assert.equal(catalog.snapshot(next),catalog.snapshot(next));
});
test('releasing a member makes its genuinely empty draft reusable again',()=>{
 const original=source(),catalog=new TeamSessionCatalog();catalog.setTeams([team(['anchor','member'])]);
 assert.equal(firstBlank(catalog.snapshot(original)),'ordinary');catalog.setTeams([team(['anchor'])]);
 assert.equal(firstBlank(catalog.snapshot(original)),'member');catalog.setTeams([]);assert.equal(catalog.snapshot(original),original);
});
test('ordinary conversations keep their native catalog and getters are restored on unload',()=>{
 const original=source(),catalog=new TeamSessionCatalog();const store={getSnapshot(){return original;}};
 const getter=store.getSnapshot,events=new EventTarget(),release=reserveTeamDrafts(store,catalog,events);
 assert.equal(store.getSnapshot(),original);catalog.setTeams([team(['anchor','member'])]);assert.equal(firstBlank(store.getSnapshot()),'anchor');
 assert.equal(store.getSnapshot().byId['anchor' as SessionId]!.displayTitle,'anchor role');
 release();assert.equal(store.getSnapshot,getter);assert.equal(store.getSnapshot(),original);
});
test('unload preserves another plugin getter installed later',()=>{
 const original=source(),store={getSnapshot:()=>original},catalog=new TeamSessionCatalog();catalog.setTeams([team(['anchor','member'])]);
 const release=reserveTeamDrafts(store,catalog,new EventTarget()),reserved=store.getSnapshot;
 const next=()=>reserved();store.getSnapshot=next;assert.equal(firstBlank(store.getSnapshot()),'anchor');
 release();assert.equal(store.getSnapshot,next);assert.equal(store.getSnapshot(),original);
});
test('team blankness stays native while workspace reuse and sidebar presentation are isolated',()=>{
 const original=source(),catalog=new TeamSessionCatalog(),events=new EventTarget(),store={getSnapshot:()=>original};catalog.setTeams([team(['anchor','member'])]);
 const release=reserveTeamDrafts(store,catalog,events);
 const reuse=(id:string)=>events.dispatchEvent(new CustomEvent('dsh:session-reuse-candidate',{cancelable:true,detail:{sessionId:id}}));
 assert.equal(store.getSnapshot().byId['member' as SessionId]!.blank,true);
 assert.equal(reuse('member'),false);assert.equal(reuse('anchor'),false);assert.equal(reuse('ordinary'),true);
 const detail={list:original,result:original};events.dispatchEvent(new CustomEvent('dsh:session-catalog-project',{detail}));assert.equal(firstBlank(detail.result),'ordinary');assert.equal(firstBlank(original),'anchor');
 release();assert.equal(reuse('member'),true);
 const after={list:original,result:original};events.dispatchEvent(new CustomEvent('dsh:session-catalog-project',{detail:after}));assert.equal(after.result,original);
});
test('untitled member display follows renames without overwriting native titles or preset state',()=>{
 const original=source(),catalog=new TeamSessionCatalog();catalog.setTeams([team(['anchor'])]);
 const first=catalog.nativeSnapshot(original);assert.equal(first.byId['anchor' as SessionId]!.blank,true);assert.equal(catalog.nativeSnapshot(original),first);
 const renamed=team(['anchor']);renamed.members[0]!.label='Coordinator';catalog.setTeams([renamed]);assert.equal(catalog.nativeSnapshot(original).byId['anchor' as SessionId]!.displayTitle,'Coordinator');
 const titled={...original,byId:{...original.byId,['anchor' as SessionId]:{...original.byId['anchor' as SessionId]!,title:'Actual title',displayTitle:'Actual title',projectionValues:{agentPreset:'ptc'}}}} as SessionListState;
 const view=catalog.nativeSnapshot(titled);assert.equal(view.byId['anchor' as SessionId]!.displayTitle,'Actual title（Coordinator）');assert.equal(view.byId['anchor' as SessionId]!.title,'Actual title');assert.equal(view.byId['anchor' as SessionId]!.projectionValues,titled.byId['anchor' as SessionId]!.projectionValues);
});
test('native automatic title updates stay live in header and sidebar while raw rename values remain intact',()=>{
 const catalog=new TeamSessionCatalog(),original=source();catalog.setTeams([team(['anchor'])]);
 let current=original;const store={getSnapshot:()=>current},events=new EventTarget(),release=reserveTeamDrafts(store,catalog,events);
 const sidebar=()=>{const value=store.getSnapshot(),detail={list:value,result:value};events.dispatchEvent(new CustomEvent('dsh:session-catalog-project',{detail}));return detail.result.byId['anchor' as SessionId]! as typeof value.byId[SessionId]&{presentationTitle?:string};};
 for(const title of [undefined,'Initial generated title','Updated generated title','Manual rename','anchor role','Already decorated（anchor role）']){
  current={...original,byId:{...original.byId,['anchor' as SessionId]:{...original.byId['anchor' as SessionId]!,...(title===undefined?{}:{title}),displayTitle:title??'reverse'}}};
  const expected=title===undefined||title==='anchor role'?'anchor role':title.endsWith('（anchor role）')?title:title+'（anchor role）';
  assert.equal(store.getSnapshot().byId['anchor' as SessionId]!.displayTitle,expected);assert.equal(sidebar().presentationTitle,expected);assert.equal(sidebar().title,title);assert.equal(current.byId['anchor' as SessionId]!.blank,true);
  assert.equal(store.getSnapshot().byId['ordinary' as SessionId],original.byId['ordinary' as SessionId]);
 }
 catalog.setTeams([]);assert.equal(store.getSnapshot(),current);assert.equal(sidebar().presentationTitle,undefined);release();
});

test('sidebar decorates managed descendants while blank parent and native rename titles remain raw',async()=>{
 const {project}=await import('../src/host-support/projection.ts');const original=source(),catalog=new TeamSessionCatalog();catalog.setTeams([team(['anchor','member'])]);
 const nested=project(original,{owners:[{sessionId:'member',parent:'anchor',label:'Fallback',provider:'team',available:true}],error:''});
 const view=catalog.snapshot(nested).byId['anchor' as SessionId] as any;
 assert.equal(view.presentationTitle,'anchor role');assert.equal(view.title,undefined);assert.equal(view.managedChildren[0].presentationTitle,'member role');assert.equal(view.managedChildren[0].title,undefined);assert.equal(original.byId['member' as SessionId]!.blank,true);
});

test('expand a verified fallback on both native title surfaces and yield to the next native title',()=>{
 const catalog=new TeamSessionCatalog(),state=source(),id='member' as SessionId;
 state.byId[id]={...state.byId[id]!,title:'【第四轮 · 动态席位任务：独'};
 const raw=state.byId[id]!.title!;
 catalog.setTeams([team(['member'])],{member:{raw,heading:'独立校验和对账'}});
 assert.equal(catalog.nativeSnapshot(state).byId[id]!.displayTitle,'独立校验和对账（member role）');
 assert.equal((catalog.snapshot(state).byId[id] as {presentationTitle?:string}).presentationTitle,'独立校验和对账（member role）');
 assert.equal(state.byId[id]!.title,raw);
 const updated={...state,byId:{...state.byId,[id]:{...state.byId[id]!,title:'原生新标题'}}};
 assert.equal(catalog.nativeSnapshot(updated).byId[id]!.displayTitle,'原生新标题（member role）');
});

test('collapsing a team hides only its listed members in that workspace',()=>{
 const catalog=new TeamSessionCatalog();
 catalog.setTeams([{...team(['anchor','member']),anchor:'anchor',order:['anchor','member']}]);
 const rows=['member','ordinary','anchor'].map(id=>({id}));
 assert.deepEqual(catalog.ordered(rows).map(r=>r.id),['ordinary','anchor','member']);
 assert.deepEqual(catalog.ordered(rows,{anchor:false}).map(r=>r.id),['ordinary','anchor']);
 assert.deepEqual(catalog.ordered(rows.slice(0,2),{anchor:false}),rows.slice(0,2));
});

test('filtered workspace rows end the visible branch and never connect an orphan to an unrelated root',()=>{
 const catalog=new TeamSessionCatalog();
 catalog.setTeams([{...team(['anchor','a','b']),anchor:'anchor',order:['anchor','a','b']}]);
 const root={id:'anchor',tdBranch:'root'},a={id:'a',tdBranch:'member'};
 assert.deepEqual(catalog.ordered([a,root]),[root,{id:'a',tdBranch:'last'}]);
 assert.deepEqual(catalog.ordered([a]),[{id:'a'}]);
 assert.equal(a.tdBranch,'member');
});
test('the sidebar respects its saved order independently of the dock and has no disclosure for an only visible seat',()=>{
 const catalog=new TeamSessionCatalog(),rows=['root','a','b'].map(id=>({id}));
 catalog.setTeams([{...team(['root','a','b']),anchor:'root',order:['root','a','b'],sidebarOrder:['root','b','a']} as Team]);
 assert.deepEqual(catalog.ordered(rows).map(r=>r.id),['root','b','a']);
 assert.equal(catalog.ordered([{id:'root',tdBranch:'root'}])[0]?.tdBranch,'solo');
 assert.deepEqual(catalog.ordered(rows,{root:false}).map(r=>r.id),['root']);
});

test('an archived team keeps retained seats under its root across workspaces and releases detached seats',()=>{
  const catalog=new TeamSessionCatalog(),group={...team(['root','seat','kept']),anchor:'root'};
  group.members[2]!.active=false;
  catalog.setTeams([group]);
  const workspaces=[{sessionIds:['root','seat']},{sessionIds:['kept','ordinary']}];
  const ids=new Set(['root','seat','kept','ordinary']);
  assert.deepEqual(catalog.archivedWorkspaces(workspaces,ids),[{sessionIds:['root','seat','kept']},{sessionIds:['ordinary']}]);
  const store={getSnapshot:source},events=new EventTarget(),release=reserveTeamDrafts(store,catalog,events);
  const canArchive=(id:string)=>events.dispatchEvent(new CustomEvent('dsh:team-member-archive',{detail:id,cancelable:true}));
  assert.ok(canArchive('root'));assert.ok(!canArchive('kept'));assert.ok(!canArchive('seat'));
  catalog.setTeams([{...group,members:group.members.slice(0,2)}]);
  assert.ok(canArchive('kept'));assert.deepEqual(catalog.archivedWorkspaces(workspaces,ids),workspaces);
  release();assert.ok(canArchive('seat'));
});

test('cold start waits for membership before offering empty team sessions for reuse',async()=>{
 const events=new EventTarget(),catalog=new TeamSessionCatalog(),store={getSnapshot:()=>({} as SessionListState)};
 let resolve!:(ready:boolean)=>void;
 const loading=new Promise<boolean>(done=>{resolve=done;});
 const remove=reserveTeamDrafts(store,catalog,events,undefined,()=>loading);
 const gate=()=>{const detail:{ready?:Promise<boolean>}={};events.dispatchEvent(new CustomEvent('dsh:team-drafts-loading',{detail}));return detail.ready;};
 const reusable=(id:string)=>events.dispatchEvent(new CustomEvent('dsh:session-reuse-candidate',{detail:{sessionId:id},cancelable:true}));
 const first=gate();
 assert.equal(first,loading);
 catalog.setTeams([{anchor:'a',members:[{sessionId:'a',label:'A'},{sessionId:'b',label:'B'}]} as Team]);
 resolve(true);
 assert.ok(await first);
 assert.equal(reusable('a'),false);assert.equal(reusable('b'),false);assert.equal(reusable('other'),true);
 remove();assert.equal(gate(),undefined);assert.equal(reusable('a'),true);
});
