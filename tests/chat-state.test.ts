import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {applyChatDelta,chatDelta,chatState} from '../src/domain/chat-state.ts';
import type {State,Message,Team} from '../src/domain/types.ts';

test('chat refresh round-trips append, update, deletion and reorder while preserving unchanged references',()=>{
 const message=(id:string):Message=>({id,key:id,teamId:'t',sender:'a',target:'b',system:true,kind:'notice',time:0,state:'accepted',text:'private history'});
 const base:State={version:7,revision:0,teams:[],messages:[message('first'),message('second')],presets:[],events:[]};
 const first=chatState(base);assert.ok(!JSON.stringify(first).includes('private history'));
 let current=first;
 for(const ids of [['first','second','third'],['first','second','third'],['third','first'],[]]){
  const next=chatState({...base,revision:current.revision+1,messages:ids.map(id=>({...message(id),state:current.revision===1&&id==='third'?'queued':'accepted'}))});
  const delta=chatDelta(current,next,isDeepStrictEqual);
  if(current.revision===0){assert.equal(delta.messages?.rows.length,1);assert.equal(delta.messages?.order,undefined);}
  const result=applyChatDelta(current,JSON.parse(JSON.stringify(delta)));
  assert.deepEqual(result,next);if(ids.includes('first'))assert.equal(result.messages.find(m=>m.id==='first'),first.messages[0]);
  current=result;
 }
});

test('the conversation view keeps blocked orders readable and excludes archived content and ledger diffs',()=>{
 const team:Team={id:'t',title:'team',anchor:'a',cwd:'/tmp',epoch:'epoch',paused:false,layout:'columns',members:[],order:[],hidden:[],sizes:[],
  runs:{b:{epoch:'epoch',input:'turn',requests:['order'],phase:'blocked',attempts:0}},changes:[]};
 const message:Message={id:'order',key:'order',teamId:'t',sender:'a',target:'b',time:0,state:'accepted',text:'blocked order details'};
 const state:State={version:7,revision:1,presets:[],events:[],teams:[team],messages:[message,{...message,id:'unrelated',text:'other task history'}]};
 const chat=chatState(state);assert.equal(chat.messages.length,1);assert.equal(chat.messages[0]?.text,message.text);
 assert.equal(chat.teams[0]?.changes,undefined);assert.deepEqual(state.teams[0]?.changes,[]);
});
