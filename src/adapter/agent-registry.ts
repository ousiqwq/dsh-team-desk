import type {Context} from '@deepseek-ai/cordis';
import type {Agent} from '@deepseek-ai/dsh-agent';
import {AgentToolRegistry} from '@deepseek-ai/dsh-tools/pipeline';
import type {TeamEngine} from '../domain/engine.ts';

// Registrations are inherited, selections are per Agent, including children.
export function mountRegistry(ctx:Context,engine:TeamEngine,registry:AgentToolRegistry,select:(agent:Agent)=>string[]){
  const sync=()=>{for(const agent of ctx.agents.list())registry.set(agent,select(agent));};
  const stop=ctx.tools.include(registry);
  try{sync();}catch(error){stop();throw error;}
  const remove=engine.subscribe(sync);
  const created=ctx.on('agent/created',({agent})=>{registry.set(agent,select(agent));});
  const step=ctx.on('agent/pre-step',({agent},next)=>{registry.set(agent,select(agent));return next();});
  const tools=ctx.on('tools/change',sync);
  return ()=>{tools();step();created();remove();stop();};
}
