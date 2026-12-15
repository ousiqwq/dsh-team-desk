import test from 'node:test';
import assert from 'node:assert/strict';
import {teamExport,managementState,recordsPage} from '../src/domain/management-state.ts';
import type {State} from '../src/domain/types.ts';

function fixture(){
 const teams=['A','B'].map(id=>({id,epoch:'e',members:[{sessionId:id}],tasks:[{id:'task'}],changes:[{id:'change'}]}));
 const authors=['A','B'].map(author=>({author,time:5}));
 const memberships=teams.map(t=>({teamId:t.id,sessionId:t.id,start:1}));
 const projects=[{id:'shared',teamIds:['A','B'],history:authors,shared:authors,resourceIndex:[{}],changes:[{author:'B',provenance:{teamId:'A'}},{author:'B'}]}];
 const messages=Array.from({length:125},(_,i)=>({teamId:i%2?'A':'B',id:String(i),time:i,state:'delivered'}));
 return {version:1,revision:1,teams,memberships,projects,messages,events:[],hostOperations:[{teamId:'A'},{teamId:'B'},{}],archives:[{teamIds:['A','B']},{teamIds:['B']},{teamIds:['A']}],resources:[{id:"debugger",leases:[{owner:"A"}],history:[{}],operations:[{}]}],presets:[]} as unknown as State;
}
test('single-team export scopes operations, shared project history, changes and archives without mutating the complete snapshot',()=>{
 const state=fixture(),original=structuredClone(state),out=teamExport(state,'A');
 assert.deepEqual(out.hostOperations,[{teamId:'A'}]);assert.deepEqual(out.archives,[{teamIds:['A']}]);assert.deepEqual(out.resources,[]);
 const project=out.projects![0]!;assert.deepEqual(project.teamIds,['A']);assert.deepEqual(project.shared,[{author:'A',time:5}]);
 assert.deepEqual(project.history,[{author:'A',time:5}]);assert.equal(project.changes.length,1);assert.deepEqual(project.resourceIndex,[]);
 assert.ok(out.messages.every(m=>m.teamId==='A'));assert.deepEqual(state,original);
});
test('management pages omit historical messages and records use an insertion-stable exclusive cursor',()=>{
 const state=fixture(),graph=managementState(state,'A','graph'),native=managementState(state,'A','native');
 assert.deepEqual(graph.resources,[]);assert.deepEqual(native.resources,[{id:'debugger',leases:[{owner:'A'}],history:[],operations:[]}]);
 assert.deepEqual(graph.messages,[]);assert.equal(graph.teams[0]!.changes,undefined);assert.equal(native.teams[0]!.tasks?.length,1);assert.equal(native.teams[1]!.tasks,undefined);
 const first=recordsPage(state,'A','');assert.equal(first.messages.length,50);
 state.messages.push({...first.messages.at(-1)!,id:'newer'});const second=recordsPage(state,'A',first.next!);
 assert.equal(second.messages.length,12);assert.equal(second.next,null);assert.ok(second.messages.every(m=>m.teamId==='A'&&!first.messages.some(n=>n.id===m.id)));
});

test('export follows the writing team through transfers, identifies ambiguous legacy rows and scopes mixed cold projects',async()=>{
 const s=fixture(),p=s.projects![0]!;
 const values=['A','B',undefined].map((teamId,i)=>({key:'k',author:'moved',time:9+i,...(teamId&&{teamId})}));
 Object.assign(p,{shared:[values[1]],history:values,changes:[]});
 const a=teamExport(s,'A'),b=teamExport(s,'B');
 assert.deepEqual(a.projects![0]!.shared,[]);assert.deepEqual(a.projects![0]!.history,[values[0]]);
 assert.deepEqual(b.projects![0]!.shared,[values[1]]);assert.equal(a.unattributed,1);
 s.archives=[{id:'cold',teamIds:[],projectIds:[p.id]} as any];
 const {archivedProjectRows}=await import('../src/domain/management-state.ts');
 const load=async()=>({history:[{owner:p.id,entries:values}],changes:[]} as any);
 const cold=await archivedProjectRows(s,'A',load);
 assert.deepEqual(cold,[{projectId:p.id,history:[values[0]],changes:[],unattributed:1}]);
});
