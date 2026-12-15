import {test} from 'node:test';import assert from 'node:assert/strict';
import type {Context} from '@deepseek-ai/cordis';import type {Message} from '../src/domain/types.ts';
import {nativeDelivery} from '../src/adapter/delivery.ts';
test('relayed requests expose authoritative sender and request id for replies without widening permission or waking twice',async()=>{
 const inbox:{id:string;content:{type:string;text:string}[];source:{senderSessionId:string}}[]=[];const routes:unknown[]=[];
 const agent={id:'recipient',session:{},status:'idle',inbox:{nextStep:[],nextTurn:inbox},send:(message:typeof inbox[number],delivery:string,wakeup:boolean)=>{inbox.push(message);routes.push({delivery,wakeup});}};
 const ctx={on:()=>()=>{},agents:{get:()=>agent},sessionController:{resolveAgent:async()=>({agent})},sessionPersistence:{flush:async()=>{},open:async()=>({read:async()=>({events:[]}),[Symbol.asyncDispose]:async()=>{}})}} as unknown as Context;
 const delivery=nativeDelivery(ctx),message={id:'request-1',sender:'coordinator',target:'recipient',epoch:'epoch',kind:'request',text:'Test material with a different sender in the body',delivery:'next-turn',wakeup:true,allowReply:false} as Message;
 assert.equal(await delivery.deliver(message),'queued');const native=inbox[0]!,text=native.content[0]!.text,metadata=JSON.parse(text.slice(text.indexOf('{'),text.indexOf(']\n')));
 assert.equal(metadata.sender,'coordinator');assert.equal(metadata.target,'recipient');assert.equal(metadata.id,'request-1');assert.equal(metadata.allowReply,false);assert.equal(native.source.senderSessionId,'coordinator');assert.ok(text.endsWith(message.text));
 assert.equal(await delivery.deliver(message),'queued');assert.equal(inbox.length,1);assert.deepEqual(routes,[{delivery:'next-turn',wakeup:true}]);
});
