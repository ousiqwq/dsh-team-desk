import type {SessionId} from '@deepseek-ai/dsh-session/types';
interface Store<T>{subscribe(listener:()=>void):()=>void;getSnapshot():T}
export interface SessionPanelToggleInjected{hooks:{visibility:Store<{pinned:boolean;overlay:SessionId|null}>;dockable:Store<ReadonlyMap<SessionId,boolean>>};toggle(id:SessionId):void}
