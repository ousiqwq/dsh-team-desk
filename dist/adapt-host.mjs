// scripts/host/inventory.ts
import { createReadStream } from "node:fs";
import { glob, realpath, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createZstdDecompress } from "node:zlib";
import { pipeline } from "node:stream/promises";
var object = (v) => !!v && typeof v === "object" && !Array.isArray(v);
function verifiedEnvelope(session, data) {
  const { source, id, content } = data;
  if (!object(source) || source.kind !== "agent-message" || typeof source.senderSessionId !== "string" || typeof id !== "string" || !id.startsWith("team-desk:") || !Array.isArray(content)) return false;
  const first = content[0];
  if (!object(first) || typeof first.text !== "string") return false;
  const meta = /^\[Team Desk [^{]+ (\{.*\})\]$/.exec(first.text.split("\n", 1)[0] ?? "");
  if (!meta) return false;
  try {
    const info = JSON.parse(meta[1]);
    return info.target === session && info.sender === source.senderSessionId && typeof info.id === "string" && !!info.id && "team-desk:" + info.id === id;
  } catch {
    return false;
  }
}
async function inventory(root, output) {
  if (!root || !output) throw Error("Expected --inventory <backup/sessions> <new-citations.json>");
  const base = await realpath(root), entries = /* @__PURE__ */ new Set();
  let sessions = 0, affected = 0;
  for await (const rel of glob("*/*/session.v4.jsonl.zstd", { cwd: base })) {
    const file = join(base, rel);
    if (await realpath(file) !== file) throw Error("Expected a non-symlink backup");
    const candidates = /* @__PURE__ */ new Map();
    let session, found = false;
    await pipeline(createReadStream(file), createZstdDecompress(), async (stream) => {
      for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
        if (!session) {
          const header = JSON.parse(line);
          if (!object(header) || typeof header.id !== "string" || !header.id) throw Error("Missing session header");
          session = header.id;
          continue;
        }
        if (!line.includes("user/message") && !line.includes("session/title")) continue;
        const row = JSON.parse(line);
        if (!Number.isSafeInteger(row.seq) || row.seq < 0 || !object(row.data)) continue;
        if (row.type === "user/message" && verifiedEnvelope(session, row.data)) candidates.set(row.seq, row);
        if (!["session/title", "session/title-llm-request"].includes(row.type) || !Array.isArray(row.data.messageSeqs)) continue;
        for (const seq of row.data.messageSeqs) {
          const input = candidates.get(seq);
          if (!input || input.seq >= row.seq) continue;
          const key = JSON.stringify([session, row.type, row.seq, row.time, row.data, input.seq, input.time, input.data]);
          entries.add(createHash("sha256").update(key).digest("hex"));
          found = true;
        }
      }
    });
    if (!session) throw Error("Empty session backup");
    sessions++;
    if (found) affected++;
  }
  if (!sessions) throw Error("No historical session files found");
  await writeFile(output, JSON.stringify({ version: 1, sessions, affected, entries: [...entries].sort() }) + "\n", { flag: "wx", mode: 384 });
  return { sessions, affected, citations: entries.size };
}

// scripts/host/adapt.ts
import { createHash as createHash2, randomUUID } from "node:crypto";
import { readFile, writeFile as writeFile2, rename, rm, realpath as realpath2, lstat, chmod } from "node:fs/promises";
import { resolve, join as join2 } from "node:path";

// scripts/host/bundles.ts
var bundles = [
  // Expose the single native header as a factory and keep background editors from stealing focus.
  { path: "dsh-client-ui-conversation/lib/client.js", sha256: "dbc8168acc4be974fbdec11b8bfff24e734c2b9d279fc1f7bbadbd8699ae03ef", edits: [
    ["renderSlot(`conversation.header`,{}),renderFactorySlot(`conversation.content`", "renderFactorySlot(`conversation.shared-header`,{}),renderFactorySlot(`conversation.content`"],
    ['const registerConversationRoot=()=>slots.register({name:`main.conversation`,children:{"conversation.header":{kind:`single`,scope:`session-maybe`}}},ConversationRoot);', 'const registerConversationRoot=()=>{const header=slots.registerFactory({name:`conversation.shared-header`,scope:`session-maybe`,children:{"conversation.header":{kind:`single`,scope:`session-maybe`}}},p=>p.renderSlot(`conversation.header`,{}));try{const root=slots.register({name:`main.conversation`},ConversationRoot);return ()=>{root();header()}}catch(e){header();throw e}};'],
    ["if(locked||editor===null)return;if(mobile)return;focusDraftEditor", 'if(locked||editor===null||editor.getRootElement()?.closest(`[data-conversation-autofocus="false"]`))return;if(mobile)return;focusDraftEditor'],
    ["busyPhaseSeen.current=false;if(locked||editor===null)return;", 'busyPhaseSeen.current=false;if(locked||editor===null||editor.getRootElement()?.closest(`[data-conversation-autofocus="false"]`))return;']
  ] },
  // Stage choices per binding. While both surfaces retain one seat, the team pane owns its pending preset.
  { path: "dsh-client-ui-agent-preset/lib/client.js", sha256: "1e1e937ae89a4b77f5f16d2e8edfe821e89f8d4f8cf5a0ca3d7e3db86d2024c5", edits: [
    ["function AgentPresetSeat({sessionId,useSessionRetainInfo,", "function AgentPresetSeat({sessionId,useSessions,useSessionRetainInfo,"],
    ["const main=useSessionRetainInfo(info=>sessionId===void 0||(info?.retainedBy.mainView??0)>0);", 'const ordinary=useSessions(s=>sessionId===void 0||s.byId[sessionId]?.origin!=="subagent");const main=useSessionRetainInfo(info=>sessionId===void 0||((info?.retainedBy.teamDesk??0)>0?ordinary:(info?.retainedBy.mainView??0)>0));'],
    ["const seatFor=binding=>{const existing=seats.get(binding);", "const seatFor=binding=>{const inPane=()=>(ctx.sessions.retainInfo(binding.sessionId).getSnapshot().retainedBy.teamDesk??0)>0;const teamPane=inPane();const key=teamPane?binding.session:binding;const existing=seats.get(key);"],
    ["return summary!==void 0&&(ctx.sessions.retainInfo(binding.sessionId).getSnapshot().retainedBy.mainView??0)>0?summary:void 0},staged);seats.set(binding,seat);", 'return summary!==void 0&&(teamPane?inPane()&&summary.origin!=="subagent":!inPane()&&(ctx.sessions.retainInfo(binding.sessionId).getSnapshot().retainedBy.mainView??0)>0)?summary:void 0},teamPane?{id:void 0,introduce:false}:staged);seats.set(key,seat);'],
    ["stop();seats.delete(binding);boundSeatDisposers.delete(dispose)", "stop();seats.delete(key);boundSeatDisposers.delete(dispose)"],
    ["const teamPane=inPane();const key=teamPane?binding.session:binding;", "const key=binding;"],
    ["const existing=seats.get(key);if(existing!==void 0)return existing;const seat=new AgentPresetSeatController", "const existing=seats.get(key);if(existing!==void 0)return existing;const local={id:void 0,introduce:false};const stage=()=>inPane()?local:staged;const seat=new AgentPresetSeatController"],
    ['(teamPane?inPane()&&summary.origin!=="subagent":!inPane()&&', '(inPane()?summary.origin!=="subagent":'],
    ["},teamPane?{id:void 0,introduce:false}:staged);seats.set(key,seat);", "},{get id(){return stage().id},set id(value){stage().id=value},get introduce(){return stage().introduce},set introduce(value){stage().introduce=value}});seats.set(key,seat);"],
    ["const stop=ctx.sessions.list.subscribe(()=>{seat.apply()});return()=>{stop();seats.delete(key);", "const stop=ctx.sessions.list.subscribe(()=>{seat.apply()});const onRetention=ctx.sessions.retainInfo(binding.sessionId).subscribe(()=>{seat.apply()});return()=>{onRetention();stop();seats.delete(key);"],
    ["const state=useAgentPresetSeat(snapshot=>snapshot);", "const state=useAgentPresetSeat(snapshot=>snapshot);const teamPane=useSessionRetainInfo(info=>sessionId!==void 0&&(info?.retainedBy.teamDesk??0)>0);", 2],
    ["const main=useSessionRetainInfo(info=>(info?.retainedBy.mainView??0)>0);", 'const memberRoot=useSessions(s=>s.byId[sessionId]?.origin!=="subagent");const inMainView=useSessionRetainInfo(info=>(info?.retainedBy.mainView??0)>0);const main=teamPane?memberRoot:inMainView;'],
    ["jsx)(PresetPicker,{state,", "jsx)(PresetPicker,{state,teamPane,", 2],
    ["function PresetPicker({state,", "function PresetPicker({state,teamPane,"],
    ["ready&&!isCurrentPresetOnlyChoice(state)&&", "ready&&(teamPane||!isCurrentPresetOnlyChoice(state))&&"]
  ] },
  // Follow only the focused, loaded pane. The rightbar retains and renders all child sessions itself.
  { path: "dsh-client-ui-sidebar-right/lib/client.js", sha256: "d828b74b90e0f254f0eb72a7e02cb3b81e86f315d78efef1b406be34746ff8b6", edits: [
    ["info=>info.activePanelId===null", 'info=>info.activePanelId===null||info.activePanelId==="team-desk"'],
    ["present(layout.panelInfo.getSnapshot().activePanelId===null?selected?.sessionId:void 0)", 'present([null,"team-desk"].includes(layout.panelInfo.getSnapshot().activePanelId)?selected?.sessionId:void 0)'],
    ["const sync=()=>{views.select(current.getSnapshot().key)};const unsubscribe=current.subscribe(sync);sync();return()=>{unsubscribe();views.dispose()}", 'const sync=()=>{const detail={};window.dispatchEvent(new CustomEvent("dsh:team-view-read",{detail}));views.select(ctx.layout.panelInfo.getSnapshot().activePanelId==="team-desk"?detail.view?.session:current.getSnapshot().key)};const unsubscribe=current.subscribe(sync),offPanel=ctx.layout.panelInfo.subscribe(sync);window.addEventListener("dsh:team-view-change",sync);sync();return()=>{window.removeEventListener("dsh:team-view-change",sync);offPanel();unsubscribe();views.dispose()}'],
    ['views.select(ctx.layout.panelInfo.getSnapshot().activePanelId==="team-desk"?detail.view?.session:current.getSnapshot().key)', 'const team=ctx.layout.panelInfo.getSnapshot().activePanelId==="team-desk",key=team?detail.view?.session:current.getSnapshot().key;views.select(!team||key!==void 0&&(ctx.sessions.list.getSnapshot().byId[key]||ctx.sessions.subagentAddress(key))?key:void 0)'],
    ["offPanel=ctx.layout.panelInfo.subscribe(sync);window.addEventListener", "offPanel=ctx.layout.panelInfo.subscribe(sync),offCatalog=ctx.sessions.list.subscribe(sync);window.addEventListener"],
    ["offPanel();unsubscribe();views.dispose()", "offCatalog();offPanel();unsubscribe();views.dispose()"]
  ] },
  // Keep native document drag listeners and portal, route each event to one composer only.
  { path: "dsh-client-ui-attachment/lib/client.js", sha256: "53f0697a41f47742b65f60b8d46173ccd4eb008e7fd4de3859e4cdc818a967be", edits: [
    ["function installDocumentDropEvents(canAcceptDrop,onAddFiles,dragDepth,setDragActive,readFileDrag){", "function installDocumentDropEvents(canAcceptDrop,onAddFiles,dragDepth,setDragActive,readFileDrag,owner){"],
    ["return dataTransfer};const reset=", 'if(!window.dispatchEvent(new CustomEvent("dsh:attachment-drop-target",{detail:{event,owner:owner.current},cancelable:true}))){if(dragDepth.current)reset();return null}return dataTransfer};const reset='],
    ["const dragDepth=(0,react.useRef)(0);", "const owner=(0,react.useRef)(null);const dragDepth=(0,react.useRef)(0);"],
    ["setDragActive,readFileDrag)},[canAcceptDrop", "setDragActive,readFileDrag,owner)},[canAcceptDrop"],
    ["children:[dragActive&&(0,react_jsx_runtime.jsx)(DropOverlay,{Portal,disabled:", 'children:[(0,react_jsx_runtime.jsx)("span",{ref:owner,hidden:true}),dragActive&&(0,react_jsx_runtime.jsx)(DropOverlay,{Portal,owner:owner.current,disabled:'],
    ["function DropOverlay({disabled,labels,Portal}){return", 'function DropOverlay({disabled,labels,Portal,owner}){const detail={owner,style:undefined};window.dispatchEvent(new CustomEvent("dsh:attachment-drop-overlay",{detail}));return'],
    ["className:DropOverlay_module_css_default.mask,role:", "className:DropOverlay_module_css_default.mask,style:detail.style,role:"]
  ] },
  // Project the native catalog into branches; count only roots in pagination. Reserve team drafts before the async list is ready and gate individual member archives.
  { path: "dsh-client-ui-workspace/lib/client.js", sha256: "549a33af53e55dd4fc1df514fe103a993e6f106914193b03d8aceae3acbba799", edits: [
    ["function deriveGroups(list,workspaces,rowState,statuses,view){", 'function deriveGroups(list,workspaces,rowState,statuses,view){const detail={list,result:list};window.dispatchEvent(new CustomEvent("dsh:session-catalog-project",{detail}));list=detail.result;'],
    ["function deriveFlat(list,sessionIds,rowState,statuses){", 'function deriveFlat(list,sessionIds,rowState,statuses){const detail={list,result:list};window.dispatchEvent(new CustomEvent("dsh:session-catalog-project",{detail}));list=detail.result;'],
    ["return[...placeholders,...leading,...rest]}function sessionTitle", 'const detail={rows:[...placeholders,...leading,...rest]};window.dispatchEvent(new CustomEvent("dsh:sidebar-seat-order",{detail}));return detail.rows}function sessionTitle'],
    ["summary.blank&&summary.cwd===start", 'summary.blank&&window.dispatchEvent(new CustomEvent("dsh:session-reuse-candidate",{detail:{sessionId:id},cancelable:true}))&&summary.cwd===start'],
    ["title:sessionTitle(s),blank:s.blank,running:", "title:sessionTitle(s),tdTitle:s.presentationTitle,tdBranch:s.tdBranch,blank:s.blank,running:"],
    ["function displayTitle(node,t){return node.blank?", "function displayTitle(node,t){if(node.tdTitle)return node.tdTitle;return node.blank?"],
    ['"data-row-key":`session:${node.id}`,className:', '"data-row-key":`session:${node.id}`,"data-team-branch":node.tdBranch,className:'],
    ["openSession(target){this.replaceMain", 'openSession(target){if(!window.dispatchEvent(new CustomEvent("dsh:native-session-open",{detail:{target},cancelable:true})))return;this.replaceMain'],
    ["function SessionTree(", 'function teamView(){const detail={};window.dispatchEvent(new CustomEvent("dsh:team-view-read",{detail}));return detail.view}function subscribeTeamView(fn){window.addEventListener("dsh:team-view-change",fn);return ()=>window.removeEventListener("dsh:team-view-change",fn)}function SessionTree('],
    ["const panelActive=usePanelInfo(info=>info.activePanelId!==null);", "const panelActive=usePanelInfo(info=>info.activePanelId!==null);const team=(0,react.useSyncExternalStore)(subscribeTeamView,teamView);", 3],
    ["panelActive?void 0:currentRowSessionId(list)", "team?.seat??(panelActive?void 0:currentRowSessionId(list))", 3],
    ["[list,workspaces,rowState,statuses,expandedGroups,ungroupedSessionIds]", "[list,workspaces,rowState,statuses,expandedGroups,ungroupedSessionIds,team?.expansion]"],
    ["[list,sessionIds,rowState,statuses]", "[list,sessionIds,rowState,statuses,team?.expansion]"],
    ['"sidebar.session.row.leading":{kind:`list`,scope:`root`,inline:true}', '"sidebar.session.row.team-branch":{kind:`list`,scope:`root`,inline:true},"sidebar.session.row.leading":{kind:`list`,scope:`root`,inline:true}'],
    ["!row.archived&&!row.blank&&(showStatus?(0,react_jsx_runtime.jsx)(SessionStatusDots,{statuses}):renderSlot(`sidebar.session.row.leading`,{sessionId:node.id}))", 'node.tdBranch==="root"?[(0,react_jsx_runtime.jsx)(react.Fragment,{children:renderSlot("sidebar.session.row.team-branch",{sessionId:node.id,expanded:teamView()?.expansion[node.id]!==false,title})},"branch"),(0,react_jsx_runtime.jsx)("span",{className:"td-root-status",children:!row.archived&&!row.blank&&(showStatus?(0,react_jsx_runtime.jsx)(SessionStatusDots,{statuses}):renderSlot(`sidebar.session.row.leading`,{sessionId:node.id}))},"status")]:!row.archived&&!row.blank&&(showStatus?(0,react_jsx_runtime.jsx)(SessionStatusDots,{statuses}):renderSlot(`sidebar.session.row.leading`,{sessionId:node.id}))'],
    ["function watermarkRows(sessions,watermark){let count=0;const rows=sessions.filter(session=>{if(session.blank)return true;count+=1;return count<=watermark});return{rows,hiddenCount:sessions.length-rows.length}}", 'function teamChild(row){return row.tdBranch==="member"||row.tdBranch==="last"}function watermarkRows(sessions,watermark){let count=0,hiddenCount=0;const rows=sessions.filter(session=>{if(session.blank)return true;if(!teamChild(session)){count++;if(count>watermark)hiddenCount++}return count<=watermark});return{rows,hiddenCount}}'],
    ["if(session.blank)continue;index+=1;if(index<=SESSION_WATERMARK_AUTO_MAX", "if(session.blank)continue;if(!teamChild(session))index+=1;if(index<=SESSION_WATERMARK_AUTO_MAX"],
    ["const dropWatermarks=(0,react.useCallback)(drop=>", "const dropWatermarks=(0,react.useCallback)((drop,animate=false)=>"],
    ["!drop(key))));setWatermarkMotionKey(key=>key+1)", "!drop(key))));if(!animate)setWatermarkMotionKey(key=>key+1)"],
    ["if(sessionsExpanded){dropWatermarks(key=>key===group.key);return}", 'const teamRows=group.sessions.some(row=>row.tdBranch==="root");if(sessionsExpanded){dropWatermarks(key=>key===group.key,teamRows);return}'],
    ["watermark+SESSION_WATERMARK_BASE}));setWatermarkMotionKey(key=>key+1)", "watermark+SESSION_WATERMARK_BASE}));if(!teamRows)setWatermarkMotionKey(key=>key+1)"],
    ["SessionNodeItem({node,currentId", "SessionNodeItem({node,level=1,currentId"],
    ["SessionNodeItem,{node,currentId:current", "SessionNodeItem,{node,level:depth+2,currentId:current"],
    ['"data-team-branch":node.tdBranch,className:', '"data-team-branch":node.tdBranch,"aria-level":node.tdBranch?level+(teamChild(node)?1:0):void 0,"aria-expanded":node.tdBranch==="root"?teamView()?.expansion[node.id]!==false:void 0,className:'],
    ['node.tdBranch==="root"?[', '(node.tdBranch==="root"||node.tdBranch==="solo")?['],
    ["sessionId:node.id,expanded:teamView()", 'sessionId:node.id,leaf:node.tdBranch==="solo",expanded:teamView()'],
    ["drag?.end(e.dataTransfer.dropEffect===`copy`)", 'drag?.end(e.dataTransfer.dropEffect===`copy`||document.documentElement.hasAttribute("data-td-reject-row-drop"))'],
    ["function visibleSessionIds(list,archivedSessionIds,archivedFilter){", 'function visibleSessionIds(list,archivedSessionIds,archivedFilter){const detail={list,result:list};window.dispatchEvent(new CustomEvent("dsh:session-catalog-project",{detail}));list=detail.result;'],
    ["function groupByWorkspace(list,workspaces,archived,archivedFilter,ungroupedOrder){", 'function groupByWorkspace(list,workspaces,archived,archivedFilter,ungroupedOrder){if(archivedFilter!=="default"){const info={workspaces,archived};window.dispatchEvent(new CustomEvent("dsh:archived-team-workspaces",{detail:info}));workspaces=info.workspaces}'],
    ["const unarchiveSession=sessionId=>{uiWorkspace.unarchiveSession", "const unarchiveSession=sessionId=>{if(!canArchiveTeamRow(sessionId))return;uiWorkspace.unarchiveSession"],
    ["function ArchiveSessionRowButton(", 'function canArchiveTeamRow(id){return window.dispatchEvent(new CustomEvent("dsh:team-member-archive",{detail:id,cancelable:true}))}function ArchiveSessionRowButton('],
    ["if(!useSessionAccess(sessionId,archived?`workspace/unarchiveSession`:`workspace/archiveSession`))return null", "if(!useSessionAccess(sessionId,archived?`workspace/unarchiveSession`:`workspace/archiveSession`)||!canArchiveTeamRow(sessionId))return null"],
    ["const restoring=archived(target);if(!allowed(target,", "const restoring=archived(target);if(!canArchiveTeamRow(target.sessionId)||!allowed(target,"],
    ["const canUnarchive=useSessionAccess(result.id,`workspace/unarchiveSession`)", "const canUnarchive=useSessionAccess(result.id,`workspace/unarchiveSession`)&&canArchiveTeamRow(result.id)"],
    ["archiveSession:sessionId=>{uiWorkspace.archiveSession", "archiveSession:sessionId=>{if(!canArchiveTeamRow(sessionId))return;uiWorkspace.archiveSession"],
    ["async restoreBlank(workspaceId,sessionId){await this.sessions.refreshProjections(sessionId);", 'async restoreBlank(workspaceId,sessionId){const gate={};window.dispatchEvent(new CustomEvent("dsh:team-drafts-loading",{detail:gate}));if(gate.ready&&!await gate.ready||!window.dispatchEvent(new CustomEvent("dsh:session-reuse-candidate",{detail:{sessionId},cancelable:true})))return sessionId;await this.sessions.refreshProjections(sessionId);'],
    ["createInWorkspace(workspace,options){const archived=", 'async createInWorkspace(workspace,options){const gate={};window.dispatchEvent(new CustomEvent("dsh:team-drafts-loading",{detail:gate}));const reusable=!gate.ready||await gate.ready;const archived='],
    ["const blank=sessions.ids.find(id=>{const summary=sessions.byId[id];", "const blank=!reusable?void 0:sessions.ids.find(id=>{const summary=sessions.byId[id];"]
  ] },
  // Keep the native registry queue, durable state write and stop events. Lock every potentially deleted descendant before native stop, reservation and cleanup.
  { path: "dsh-workspace/lib/index.js", sha256: "e07856ead6f67269b41f547dfbdeaf3b976f2b3da61067e1d19f5c389124981e", edits: [
    ["archiveSession(sessionId, options = {}) {\n		return this.enqueueOperation(async () => {", "archiveSession(sessionId, options = {}) {\n		return this.enqueueOperation(() => this.withArchiveGroup(sessionId, async group => {"],
    ["if (this.requireState().archivedSessionIds.includes(sessionId)) return;\n			if (!await this.sessionKnown(sessionId))", "const ids = group.filter(id => !this.requireState().archivedSessionIds.includes(id));\n			if (!ids.length) return;\n			const activity = [];\n			for (const id of ids) {\n			if (!await this.sessionKnown(id))"],
    ['new WorkspaceUnknownSessionError(sessionId, "archive")', 'new WorkspaceUnknownSessionError(id, "archive")'],
    ['const activity = await this.ctx.waterfall("workspace/session-activity", { sessionId }, () => Promise.resolve([]));\n				if (activity.length > 0) throw new WorkspaceActiveSessionError(sessionId, activity);\n			}', 'activity.push(...await this.ctx.waterfall("workspace/session-activity", { sessionId:id }, () => Promise.resolve([])));\n			}\n			}\n			if (activity.length) throw new WorkspaceActiveSessionError(sessionId, activity);'],
    ["archivedSessionIds: [...state.archivedSessionIds, sessionId]", "archivedSessionIds: [...state.archivedSessionIds, ...ids]"],
    ["pinnedSessionIds: state.pinnedSessionIds.filter((id) => id !== sessionId)\n			});\n			if (options.stopActivity === true) await this.stopSessionActivity(sessionId);", "pinnedSessionIds: state.pinnedSessionIds.filter(id => !ids.includes(id))\n			});\n			for(const sessionId of ids) {\n			if (options.stopActivity === true) await this.stopSessionActivity(sessionId);"],
    ["await this.admitArchiveFollowUp(sessionId);\n		});", "await this.admitArchiveFollowUp(sessionId);\n			}\n		}));"],
    ["unarchiveSession(sessionId) {\n		return this.enqueueOperation(async () => {", 'withArchiveGroup(sessionId, run) {\n		const service = this.ctx.get("teamDeskLifecycle");\n		return service ? service.withGroup(sessionId, ids => {\n			const access = this.ctx.get("remoteAccess");\n			if (ids.some(id => access && !access.allows({kind:"session",id}))) throw Error("Session access denied");\n			return run(ids);\n		}) : run([sessionId]);\n	}\n    unarchiveSession(sessionId) {\n		return this.enqueueOperation(() => this.withArchiveGroup(sessionId, async group => {'],
    ['if (!state.archivedSessionIds.includes(sessionId)) return;\n			await this.ctx.parallel("workspace/session-unarchiving", { sessionId });', 'const ids = group.filter(id => state.archivedSessionIds.includes(id));\n			if (!ids.length) return;\n			for (const sessionId of ids) await this.ctx.parallel("workspace/session-unarchiving", { sessionId });'],
    ["archivedSessionIds: state.archivedSessionIds.filter((id) => id !== sessionId)\n			});\n		});", "archivedSessionIds: state.archivedSessionIds.filter(id => !ids.includes(id))\n			});\n		}));"],
    ["if (candidates.length === 0) return [];\n			const active = [];", 'if (candidates.length === 0) return [];\n   const service=this.ctx.get("teamDeskLifecycle");\n   const archive=async()=>{\n   const active = [];'],
    ["return candidates;\n		});", "return candidates;\n   };\n   return service ? service.withBatch(entity.sessionIds,candidates,archive) : archive();\n  });"],
    ["let reservations = [];\n		try {\n			reservations = await this.acquireDeletionReservations(rootId, sessionIds);", 'const lifecycle = this.ctx.get("teamDeskLifecycle");\n		const remove = async () => {\n		let reservations = [];\n		try {\n			reservations = await this.acquireDeletionReservations(rootId, sessionIds);'],
    ["await this.releaseReservations(reservations);\n		}\n	}", "await this.releaseReservations(reservations);\n		}\n		};\n		return lifecycle ? lifecycle.withDeletion(sessionIds, remove) : remove();\n	}"]
  ] },
  // A receipt-verified team dispatch is title material only. Preserve the original message role and user rename lock.
  { path: "dsh-session-title/lib/index.js", sha256: "ff09ac9ae281dfe83b77a29de784ab5315ff535ebdedbffffdc50fbbf920342b", edits: [
    ["function sessionTitleUserMessageOf(event) {", "function sessionTitleUserMessageOf(event,target) {\n	const task=tdVerifiedTask(event,target);if(task)return task;"],
    ["function collectSessionTitleMessages(events, throughSeq)", "function collectSessionTitleMessages(events, throughSeq, target)"],
    ["const message = sessionTitleUserMessageOf(event);\n		if", "const message = sessionTitleUserMessageOf(event,target);\n		if"],
    ["collectSessionTitleMessages(events, work.throughSeq)", "collectSessionTitleMessages(events, work.throughSeq, session.id)"],
    ["stateVersion: 3,\n			stateSchema: titleInputStateSchema,\n			init: () => EMPTY_TITLE_INPUT,", "stateVersion: 4,\n			stateSchema: titleInputStateSchema.safeExtend({tdTarget:z$1.string()}),\n			init: header => ({...EMPTY_TITLE_INPUT,tdTarget:header.id}),"],
    ["const message = sessionTitleUserMessageOf(event);\n				if", "const message = sessionTitleUserMessageOf(event,state.tdTarget);\n				if"],
    ["first: state.first ?? message,\n					count: state.count + 1,\n					lastSeq: message.seq", "tdTarget:state.tdTarget,first:state.first??message,count:state.count+1,lastSeq:message.seq"],
    ['event.data.source.kind !== "user" || sessionTitleUserMessageOf(event) === void 0', "sessionTitleUserMessageOf(event,session.id) === void 0"]
  ] },
  // Validate prior dispatch citations in place, including the inherited prefix of native forks.
  { path: "dsh-session-format-v3-to-v4/lib/index.js", sha256: "9e643199d522a4fb729fe512fe60216c49cc9066ac7829590ddf27d2264e4817", edits: [
    ["titleSources(this.artifact.events, event, data, this.knownEventTypes)", "titleSources(this.artifact.events, event, data, this.knownEventTypes, this.artifact.header.id)"],
    ["function titleSources(events, event, data, knownEventTypes)", "function titleSources(events, event, data, knownEventTypes, sessionId)"],
    ['record(record(source.data, "title input")["source"], "title input source")["kind"] !== "user"', '(record(record(source.data, "title input")["source"], "title input source")["kind"] !== "user" && !tdArchivedTitle(sessionId,event,source))'],
    ["this.knownEventTypes, this.artifact.header.id)", "this.knownEventTypes, this.artifact.header.id, this.artifact.inheritedEventCount)"],
    ["knownEventTypes, sessionId) {", "knownEventTypes, sessionId, inheritedCount) {"],
    ["!tdArchivedTitle(sessionId,event,source)", "!tdAcceptTitleSource(sessionId,inheritedCount,event,source)"]
  ] },
  // Extend only the native safeCalls classifier. Every call must be an
  // attested, direct read. Native review, facts, decisions and audit stay intact.
  { path: "dsh-experimental-auto-review/lib/index.js", sha256: "9c2ea40abfeb4bdc6fda7b1d9a3314bb4182fd3d9e53d11b36f5f4e2d013a7e0", edits: [
    ["async function allCallsSafe(ctx, agent, calls, signal) {", `async function allCallsSafe(ctx, agent, calls, signal) {
    if(calls.length && calls.every(call=>call.name==="team_members"||call.name==="team_read_messages")){
      try{
        const service=ctx.get("teamDeskMail"),tools=ctx.get("tools");
        if(!service||!tools||signal.aborted)return false;
        return calls.every(call=>{
          const args=JSON.parse(call.arguments===""?"{}":call.arguments);
          const definition=tools.get(call.name,agent);
          if(!isRecord(args)||!definition||definition.name!==call.name||definition.resolveHost!==void 0)return false;
          const keys=Object.keys(args);
          if(keys.length&&!(call.name==="team_read_messages"&&keys.length===1&&keys[0]==="after"&&Number.isSafeInteger(args.after)&&args.after>=0))return false;
          return service.isSafeRead?.({agent,definition,signal,name:call.name,arguments:args})===true;
        });
      }catch{return false;}
    }`]
  ] },
  // Read-only baseline. No replacement of native agent lifecycle or creation.
  { path: "dsh-agent-loop/lib/index.js", sha256: "8fe136d930208a728fe9dbd31de6833d2f4363185e9dcc3e17b9ec2bea35853d", edits: [] }
];

// scripts/host/adapt.ts
var version = "0.4.1-alpha.1";
var reviewer = "dsh-experimental-auto-review/lib/index.js";
var reader = "dsh-session-format-v3-to-v4/lib/index.js";
var generator = "dsh-session-title/lib/index.js";
var mark = "const tdFrozen=new Set(";
var targets = bundles.map((b) => b.path);
var hash = (s) => createHash2("sha256").update(s).digest("hex");
function parseCitations(text) {
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || !("version" in parsed) || parsed.version !== 1 || !("entries" in parsed) || !Array.isArray(parsed.entries) || !parsed.entries.every((x) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x))) throw Error("Invalid title citations");
  return [...new Set(parsed.entries)].sort();
}
function prefix(path, entries) {
  if (path === generator) return '// src/host-support/title-receipt.ts\nimport { createHash as tdDigest } from "node:crypto";\nimport { existsSync as tdExists } from "node:fs";\nimport { join as tdJoin } from "node:path";\nimport { homedir as tdHome } from "node:os";\n\n// src/host-support/session-title-input.ts\nfunction teamTitleMessage(event, targetSession) {\n  if (!event || typeof event !== "object") return;\n  const e = event;\n  const data = e.data, source = data?.source;\n  if (e.type !== "user/message" || !Number.isSafeInteger(e.seq) || Number(e.seq) < 0 || source?.kind !== "agent-message" || source.form !== "relay" || typeof data?.id !== "string" || !data.id.startsWith("team-desk:") || !Array.isArray(data.content)) return;\n  const text = data.content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\\n");\n  const firstBreak = text.indexOf("\\n"), header = text.slice(0, firstBreak), prefix = "[Team Desk \\u6210\\u5458\\u6D88\\u606F ";\n  if (firstBreak < 0 || !header.startsWith(prefix) || !header.endsWith("]")) return;\n  try {\n    const metadata = JSON.parse(header.slice(prefix.length, -1));\n    if (!metadata || typeof metadata !== "object" || metadata.kind !== "request" || typeof metadata.id !== "string" || !metadata.id || data.id !== "team-desk:" + metadata.id || typeof metadata.sender !== "string" || !metadata.sender || metadata.sender !== source.senderSessionId || typeof metadata.target !== "string" || !metadata.target || targetSession !== void 0 && metadata.target !== targetSession) return;\n    const body = text.slice(firstBreak + 1).trim();\n    if (!body) return;\n    return { seq: Number(e.seq), text: body };\n  } catch {\n    return;\n  }\n}\n\n// src/host-support/title-receipt.ts\nfunction receipt(target, sender, id, text) {\n  const hash = tdDigest("sha256").update(JSON.stringify([target, sender, id, text])).digest("hex");\n  const directory = tdJoin(process.env.DSH_HOME ?? tdJoin(tdHome(), ".dsh"), "team-title-sources", hash.slice(0, 2));\n  return { directory, path: tdJoin(directory, hash.slice(2)) };\n}\nfunction tdVerifiedTask(event, target) {\n  if (!target || event?.type !== "user/message" || event.data?.source?.kind !== "agent-message") return;\n  const task = teamTitleMessage(event, target), data = event.data;\n  if (task && data.content.length === 1 && tdExists(receipt(target, data.source.senderSessionId, data.id, data.content[0].text).path)) return task;\n}\n';
  if (path !== reader) return "";
  return '// src/host-support/title-receipt.ts\nimport { createHash as tdDigest } from "node:crypto";\nimport { existsSync as tdExists } from "node:fs";\nimport { join as tdJoin } from "node:path";\nimport { homedir as tdHome } from "node:os";\n\n// src/host-support/session-title-input.ts\nfunction teamTitleMessage(event, targetSession) {\n  if (!event || typeof event !== "object") return;\n  const e = event;\n  const data = e.data, source = data?.source;\n  if (e.type !== "user/message" || !Number.isSafeInteger(e.seq) || Number(e.seq) < 0 || source?.kind !== "agent-message" || source.form !== "relay" || typeof data?.id !== "string" || !data.id.startsWith("team-desk:") || !Array.isArray(data.content)) return;\n  const text = data.content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\\n");\n  const firstBreak = text.indexOf("\\n"), header = text.slice(0, firstBreak), prefix = "[Team Desk \\u6210\\u5458\\u6D88\\u606F ";\n  if (firstBreak < 0 || !header.startsWith(prefix) || !header.endsWith("]")) return;\n  try {\n    const metadata = JSON.parse(header.slice(prefix.length, -1));\n    if (!metadata || typeof metadata !== "object" || metadata.kind !== "request" || typeof metadata.id !== "string" || !metadata.id || data.id !== "team-desk:" + metadata.id || typeof metadata.sender !== "string" || !metadata.sender || metadata.sender !== source.senderSessionId || typeof metadata.target !== "string" || !metadata.target || targetSession !== void 0 && metadata.target !== targetSession) return;\n    const body = text.slice(firstBreak + 1).trim();\n    if (!body) return;\n    return { seq: Number(e.seq), text: body };\n  } catch {\n    return;\n  }\n}\n\n// src/host-support/title-receipt.ts\nfunction receipt(target, sender, id, text) {\n  const hash = tdDigest("sha256").update(JSON.stringify([target, sender, id, text])).digest("hex");\n  const directory = tdJoin(process.env.DSH_HOME ?? tdJoin(tdHome(), ".dsh"), "team-title-sources", hash.slice(0, 2));\n  return { directory, path: tdJoin(directory, hash.slice(2)) };\n}\nfunction tdVerifiedTask(event, target) {\n  if (!target || event?.type !== "user/message" || event.data?.source?.kind !== "agent-message") return;\n  const task = teamTitleMessage(event, target), data = event.data;\n  if (task && data.content.length === 1 && tdExists(receipt(target, data.source.senderSessionId, data.id, data.content[0].text).path)) return task;\n}\n\nimport {createHash as tdHash} from "node:crypto";\n' + mark + JSON.stringify(entries) + ');\nfunction tdArchivedTitle(s,t,m){return m.data.source.kind==="agent-message" && tdFrozen.has(tdHash("sha256").update(JSON.stringify([s,t.type,t.seq,t.time,t.data,m.seq,m.time,m.data])).digest("hex"));}\nfunction tdAcceptTitleSource(sessionId,cut,event,source){let target=sessionId;\n  if(event.seq<cut&&source.seq<cut){const line=source.data.content?.[0]?.text?.split("\\n",1)[0];const match=/^\\[Team Desk [^{]+ (\\{.*\\})\\]$/.exec(line??"");if(match){try{target=JSON.parse(match[1]).target;}catch{return false;}}}\n  return tdArchivedTitle(target,event,source)||!!tdVerifiedTask(source,target); }\n';
}
function transform(bundle, source, reverse = false) {
  for (const [old, next, count = 1] of reverse ? [...bundle.edits].reverse() : bundle.edits) {
    const parts = source.split(reverse ? next : old);
    if (parts.length !== count + 1) throw Error("Unexpected anchor count in " + bundle.path + " at " + old.slice(0, 65));
    source = parts.join(reverse ? old : next);
  }
  return source;
}
function original(bundle, current, entries) {
  if (hash(current) === bundle.sha256) return current;
  let citations = [];
  if (bundle.path === reader) {
    const list = /^const tdFrozen=new Set\((\[[^\n]*\])\);$/m.exec(current);
    if (!list) throw Error("Unrecognized title reader");
    citations = parseCitations('{"version":1,"entries":' + list[1] + "}");
    for (const e of citations) entries.add(e);
  }
  const header = prefix(bundle.path, citations);
  if (!current.startsWith(header)) throw Error("Unrecognized verifier in " + bundle.path);
  const clean = transform(bundle, current.slice(header.length), true);
  if (hash(clean) !== bundle.sha256 || header + transform(bundle, clean) !== current)
    throw Error("Unsupported or modified bundle " + bundle.path);
  return clean;
}
async function optional(file) {
  try {
    return await readFile(file, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}
async function checkFile(file) {
  const info = await lstat(file);
  if (!info.isFile() || await realpath2(file) !== file) throw Error("Expected regular file below host: " + file);
  return info.mode & 511;
}
async function replace(file, expected, content, mode) {
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile2(temp, content, { flag: "wx", mode });
    await chmod(temp, mode);
    if (await optional(file) !== expected) throw Error("Host changed during adaptation: " + file);
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}
async function adapt(root, mode = "--check", inventory2) {
  if (!root || !["--apply", "--check", "--restore", "--native-auto", "--check-native-auto", "--reader-only"].includes(mode)) throw Error("Expected HOST [--check|--apply|--restore|--native-auto|--check-native-auto|--reader-only] [title-citations.json]");
  const checking = mode.startsWith("--check");
  const nativeAuto = mode.endsWith("-native-auto");
  const keepOfficial = (path) => mode === "--restore" || nativeAuto && path === reviewer || mode === "--reader-only" && path !== reader;
  const host = await realpath2(resolve(root)), base = join2(host, "node_modules/@deepseek-ai");
  const saved = join2(host, ".team-desk-title-citations.json"), previous = await optional(saved);
  const entries = /* @__PURE__ */ new Set();
  if (previous !== void 0) await checkFile(saved);
  for (const raw of [previous, inventory2 ? await readFile(inventory2, "utf8") : void 0]) {
    if (raw !== void 0) for (const entry of parseCitations(raw)) entries.add(entry);
  }
  for (const name of ["dsh", ...targets.map((path) => path.split("/")[0])]) {
    const manifest = join2(base, name, "package.json");
    await checkFile(manifest);
    const meta = JSON.parse(await readFile(manifest, "utf8"));
    if (meta.name !== "@deepseek-ai/" + name || meta.version !== version) throw Error("Expected " + name + "@" + version);
  }
  const rows = [];
  for (const bundle of bundles) {
    const file = join2(base, bundle.path), permissions = await checkFile(file), before = await readFile(file, "utf8");
    const clean = original(bundle, before, entries);
    const after = keepOfficial(bundle.path) ? clean : prefix(bundle.path, [...entries].sort()) + transform(bundle, clean);
    rows.push({ file, bundle, before, after, permissions });
  }
  const changes = rows.filter((row) => row.before !== row.after);
  if (!checking) {
    const serialized = JSON.stringify({ version: 1, entries: [...entries].sort() }) + "\n";
    if (entries.size && serialized !== previous) await replace(saved, previous, serialized, 384);
    const written = [];
    try {
      for (const row of changes) {
        await replace(row.file, row.before, row.after, row.permissions);
        written.push(row);
      }
      for (const row of rows) if (await readFile(row.file, "utf8") !== row.after) throw Error("Post-check failed: " + row.file);
    } catch (error) {
      const errors = [error];
      for (const row of written.reverse()) {
        try {
          await replace(row.file, row.after, row.before, row.permissions);
        } catch (e) {
          errors.push(e);
        }
      }
      if (errors.length > 1) throw new AggregateError(errors, "Concurrent host edit during rollback. Verify before restart.");
      throw error;
    }
  }
  return rows.map((row) => ({
    name: row.bundle.path,
    status: !row.bundle.edits.length ? "native" : checking && changes.includes(row) ? "pending" : keepOfficial(row.bundle.path) ? "official" : "active",
    changed: !checking && changes.includes(row),
    official: row.bundle.sha256,
    before: hash(row.before),
    after: hash(row.after)
  }));
}
export {
  adapt,
  inventory,
  parseCitations,
  targets
};
