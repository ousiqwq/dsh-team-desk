import {symbols,type Context} from '@deepseek-ai/cordis';
import type {Agent} from '@deepseek-ai/dsh-agent';
import type {ToolDefinition,ToolRunContext} from '@deepseek-ai/dsh-tools';
import {ToolRegistryUnavailableError} from '@deepseek-ai/dsh-tools';
import {ToolExecutionPipeline} from '@deepseek-ai/dsh-tools/pipeline';
import {ToolCallId} from '@deepseek-ai/dsh-llm';

// The selected PTC root exposes bindings(), but rc.2 does not publish its
// instance as a Cordis service. Keep that one host dependency local.
interface ProgramRoot {
  bindings(agent:Agent, step?:ToolRunContext['toolStep']):readonly ToolDefinition[];
  get(name:string):ToolDefinition|undefined;
  declaredBy(step:ToolRunContext['toolStep']):boolean;
}
type Tools=Pick<Context,'tools'>;
function program(ctx:Tools,agent:Agent,step?:ToolRunContext['toolStep']) {
  let entry=ctx.tools.get('run_code',agent);
  if(!entry)return;
  const service=Reflect.get(ctx.tools,symbols.original) as {selectBaseRoot?(agent:Agent):Partial<ProgramRoot>};
  const root=service?.selectBaseRoot?.(agent);
  if(!root?.bindings||!root.get||!root.declaredBy)return;
  while(entry.origin)entry=entry.origin;
  if(entry!==root.get('run_code')||(step&&!root.declaredBy(step)))return;
  return root as ProgramRoot;
}
export function childDefinition(ctx:Tools,agent:Agent,name:string,step?:ToolRunContext['toolStep']){
  if(!['subagent','subagent_fork'].includes(name)||typeof ctx.tools.execute!=='function')return;
  const direct=ctx.tools.get(name,agent);
  if(direct)return !step||step.declares(direct)?direct:undefined;
  const root=program(ctx,agent,step);
  if(!root)return;
  const entry=root.bindings(agent).find(tool=>tool.name===name);
  return entry&&(!step||root.bindings(agent,step).includes(entry))?entry:undefined;
}
export function nativeDelegationTools(ctx:Tools,agent:Agent|undefined):string[]{
  if(!agent)return [];
  try{
    return ['subagent','subagent_fork'].filter(name=>!!childDefinition(ctx,agent,name));
  }catch(error){
    // tools/change fires during a preset switch, before the next registry is ready.
    if(error instanceof ToolRegistryUnavailableError)return [];
    throw error;
  }
}
export async function delegateChild(ctx:Context,exec:ToolRunContext,name:string,args:Record<string,unknown>){
  const {agent,toolStep,signal}=exec;
  if(!agent)throw Error('Missing delegation owner');
  const expected=childDefinition(ctx,agent,name,toolStep);
  if(!expected)throw Error('Native delegation unavailable for this step');
  const callId=ToolCallId('team-delegate-'+crypto.randomUUID());
  if(!exec.parent){
    const result=await ctx.tools.execute({calls:[{type:'tool-call',name,id:callId,arguments:JSON.stringify(args)}],
      agent,signal,maxParallelToolCalls:1,...(toolStep?{toolStep}:{})});
    for(const context of result.additionalContexts)exec.deferContext(context);
    if(result.concluded)exec.concludeTurn();
    return result.results[0]?.result;
  }
  // A PTC binding is a nested invocation. Keep the parent host, step and
  // cancellation. Use the native prepare/dispatch/complete policy pipeline.
  const pipeline=new ToolExecutionPipeline(ctx,{get:(key,owner,step)=>
    owner===agent&&key===name&&step===toolStep&&childDefinition(ctx,agent,key,step)===expected?expected:undefined});
  const ready=await pipeline.prepare({callId,rootCallId:exec.rootCallId,agent,name,arguments:args,signal,
    parent:{token:exec.token,host:exec.host},...(toolStep?{toolStep}:{})});
  const row=await pipeline.complete(ready.exec,ready.kind==='dispatch'?await pipeline.dispatch(ready.exec):ready);
  for(const context of row.additionalContexts??[])exec.deferContext(context);
  if(row.concludesTurn)exec.concludeTurn();
  return row;
}
