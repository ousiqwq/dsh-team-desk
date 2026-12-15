import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {ChatConversationViewNode} from '@deepseek-ai/dsh-client-ui-chat/client';
import type {Message} from '../src/domain/types.ts';
import {syncDeliveryHint,type SyncDeliveryHint} from '../src/domain/sync-summary.ts';
import {deliveryGroups,deliveryTotals} from '../src/client/sync-delivery-group.ts';
import {fileEntries,fileReceipt} from "../src/client/sync-record-list.ts";

function fixture(){
 const messages=new Map<string,Message>(), nodes=new Map<string,ChatConversationViewNode>();
 function add(seq:number,sender:string,options:Partial<Message>={},target='R',actor=sender){
  const id='m'+seq,source={kind:'agent-message',form:'relay',senderSessionId:sender};
  const text='[Team Desk 同步通知 '+JSON.stringify({id,sender,target,kind:'notice'})+']\nfile';
  nodes.set(id,{kind:'context',visibility:'visible',key:id,data:{seq,time:1,source,content:[{type:'text',text}]}} as ChatConversationViewNode);
  messages.set(id,{id,sender,target,kind:'notice',teamId:'T',epoch:'1',system:true,syncKey:'resource-digest:T',
   syncSummary:{authors:[{id:sender,label:sender}],recordIds:[id],preview:[{actorSessionId:actor}]},...options} as Message);
 }
 return {messages,nodes,add};
}
test('one receiving step shows one receipt and attributes interleaved changes to their sources',()=>{
 const {messages,nodes,add}=fixture();
 add(1,'A');add(2,'B');add(3,'A');add(4,'B');
 add(5,'A',{kind:'request'});add(6,'A');add(7,'A',{},'R','child');add(8,'A',{epoch:'2'});
 add(9,'A',{syncKey:'value:shared'});add(10,'A');add(12,'A');
 add(13,'A',{},'elsewhere');add(14,'A');add(15,'A',{syncKey:'resource-digest:project'});
 const groups=deliveryGroups([...nodes.keys()],k=>nodes.get(k),'R',messages);
 assert.deepEqual([...groups.keys()].sort(),['m1','m10','m12','m14','m15','m2','m3','m4','m6','m7']);
 assert.deepEqual(groups.get('m1')?.map(row=>row.message.id),['m1','m2','m3','m4']);
 assert.equal(groups.get('m1'),groups.get('m4'));
 assert.deepEqual(deliveryTotals(groups.get('m1')!),{count:4,sources:[{name:'A',count:2},{name:'B',count:2}]});
 // Child and owner can share a label while remaining distinct sources.
 assert.deepEqual(deliveryTotals(groups.get('m6')!).sources,[{name:'A',count:1},{name:'A',count:1}]);
 assert.equal(deliveryGroups(['m3'],k=>nodes.get(k),'R',messages).size,0);
});

test('a large receipt keeps exactly the same rows during incremental receipt, partial archive and history reload',()=>{
 const {messages,nodes,add}=fixture();
 const sources=['A','B','C'],read=(id:string)=>nodes.get(id);
 function verify(keys:string[],live:Map<string,Message>,archive?:Map<string,SyncDeliveryHint>){
  const rows=deliveryGroups(keys,read,'R',live,id=>archive?.get(id));
  const groups=[...new Set(rows.values())];
  assert.equal(groups.length,1);
  assert.equal(keys.filter(k=>rows.get(k)?.[0]?.key===k).length,1);
  assert.deepEqual(groups.flatMap(g=>g.map(x=>x.message.id)).sort(),[...keys].sort());
  return groups.map(g=>g.map(x=>[x.message.id,x.hint.actor,x.hint.scope,x.hint.recordIds]));
 }
 for(let seq=1;seq<=120;seq++)add(seq,sources[(seq-1)%3]!);
 const keys=[...nodes.keys()];
 const expected=verify(keys,messages);
 for(const n of [6,12,48,96])verify(keys.slice(0,n),messages);
 const live=new Map(messages),archive=new Map<string,SyncDeliveryHint>();
 for(const [i,id] of keys.entries()){
  if(i%2)continue;
  archive.set(id,syncDeliveryHint(live.get(id)!)!);live.delete(id);
 }
 assert.deepEqual(verify(keys,live,archive),expected);
 for(const [id,msg] of live)archive.set(id,syncDeliveryHint(msg)!);
 const reopened=new Map(JSON.parse(JSON.stringify([...archive])) as [string,SyncDeliveryHint][]);
 assert.deepEqual(verify(keys,new Map(),reopened),expected);
 // The store hands each native receiving step to the renderer separately, even at the same timestamp.
 const batches=[keys.slice(0,60),keys.slice(60)];
 for(const batch of batches)assert.equal(verify(batch,new Map(),reopened)[0]!.length,60);
});

test('missing, mismatched or incomplete archive evidence leaves the original notices visible',()=>{
 const {messages,nodes,add}=fixture();
 add(1,'A');add(2,'A');
 const m=messages.get('m2')!,hint=syncDeliveryHint(m)!;
 assert.equal(syncDeliveryHint({...m,syncSummary:{...m.syncSummary!,incomplete:true}}),undefined);
 const snapshot=m.syncSummary!;
 assert.equal(syncDeliveryHint({...m,syncSummary:{...snapshot,authors:[...snapshot.authors,{id:'B',label:'B'}]}}),undefined);
 assert.equal(syncDeliveryHint({...m,syncSummary:{...snapshot,preview:[...snapshot.preview,{...snapshot.preview[0]!,actorSessionId:'child'}]}}),undefined);
 messages.delete('m2');
 for(const candidate of [undefined,{...hint,sender:'C'},{...hint,target:'X'},{...hint,id:'different'}]){
  assert.equal(deliveryGroups([...nodes.keys()],k=>nodes.get(k),'R',messages,()=>candidate).size,0);
 }
});

test('unrendered events do not split neighboring receipts, visible conversation nodes do',()=>{
 const {messages,nodes,add}=fixture();
 add(1,'A');add(3,'B');add(5,'C');add(7,'A');
 const hidden={key:'meta',kind:'context',visibility:'hidden'} as ChatConversationViewNode;
 const thought={key:'thought',kind:'thought',visibility:'visible'} as ChatConversationViewNode;
 nodes.set('meta',hidden);nodes.set('thought',thought);
 const groups=deliveryGroups(['m1','meta','m3','thought','m5','m7'],key=>nodes.get(key),'R',messages);
 assert.deepEqual(groups.get('m3')!.map(r=>r.key),['m1','m3']);
 assert.deepEqual(groups.get('m7')!.map(r=>r.key),['m5','m7']);
});

test('repeated deliveries open one change with all originals and keep later versions distinct',()=>{
 const {messages,nodes,add}=fixture();
 add(1,'A');add(2,'A');add(3,'A');
 messages.get('m1')!.syncSummary!.recordIds=['rev1'];
 messages.get('m2')!.syncSummary!.recordIds=['rev1','rev2'];
 messages.get('m3')!.syncSummary!.recordIds=['rev3'];
 const group=deliveryGroups([...nodes.keys()],k=>nodes.get(k),'R',messages).get('m1')!;
 const files=fileEntries(group.map(fileReceipt));
 assert.deepEqual(files.map(f=>[f.id,f.index,f.originals.map(m=>m.id)]),[
  ['rev1',0,['m1','m2']],['rev2',1,['m2']],['rev3',0,['m3']],
 ]);
 assert.equal(fileEntries([fileReceipt(group[0]!),fileReceipt(group[0]!)]).length,1);
});
