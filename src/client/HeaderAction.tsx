import {useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {tr} from './locale.ts';
import {Button,Tooltip,IconUsersOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives';
import type {PropsRuntime,InjectFace} from '@deepseek-ai/dsh-client-ui-slots';
import type {Injected} from './contracts.ts';

/** The native utilities slot is session-scoped, including the active shared header. */
export function HeaderAction(props:PropsRuntime<'conversation.session.header.utilities'> & InjectFace<Injected>){
 const team=props.useTeamDesk(data=>data.state.teams.find(t=>t.members.some(m=>m.sessionId===props.memberOwner(props.sessionId))));
 const label=team?tr("编辑团队"):tr("创建团队");
 return <Tooltip label={label} side="bottom" delayMs={500} portal>
  <Button size="sm" className="td-header-action" aria-label={label} aria-haspopup="dialog"
   data-team-header-action={props.sessionId} onClick={()=>props.showSettings(props.memberOwner(props.sessionId))}>
   <IconUsersOutlineRegular size={16}/>
  </Button>
 </Tooltip>;
}

export function HomeAction(props:PropsRuntime<'conversation.session.header.home.utilities'> & InjectFace<Injected>){return <HeaderAction {...props}/>;}

/** The blank header omits utilities. Mount next to its native expand button,
 * outside the scrolling hero, so the conversation column owns both positions. */
export function HeroAction(props:InjectFace<Injected>){
 const marker=useRef<HTMLTemplateElement>(null);
 const [seat,setSeat]=useState<HTMLElement|null>(null);
 const [session,setSession]=useState<string>();
 useLayoutEffect(()=>{
  const content=marker.current?.closest<HTMLElement>('[data-conversation-variant="main"]');
  const root=content?.closest<HTMLElement>('[data-slot="main.conversation"]');
  if(!content||!root)return;
  const sync=()=>{
   const header=root.querySelector<HTMLElement>('header[data-window-drag]');
   const corner=header?.querySelector<HTMLElement>('[data-conversation-header-corner]:only-child');
   const empty=header?.querySelector<HTMLElement>(':scope > [data-conversation-header-leading] + div:not([data-slot])');
   setSeat(corner??empty??null);
   setSession(content.dataset.conversationSession);
  };
  sync();
  const observer=new MutationObserver(sync);
  observer.observe(content,{attributes:true,attributeFilter:['data-conversation-session']});
  const header=root.querySelector('header[data-window-drag]');
  if(header)observer.observe(header,{childList:true,subtree:true});
  return()=>observer.disconnect();
 },[]);
 const owner=session?props.memberOwner(session):undefined;
 const member=props.useTeamDesk(data=>data.state.teams.some(t=>t.members.some(m=>m.sessionId===owner)));
 const label=member?tr("编辑团队"):tr("创建团队");
 return <><template ref={marker}/>{seat&&createPortal(
  <Tooltip label={label} side="bottom" delayMs={500} portal>
   <Button size="sm" className="td-hero-team td-header-action" data-team-header-action={session??'home'}
    aria-label={label} aria-haspopup="dialog" onClick={()=>props.showSettings(owner)}>
    <IconUsersOutlineRegular size={16}/>
   </Button>
  </Tooltip>,seat)}</>;
}
