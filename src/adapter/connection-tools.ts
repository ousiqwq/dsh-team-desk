import {AgentToolRegistry} from '@deepseek-ai/dsh-tools/pipeline';
import {mountRegistry} from './agent-registry.ts';
import {nativeDelegationTools,childDefinition,delegateChild} from './native-delegation.ts';
import type {Context} from '@deepseek-ai/cordis';
import {defineTool} from '@deepseek-ai/dsh-tools';
import type {Agent} from '@deepseek-ai/dsh-agent';
import {toolContract} from './contracts.ts';
import {resolveNativeActor} from './lineage.ts';
import type {TeamEngine} from '../domain/engine.ts';
import type {NativeConnections} from './connections.ts';
import {record,string} from '../domain/storage.ts';
import {CoordinationError} from '../domain/errors.ts';
import type {ChildDefaults} from '../domain/connections.ts';

// Any explicit route must be validated as a unit by the native tool. Mixing
// a saved provider with a partial override could silently pick another model.
export function childOptions(tool:string,properties:Record<string,unknown>,defaults:ChildDefaults,overrides:Record<string,unknown>){
  if(Object.keys(overrides).some(k=>!['provider','model','reasoning_effort','agent_preset','cwd'].includes(k)||!Object.hasOwn(properties,k)))throw Error('Unsupported native delegation option');
  const options={...overrides};
  if(tool!=='subagent')return options;
  const route=['provider','model','reasoning_effort'];
  if(!route.some(k=>options[k]!==undefined&&options[k]!=='')){
    if(properties.provider&&properties.model&&defaults.provider&&defaults.model){
      options.provider=defaults.provider;
      options.model=defaults.model;
      if(properties.reasoning_effort&&defaults.reasoningEffort)options.reasoning_effort=defaults.reasoningEffort;
    }
  }
  if(properties.agent_preset&&defaults.agentPreset&&options.agent_preset===undefined)options.agent_preset=defaults.agentPreset;
  return options;
}

/** New conveniences call the public native pipeline; no shadowing of native tools or presets. */
export function connectionTools(ctx:Context,engine:TeamEngine,bridge:NativeConnections,scopedTool=toolContract){
 if(typeof ctx.tools.include!=='function')return()=>{};
 const identity=(agent:Agent|undefined)=>{const a=resolveNativeActor(ctx,engine,agent);if(!a)throw Error('Caller outside an active Team Desk session');return a;};
 const output={schema:{type:'string' as const},render:(_args:object,value:string)=>[{type:'text' as const,text:value}]};
 const options=(value:string|undefined)=>{const v=value?JSON.parse(value):{};if(!record(v))throw Error('Options must be an object');return v;};
 const registry=new AgentToolRegistry();
 const stops=[registry.register(scopedTool(defineTool({name:'team_native',description:'Read native tasks, actual execution state and deduplicated own-session usage, or explicitly link a native task to a pinned Git proposal. action status,tasks,usage,defaults,link-task. options JSON; link-task requires key,member,taskId,taskRevision,expected and optional projectId,proposalId,evidence. Task completion never implies independent acceptance. Native team_task_* remains authoritative for internal tasks.',parameters:{action:{type:'string',required:true},options:{type:'string'}},output,async execute(args,exec){const a=identity(exec.agent);if(args.action==='save-defaults')throw Error('Child defaults are user-managed');return JSON.stringify(await bridge.action(a.memberSessionId,a.actorSessionId,args.action,options(args.options)));}}))),
 registry.register(toolContract(defineTool({name:'team_delegate',description:'Start a native child using this actual session’s optional saved child defaults. Without a saved or explicit model, DSH applies the native child default or parent model. options is a JSON object. Set provider and model together for explicit selection, with optional reasoning_effort. Explicit options take priority; native model authorization, allowed presets, limits, approval and tool restrictions remain enforced. tool is subagent (fresh) or subagent_fork (completed history); name must match ^[a-z][a-z0-9-]{0,31}$ (except lead), unique and stable to avoid duplicate retries. Read team_reference for scope. Existing native tools remain available.',parameters:{tool:{type:'string'},name:{type:'string',required:true},description:{type:'string',required:true},prompt:{type:'string',required:true},options:{type:'string'}},output,async execute(args,exec){const a=identity(exec.agent),tool=args.tool??'subagent';if(!['subagent','subagent_fork'].includes(tool))throw Error('Unsupported native delegation tool');const defaults=bridge.defaultsFor(a.actorSessionId,a.memberSessionId),overrides=options(args.options);
  const schema = exec.agent?childDefinition(ctx,exec.agent,tool,exec.toolStep)?.parameters:undefined;
  const properties = record(schema) && record(schema.properties) ? schema.properties : {};
  const nativeArgs={name:string(args.name,'name',120),description:string(args.description,'description',1000),prompt:string(args.prompt,'prompt',30000),
    ...childOptions(tool,properties,defaults,overrides)};
  const row=await delegateChild(ctx,exec,tool,nativeArgs);
  if(!row)throw Error('Native delegation result unavailable');
  if(row.isError)throw new CoordinationError(row.error?.info?.code??'NATIVE_DELEGATION_FAILED',row.content.filter(c=>c.type==='text').map(c=>c.text).join('\n'));
  return JSON.stringify({nativeTool:tool,result:row.value,memberSessionId:a.memberSessionId,actorSessionId:a.actorSessionId});
 }})))];
 stops.push(mountRegistry(ctx,engine,registry,agent=>{
   if(!resolveNativeActor(ctx,engine,agent))return [];
   return nativeDelegationTools(ctx,agent).length?['team_native','team_delegate']:['team_native'];
 }));
 return()=>{for(const stop of stops.reverse())stop();};
}
