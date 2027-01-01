import type {Context} from '@deepseek-ai/cordis';
import type {Agent} from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-subagent';
import {AgentToolRegistry} from '@deepseek-ai/dsh-tools/pipeline';
import type {TeamEngine} from '../domain/engine.ts';

// Registrations are inherited, selections are per Agent, including children.
export function mountRegistry(ctx:Context,engine:TeamEngine,registry:AgentToolRegistry,select:(agent:Agent)=>string[]){
  const sync=()=>{for(const agent of ctx.agents.list())registry.set(agent,select(agent));};
  const stop=ctx.tools.include(registry);
  try{sync();}catch(error){stop();throw error;}
  const remove=engine.subscribe(sync);
  const created=ctx.on('agent/created',({agent})=>{registry.set(agent,select(agent));});
  // agent/created precedes native ownership, while agent/pre-step follows
  // ToolStep.capture. At subagent/start the real root is already resolvable.
  const started=ctx.on('subagent/start',({id,local})=>{
    const agent=local&&ctx.agents.get(id);
    if(agent)registry.set(agent,select(agent));
  });
  const tools=ctx.on('tools/change',sync);
  return ()=>{tools();started();created();remove();stop();};
}
