# Team Desk 架构、接口与预设编写指南

本包为 Team Desk 0.16.0-isolated.6，目标 DSH 0.4.1-alpha.1。旧版修订说明保留作历史参考，当前安装和撤回步骤以 docs/INSTALL.md 为准。

宿主保留原生整批审核、会话角色、预设锁和权限。只读分类仅覆盖活动成员直接调用的空参 team_members，以及空参或仅指定非负整数 after 的 team_read_messages。通知、其他带参数查询、工具混用和写入均走宿主原有判定。


在 DSH 中调用 `team_reference` 获取本文目录，`section="1"` 至 `"18"` 获取章节，`section="all"` 获取全文。团队设置 → 管理 → 显示与交互可下载本文。安装包路径为 `docs/DEVELOPER-GUIDE.zh-CN.md`，示例位于 `examples/presets/`。

## 1. 产品边界与架构

Team Desk 组织 DSH 原生会话，不创建另一套模型循环。主会话与各成员保留独立原生历史、人格绑定、模型和草稿；Skill、MCP 由原有插件按自身作用域控制。普通非团队会话没有团队工具或协作上下文。

框架限制通信范围，记录投递事实和共享数据版本。工作、检查、协调等职责由预设提示词定义，角色名称不授予额外权限。消息 Critical 不自动停止其他 Agent。原生文件、Shell、MCP 仍由原来的工具策略控制。

```mermaid
flowchart LR
  UI[原生窗口与团队设置] --> E[TeamEngine 命令与一致提交]
  A[原生 Agent 工具] --> E
  E --> R[通信规则与消息查询]
  E --> L[共享记录与决定历史]
  E --> S[原子 JSON / 历史归档 / 单写者锁]
  E --> D[按接收者派发]
  D --> H[DSH inbox 与持久化历史]
  H --> A
  F[原生文件工具结果] --> J[同步恢复记录]
  J --> L
```

| 源码模块 | 职责 |
| --- | --- |
| `src/index.ts` | 注册模型工具、HTTP 接口、生命周期及后台任务 |
| `domain/engine.ts` | 命令串行提交、配置、派发调度和生命周期编排 |
| `domain/coordination.ts` | 消息选项、单向条件、单次回复授权和优先级 |
| `domain/definitions.ts` | 受限结构声明、事件解析、变量来源解析 |
| `domain/resources.ts` / `adapter/resources.ts` | 实例租约、调用占用、原生工具入口保护与未知恢复 |
| `domain/tasks.ts` / `control.ts` / `budget.ts` | 可选交接、用户控制授权、计数与派发预算 |
| `domain/mailbox.ts` | 游标查询、请求关联和显式等待依赖检查 |
| `domain/ledger.ts` | 共享值 CAS、追加式决定历史、资源差异和通知合并 |
| `domain/storage.ts` / `process-lock.ts` | 原子快照与 Linux 内核单写者锁 |
| `domain/archive.ts` | 归档先提交、清单后提交、校验和、历史查询及幂等索引 |
| `adapter/delivery.ts` / `harness.ts` | 原生会话创建、稳定 inbox ID、核对、撤回和归属管理 |
| `adapter/changes.ts` / `sync-journal.ts` | 观察原生成功写入、差异提取、失败补写 |
| `domain/connections.ts` / `adapter/connections.ts` / `adapter/connection-tools.ts` | 原生任务／状态／用量读取、显式成果引用、子代理默认值和原生管线便利入口 |
| `client/` / `host-support/` | 原生插槽与团队 UI；宿主接入单独维护 |

状态提交不等待模型或目标投递，接收者独立派发。会话创建、配置切换、启动与释放采用持久操作意图，宿主调用在提交链外完成，最终提交核对批次。这里不是分布式消息服务。Linux `flock` 不可用或同数据目录已有写入者时，团队插件拒绝第二次启动，不影响普通原生数据。

## 2. 预设格式与可编辑范围

预设是 JSON 数据，必填字段如下。`member.key` 是稳定槽位，应用时才绑定原生 sessionId；不要在可共享预设中写真实会话 ID。

| 字段 | 类型与限制 |
| --- | --- |
| `id` / `name` | 非空字符串，最多 120 字符 |
| `revision` | 正整数；编辑已有库预设要提供保存前的 revision |
| `description` | 字符串，最多 2000 字符 |
| `updatedAt` | 毫秒时间戳；保存时服务端更新 |
| `entry` | 预设的主成员槽位；保存配置不会自动发起模型任务 |
| `layout` | `columns`、`rows`、`grid`、`four-columns` |
| `members` | 1–12 个成员，不包括自动生成的任意新 Agent |
| `members[].key` | 唯一，字母、数字、下划线或连字符；禁止原型保留键 |
| `members[].label` | 显示用协作名称，不决定系统权限 |
| `members[].prompt` | 可编辑协作提示词，最多 16000 字符，可为空 |
| `members[].targets` | 可主动发送到的槽位；不能指向自身或不存在成员 |
| `members[].operations` | `send`、`read`、`wait` 的子集 |
| `coordination` | 可选，当前支持 `routes`、`eventCodes`、`defaults`、`events`、`variables` |

最小双成员预设：

```json
{
  "id": "example-pair", "revision": 1, "name": "两成员协作",
  "description": "自由通信，职责由当前对话决定。", "updatedAt": 0,
  "entry": "main", "layout": "columns",
  "members": [
    {"key":"main","label":"主成员","prompt":"","targets":["peer"],"operations":["send","read","wait"]},
    {"key":"peer","label":"协作成员","prompt":"","targets":["main"],"operations":["send","read","wait"]}
  ],
  "coordination": {"defaults":{"output_format":"markdown"}}
}
```

预设编写协作范围、行为和必要的分工；可选 `members[].soul` 引用灵魂插件的人设与子代理规则，应用语义见第 20 章。需要用户目标、验收条件时，在提示词中要求先结合现有对话，缺少再询问，不在 JSON 中写当前用户任务作为通用默认。

预设库修改不会自动改变正在运行的团队。应用生成独立配置快照；切换时保留原生会话和历史，多余成员停放。`applyLayout=false` 保留当前布局。配置切换形成新 epoch，旧回复授权和待执行工作失效。

## 3. 通信条件、优先级与回复

`targets` 先决定有无方向，`coordination.routes` 再缩小该方向可发送的内容。每个 from/to 最多一条规则；没有规则时该已有方向允许普通通信。空集合表示不允许，省略字段表示不限。设置界面按完整集合展示，导入的单一优先级或空集合不会自动扩展为“全部”；仅查看、聚焦或保存其他字段也不改变这些限制。

```json
{
  "routes": [
    {"from":"main","to":"peer","kinds":["request"],"allowReply":true},
    {"from":"peer","to":"observer","kinds":["event"],"codes":["work.blocked"],"priorities":["high","critical"]}
  ],
  "eventCodes":["work.blocked","review.passed","review.changes_requested"],
  "defaults":{"artifact_format":"markdown"}
}
```

第二条规则只有在 peer 的 targets 包含 observer 时有效。`eventCodes` 为非空时约束所有显式 code；省略或空数组不限制合法代码。代码格式为小写字母开头、最多 80 字符的字母数字及 `_.-`，`system.*` 保留。

类型为 notice、request、reply、event。优先级 normal、high、critical；未派发消息按优先级和同级顺序调度，每等待 30 秒提高调度权重，避免普通消息一直饥饿。已经交给原生 inbox 的消息不重排。

| 默认选项 | delivery | wakeup |
| --- | --- | --- |
| notice / event，任何优先级 | next-step | false |
| normal request / reply | next-turn | true |
| high / critical request / reply | next-step | true |

显式 delivery 和 wakeup 可覆盖上述默认。next-step 指原生步骤边界，不会杀掉正在运行的工具。紧急事件若需要唤醒空闲协调成员，发送时明确 `wakeup:true`，并事先设置允许方向。

普通双向通信省略 `allowReply`。它表示额外发放一次反向回复授权，并非“需要对方回复”；即使已有双向连接，设为 `true` 也需要方向规则明确授权。

单次回复例外须同时满足：原方向规则 allowReply=true、请求未显式关闭回复、replyTo 指向已接受的请求、原双方与 epoch 相同、请求仍在其 TTL 内、授权未撤销且尚未使用。它只允许一次相关回复，不开放任意反向派工。双向成员可以引用对方的请求或回信。回传结果时用 reply_to 指向收到的消息 ID。追加任务时传 kind=request 和同一个入站消息 ID，消息保留 followUpTo，同时取得自己的请求 ID，供之后回传。追加任务需要相应方向的派单权限。

事件 payload schema、显式多目标发布见第 11 章；没有任意条件表达式或自动转发规则。不要写入未支持字段并假设生效；通信策略和消息选项会拒绝未知字段。

## 4. 模型工具契约

模型工具输出为 JSON 文本（参考文档工具除外）。真实调用者取自执行上下文，不能传入另一个 sender 冒充成员。错误不表示成功，按错误与最新状态处理。

### team_members

无参数时列出活动成员。每项含 sessionId、label、status 和 canSend。canSend 表示当前能沿常规线路向该成员发送消息，具体条件见路由预览。replyableRequests 列出此成员发来的、仍可凭一次性授权回复的请求 ID。成员显示 offline 时，原生 Agent 可能尚未加载。传 incidents=true 可查当前批次内有权查看的异常，包括已经归档的记录，可用 request_id 或 member 筛选，按返回的 before 翻页。

### team_send_message

必填 `target`、`message`、`request_key`，可选 `options` **JSON 字符串**。

```json
{
  "target":"<接收者 sessionId>",
  "message":"接口已改，相关差异见 team_shared changes。",
  "request_key":"interface-update-42",
  "options":"{\"kind\":\"notice\",\"priority\":\"high\",\"taskId\":\"task-42\",\"evidence\":[\"reports/change.md\"]}"
}
```

options 支持 kind、priority、code、delivery、wakeup、replyTo、followUpTo、allowReply、ttlMs、taskId、evidence。TTL 默认一天，范围 1 秒至 7 天；正文上限 16000 字符，幂等键 200 字符，证据最多 20 个引用。

返回 Message，初始 state=queued 表示已持久化，可以继续工作。原生投递在后台发生；不要因尚未 accepted 重复发布。重试沿用同一键、目标、正文和选项；同键换内容拒绝。归档后的键仍用于去重。

### team_read_messages

旧调用 `{after:<毫秒>}` 返回自己的收发消息数组，每次最多 100 条，按最后 time 继续。

新调用用 `options` JSON 字符串，支持 cursor、requestId、direction（incoming/outgoing/both）、sender、code、epoch、limit（1–100）、includeArchive。返回 `{messages,cursor,hasMore}`，游标为持久化序号，不依赖时钟。requestId 筛选发给自己的相关 reply；不会把原请求算作答案。私信只对发送者和接收者可读。

### team_wait

必填 timeout_ms（0–60000）。仅传时长时，从调用时开始等待新收到的消息，返回数组。显式传 after 时，继续按原来的毫秒时间戳读取收发历史。等待某张派单的回传可以使用下面的调用。

```json
{"timeout_ms":30000,"options":"{\"requestId\":\"<请求消息 ID>\"}"}
```

返回 `{reason,messages,cursor,hasMore}`。指定 requestId 时，matched 表示相关回复已进入原生收件队列，消息上的 native=admitted 表示已进入收件上下文。blocked 附带受阻工具和原因，interrupted 附带运行中断原因，discarded 表示请求或回传已撤销或丢弃。其他结果包括 timeout、cancelled、paused、ended、scope_changed、expired、unavailable 和 cycle。定向等待仅接受自己在当前批次发布的请求 ID。超时后仍可按原 ID 接收结果，自动续跑期间也可继续等待。

### team_ack_message

`id` 必填，`note` 可选，最多 2000 字符。只能确认发给自己的、当前 epoch 已接受的消息。重复确认不新增状态。确认是模型声明已处理，不是业务验收结果。

### team_shared

action 必填。现有参数 key、value、expected、reason、kind、local、resource、version 保持兼容；options 为可选 JSON 字符串。

| action | 参数 | 返回／行为 |
| --- | --- | --- |
| read | 可选 key、options.projectId | 当前 values、defaults 和最近 changes；未指定 key 的大值只给 preview |
| set | key、value（JSON 字符串）、expected、reason；kind=value/decision、local 可选；options.projectId/evidence 可选 | 按版本更新并追加历史；expected=0 创建；返回新历史版本 |
| history | key；options.projectId、cursor 可选 | history、cursor、hasMore；包含已归档的团队决定历史 |
| changes | options.projectId、cursor 可选 | changes、cursor、hasMore；包含已归档的团队修改 |
| report_change | resource、version、reason；options 中可有 projectId、resourceId、beforeVersion、beforeHash、afterHash、diff、truncated、operation、evidence | 记录成员报告，不能伪装成原生观察；operation 为 create/update/delete/observe |
| projects | 无 | 当前团队显式加入的项目 id/name/root |
| project_register | key 为项目名，resource 为已有目录绝对路径 | 创建项目或明确加入相同真实目录的项目；返回 id/name/root |
| subscribe | resource 为精确资源标识或 `*`；options.projectId、enabled 可选 | 订阅／取消相关资源通知，不隐含跨团队私信权限 |
| checkpoint | options.projectId、cursor 可选 | 当前共享值、incoming 消息页及健康摘要；不唤醒其他模型 |

set 示例：

```json
{"action":"set","key":"api-format","value":"{\"format\":\"json\"}","expected":0,"kind":"decision","reason":"与当前调用方保持一致","options":"{\"evidence\":[\"notes/api-contract.md\"]}"}
```

当前变量分为预设默认数据、团队或显式项目共享值、成员局部值。read 分别返回 defaults 和 values；调用者按需要读取，不自动运行模板或变量表达式。局部历史不会提供给其他成员的模型工具；同机原生文件访问仍遵循原有权限。

### team_reference

section 可省略（目录），也可为 1–12 或 all。只读取本插件附带文档，不执行预设、不创建会话。

## 5. 修改同步、历史和项目范围

原生 read/read_image 自动登记资源兴趣；write/edit 观察使用真实工具返回的 before/after 生成有界差异和 SHA-256，记录原生版本及 dsh:// 调用引用。较大内容标为截断或仅摘要，不把完整工程复制进上下文。`run_code` 中的原生子调用走同一事件通道。

分类工作区不是项目。用 project_register 明确项目子目录；同一 root 的再次注册表示明确加入共享。文件按已加入项目中最长匹配根目录归类；未关联资源仍在团队的未归类活动里。注册本地目录使用 realpath；原生资源标识是 opaque key，不根据它猜远端路径。

已注册项目的修改通知只给读过或显式订阅相关资源的成员；未归类团队活动保留团队共享行为。共享值更新通知给该共享范围内有读取操作的活动成员。通知只携带数据定位信息，模型正文和变更原因保留来源，不伪造系统指令。

相同资源／共享键的待派发静默通知合并，记录 syncFrom/syncTo；每条实际修改和每个决定版本仍可查询。项目共享不会开放另一个团队的聊天历史。源文件并不被额外加锁。

决定历史字段包括 id、sequence、key、scope、revision、previousRevision、supersedes、value、reason、evidence、author、source、time。当前模型写入 source=member；旧值迁移为 source=migration、baseline=true。没有自动解析聊天文本为“用户已批准”的机制。

文件记录字段包括 resource/resourceId、projectId（若有）、version、beforeVersion（若知道）、beforeHash/afterHash、diff、truncated、operation、author、origin、evidence、time、sequence。origin 区分 native-file 和 reported。历史并不保证模型永不犯错，但能追溯为何改变以及哪里需要协调。

Shell、MCP、外部应用和远端调试器仍用 report_change 或原生工具重新读取；本版没有完整外部文件 watch。不要声称这些修改全部受原生旧版本保护。

## 6. 投递恢复、持久化与归档

运行数据保存在 `$DSH_HOME/team-desk/`（未设置 DSH_HOME 时为用户 `.dsh/team-desk/`）：

| 路径 | 用途 |
| --- | --- |
| state.v1.json | 文件名兼容保留；内部 version=6；使用人设预设后为 7 |
| state.v1.json.pre-v6.json | 升级前原始状态备份，不作为运行事实 |
| state.v1.json.lock | 持久锁文件；锁由内核绑定打开的 FD，不按过期时间抢占，不删除锁文件 |
| archives/<id>.json | 只读归档，与清单 SHA-256 核对 |
| sync-pending/<id>.json | 原生成功写入与协作记录之间的待补写记录 |
| preferences.v1.json | UI 偏好，沿用已有格式 |

快照使用临时文件、fsync、rename 和目录同步。共享新值、历史和通知共同提交。rename 后同步失败标为持久性不确定，不能当作未发生后重试新命令。

原生 inbox ID 为 `team-desk:<message.id>`。state=accepted 仅表示交给原生；native=queued/admitted/discarded 分别表示队列、原生日志已接纳、队列被丢弃。claimed 不能当 admitted。ack 是独立的接收方声明。

失败先核对原生队列和日志；确定未接受才重试，最多五次并退避。无法判断保持 uncertain。cancellation 保存撤回原因与 pending/removed/admitted/absent/unknown 状态；已经进入上下文不能撤销。暂停不取消正在执行的工具。

原生写入观察先保存独立待同步记录，再提交协作快照，完成才删除待同步记录；启动和定期检查补写。失败不会把成功文件写入改报为失败。磁盘整体不可写、进程在观察器记录前崩溃，仍可能留下不可还原的历史缺口，不能承诺跨系统恰好一次。

当前提供团队历史归档：只移出安全结束的消息、非当前共享历史和符合时间条件的变更；不确定或待执行消息保留。归档先落盘，再原子切换清单；中断最多留下未引用归档，不丢活动原件。查询可以读归档，旧发送键不会被释放为可重复执行。跨团队项目账本暂保留在活动状态，不自动归档。

保护上限为 12 成员、10000 条活动消息、每团队每分钟 60 条成员发布（包括 high/critical）、每账本 200 个当前共享键。阈值不等于实际吞吐保证；归档后活动消息可以继续增加。高负载需要结合健康信息和实际容量测试判断。

### 6.1 状态对象与返回记录

| 对象 | 主要字段 |
| --- | --- |
| State | version=6/7、revision（提交修订）、sequence（事件游标）、teams、messages、presets、events、projects、archives、archivedKeys |
| Team | id、anchor、title、cwd、epoch、paused、members、configuration、pending、shared、history、changes、subscriptions；布局 order/hidden/sizes/dock/sidebarOrder/graph 独立保存 |
| Member | sessionId、label、owned、active、slot、prompt、targets、operations、autoLink；owned 是生命周期归属，不是管理权限 |
| Message | id/key/teamId/epoch、sender/target、text/time/sequence、消息选项、state/native/ack、attempts/retryAt/expiresAt/error、cancellation；系统通知另含 syncKey/syncFrom/syncTo |
| SharedRevision | id/key/scope/kind/value/revision、previousRevision/supersedes、author/reason/evidence/time/sequence、source、可选 baseline |
| ChangeNotice | id/author/resource/version/summary/time/origin/sequence，可选 resourceId/projectId/beforeVersion/beforeHash/afterHash/diff/truncated/operation/evidence |
| SharedProject | id/name/root/teamIds、shared/history/changes；root 为确认过的本地目录 |
| ArchiveRef | id/time/sha256、messages/history/changes 数量、teamIds/projectIds |
| Health | writer、pausedTeams、queued、uncertain、oldestWaitMs、archiveCount、lastIssue；不代表模型任务完成 |

sequence 跨消息、共享值和资源记录递增，序号有空隙是正常现象。scope="team" 表示所在账本共享，其他 scope 为成员 sessionId；项目账本中的 team 代表已加入项目的团队共享。系统同步通知有单独来源标记，模型不能指定 system=true。

旧的部分校验返回通用错误；新增结构化错误包括 IDEMPOTENCY_CONFLICT、RATE_LIMIT、QUEUE_FULL、REVISION_CONFLICT、PROJECT_SCOPE、WRITER_BUSY、WRITER_LOCK_UNAVAILABLE、ARCHIVE_CORRUPT、OBSERVATION_SCOPE、INVALID_QUERY、REQUEST_SCOPE。retryable=true 只是可在条件恢复后重试，不允许换幂等键重复派工。具体错误说明同时保留。

## 7. Web 接口与配置操作

沿用 DSH 的连接／身份机制；Team Desk 不另设登录体系，也不改变部署的访问策略。以下接口属于受信任的用户界面，不提供模型自行改人设、绕过成员范围的替代通道。

| 接口 | 方法与返回 |
| --- | --- |
| /api/team-desk.state | GET，当前状态、preferences、hostProtocol、statuses、health |
| /api/team-desk.action | POST JSON 命令；失败 HTTP 400，error/code/retryable/details |
| /api/team-desk.export?teamId=... | GET，当前团队快照；省略 teamId 导出全部协作状态；归档内容另下载 |
| /api/team-desk.archive?id=... | GET，已登记归档内容并校验 SHA-256 |
| /api/team-desk.reference | GET，下载本文 Markdown |

action 通用字段为 action；团队操作通常还需 teamId。核心命令：

| action | 主要参数 |
| --- | --- |
| library-save | preset（第 2 节对象）；更新已有项需 expected=旧 revision |
| library-delete | presetId、revision |
| create | sessionId、title、autoLink（建议显式 false 再设置连接）；目录取原生工作区 |
| add | teamId、label；existing 可绑定已有会话；autoLink 可选 |
| team-apply | teamId、presetId、revision、bindings（槽位→sessionId；未绑定槽位会新建）、applyLayout、可选 requestId |
| team-configure | teamId、preset、bindings、expected=当前 contextRevision |
| team-start / switch-cancel | teamId；旧版 start 接口仅兼容启用状态，不再注入任务；新界面移除此入口 |
| pause | teamId、paused；恢复必须显式操作 |
| connection / scope / operation | connection: source/target/enabled；scope: sessionId/targets/operations；operation: sessionId/operation/enabled |
| member-prompt / rename / detach | prompt: sessionId/prompt；rename: title 和可选 sessionId；detach: sessionId |
| dissolve | teamId，保留原生历史及项目文件 |
| message-reconcile / message-cancel | teamId、messageId；无法确定的结果保留，不能盲目重发 |
| message-query | sessionId、options（对象，对应第 4 节查询） |
| shared-history | sessionId、key、可选 projectId、cursor |
| resource-changes | sessionId、可选 projectId、cursor |
| project-register | sessionId、name、root |
| archive | teamId、before（不晚于当前的毫秒时间）；UI 默认七天前 |
| sync-reconcile | 无，重新核对待补写的原生修改记录 |

展示命令仍保留：graph-arrange、graph-position（sessionId/x/y）；reorder（source/target/after）；dock（sessionId/target/zone）；dock-resize（path/ratio）；dock-restore（dock/hidden）；layout 或 view（layout/order/hidden/sizes）；preferences（change）。展示命令不改变消息方向和角色。

preferences.change 可更新 defaultLayout（columns/rows/grid/four-columns）、motion（system/reduced）、snapPreview（布尔，默认 true）、showOtherPreviews（布尔，默认 true）。不支持的字段拒绝保存。右侧栏只跟随当前活动会话，没有固定到其他会话的选项。

保存已有预设示例：

```json
{"action":"library-save","expected":1,"preset":{"id":"example-pair","revision":1,"name":"两成员协作","description":"","updatedAt":0,"entry":"main","layout":"columns","members":[{"key":"main","label":"主成员","prompt":"","targets":["peer"],"operations":["send","read","wait"]},{"key":"peer","label":"成员","prompt":"","targets":["main"],"operations":["send","read","wait"]}]}}
```

新建使用未占用 id 并省略 expected。返回服务端生成的新 revision，再以该版本调用 team-apply；bindings 为 `{槽位:已有 sessionId}`，未填写的槽位由原生会话服务创建。不能通过伪造 bindings 抢占别的团队成员。

布局树叶子为 `{id:sessionId}`，分支为 `{axis:"x"或"y",ratio,first,second}`。应用窗口布局和配置通信是不同操作。不要让模型为了“关闭一个窗口”解除团队或删除原生会话。

遗留 preset-prepare/preset-start 只用于旧工作查验数据兼容，新预设使用 library-save、team-apply，当前编辑使用 team-configure，不再要求设置页填任务目标。

## 8. 预设开发与调用示例

推荐编写顺序：读取第 2、3、4 节 → 选择稳定槽位和 entry → 编写允许范围及提示词 → 画出方向 → 添加必要的事件过滤与默认数据 → 在隔离团队保存和应用 → 验证允许与拒绝路径。

内置文件示例：

- `examples/presets/work-review.json`：工作与监督；主窗口工作，监督协助用户确认目标、结束与终止条件。
- `examples/presets/reverse-analysis.json`：统筹监督、静态分析、动态分析；主窗口统筹，成员可异步直接通信。
- `examples/presets/one-way-event.json`：A→B 严格单向、B 只向 C 报告指定紧急事件、C 可以联系 A。
- `examples/presets/parallel-analysis.json`：两个分析成员互传信息，并向协调入口汇总；没有工具锁或强制终止权限。

发布请求后再等待对应回应的伪代码：

```javascript
const published = JSON.parse(await team_send_message({
  target: peer, message: "请检查报告第 2 节，并回复具体问题或通过依据。",
  request_key: "review-report-42",
  options: JSON.stringify({kind:"request", allowReply:true, evidence:["reports/result.md"]})
}));
// 发布成功后可以继续自己的工作；需要回应时再等，不必每次工具调用后轮询。
const reply = JSON.parse(await team_wait({
  timeout_ms: 30000, options: JSON.stringify({requestId: published.id})
}));
// matched 只代表有对应回复；验收仍需看内容与证据。
```

这里的函数名是模型工具名称示意，具体 `run_code` 调用遵循 DSH 当前工具目录。单次回复需事先在对应方向配置 allowReply；若不允许回复，就不能套用该例。

改变共享约定时，先 read 获取最新 revision，set 填 expected 和理由；收到 REVISION_CONFLICT 后读 history 与当前值，理解同伴修改再决定。不要简单把 expected 改成最新数值后原样覆盖。

特殊状态可先用 `kind=event, code="work.blocked"` 或版本化共享值表达；本版不会自动转换业务状态、停止成员或授予任何角色新权限。

## 9. 生命周期、兼容与维护

原生宿主接入版本保持既有版本，不通过这次协作核心升级扩大侧栏补丁。当前 Soul、Capability、File Bridge 共存需要回归；其他未知插件是否兼容取决于其是否遵循原生会话与插槽契约。

插件停用时取消等待、停止派发，尝试撤回可验证属于 Team Desk 的未执行消息，范围包括主会话和绑定的既有会话；不清空用户或其他插件输入。只停止插件拥有的成员句柄，保留历史和归属数据。已经进入模型的消息不能撤回，未知结果会保留为待核对。

升级 1／2／3／4／5 结构时保存原始 pre-v6 备份，迁移最新共享值为历史起点。旧的丢失版本不能补造。旧数据迁移保守暂停；当前版本重启保留已保存的启用或手动暂停状态，布局和原生绑定继续保留；未知新结构拒绝覆盖。

降级需要匹配的插件包与状态备份，0.8.0 及更旧版本不应读取 version=6。重新升级先核对期间的数据变动；原生会话文件不随协作状态回滚而删除。归档、待补写记录与状态清单一起备份。

内部新增代码优先遵循已有模块职责，普通请求投递不得持全局状态链等待目标。更新错误和可选字段时同时修改本文、示例和测试；新增插件工具要验证普通会话不会被注入它。

### 设置界面与原生样式

团队设置使用原生设置工厂与导航行；按钮、菜单、单行输入、开关、SegmentedTabs、Tooltip、Toast 直接复用 DSH primitives。图形关系、分屏和表单网格由插件布局，颜色与圆角使用宿主主题变量。窗格恢复通知使用顶部 portal，不占聊天行高；静态说明通过延迟悬停、键盘聚焦或点击信息按钮显示。实际错误、冲突和运行状态保持可见。窄屏提供同一组页面菜单，不另存配置。完整实现及未完事项见随包 `docs/FEATURES-AND-STATUS.zh-CN.md`。

设置布局集中在 `client/editor-style.ts`，对话与拖拽布局位于 `client/style.ts`。`client/Select.tsx` 将标准选项数据交给原生 Menu/Button，复用菜单键盘操作、portal 和焦点返回。不要复制宿主私有 CSS 类，也不要再向对话样式追加设置页覆盖规则。响应断点与原生设置窗口一致：小于 768 像素使用页面菜单。

预设编辑器的名称、主成员、初始排布和唯一保存入口位于固定顶部；成员与关系、规则与变量分别编辑。成员标签与节点选择使用同一状态。模板中的属性修改只进入草稿，统一保存后生效；当前配置的名称、提示词、连线及权限也先进入草稿，经“保存并应用”统一生效；退出未保存编辑时提示。右侧属性分为提示词、人设与权限，窄屏可纵向滚动到全部控件。

## 10. 验证要求、边界与扩展

预设至少验证：成员标识唯一、目标存在、主动方向拒绝、回复例外、Critical 不扩大范围、缺目标时合理询问、停止／切换后旧消息不派发、不同人设与模型仍独立。

运行可靠性验证包括异步返回、慢目标隔离、特定请求等待、取消竞态、原生 inbox 核对、单写者锁、共享 CAS、决定历史、项目范围、差异、待同步补写、归档及升级降级。UI 验证保持原生布局、侧栏和窄屏操作。测试结果见随包 TESTING.md 与对应版本验收记录；计划要求不等于已通过。

本版提供可选工具实例占用与原生入口保护、显式任务认领交接及受限事件结构声明，见第 11–12 章；不提供任意条件表达式、自动转发、完整外部文件监听或跨主机容灾。普通共享文件的旧版本保护来自 DSH 原生工具，对任意 Shell／MCP 修改不作同等承诺。

项目历史支持显式归档，消息及共享记录查询仍在单机 JSON 结构上运行；实测容量不足时再迁移存储，不把 SQLite 或新 Agent 框架作为预设的依赖。

若开发更复杂的预设，优先组合现有单向条件、事件代码、请求关联、共享值和提示词。遇到这里明确缺少的能力，应先扩展插件契约并测试，不在预设中伪造不存在的接口。

## 11. 扩展事件、声明变量与任务协调（0.8）

本章及第 12 章是 0.8.0 的新增契约。状态升至 schema 5；0.7 及更旧插件拒绝加载新状态，升级前完整备份用于回退，不能只覆盖旧代码继续写新状态。会话仍使用原生 DSH，宿主协议未变。

### 事件定义

预设 `coordination.events` 每项包含 `code`、正整数 `version`、`label`、`description`、可选 `schema` 和 `defaults`。`defaults` 只允许 `priority`、`delivery`、`wakeup`、`ttlMs`，调用时明确的选项覆盖默认。消息可带 `payload`、`eventVersion`；缺省版本使用当前声明版本，有声明时校验 payload。声明非空时未声明代码拒绝。原有仅 `eventCodes` 的预设继续兼容。

```json
{
  "events": [{
    "code": "evidence.ready", "version": 1,
    "label": "证据就绪", "description": "分享可定位的发现",
    "schema": {
      "type": "object",
      "properties": {"path": {"type": "string", "minLength": 1}, "verified": {"type": "boolean"}},
      "required": ["path"], "additionalProperties": false
    },
    "defaults": {"priority": "high", "delivery": "next-step", "wakeup": false}
  }],
  "variables": {"attempts": {"schema": {"type": "integer", "minimum": 0}, "default": 2, "description": "建议尝试次数"}}
}
```

受支持 schema：`type` 为 object/array/string/number/integer/boolean/null；`enum`、`properties`、`required`、布尔 `additionalProperties`、`items`、`minimum/maximum`、`minLength/maxLength`、`minItems/maxItems`、`description`。对象默认拒绝未声明属性。限制声明嵌套 8 层、每对象 50 属性、枚举 50 项；payload 沿用 12,000 字符/12 层 JSON 上限。拒绝 `$ref`、正则、远程 schema、任意代码及未知字段。路径和成果引用用字符串字段表达，不触发文件读取或表达式执行。

`coordination.variables` 按键声明 schema/default/description。原有 `defaults` 优先于同名声明 default；值解析依次被团队/明确项目值和当前成员本地值覆盖。读取带 `source`（preset/team/member）与 `revision`。共享值写入及批量更新都验证已声明类型。项目必须明确传 `project_id`，同名项目键不会暗中合并。当前不自动将变量替换进提示词；模型读取结构化值后使用。

### team_protocol

| action | 参数 | 返回 |
|---|---|---|
| definitions | 无 | 当前预设的 coordination 声明 |
| variables | 可选 project_id | 值、来源、revision、可选 definition |
| preview | target、可选 options JSON | allowed、reason、解析后 options、epoch；不发消息 |
| publish | targets JSON 字符串数组、message、request_key、options JSON | 每个目标的一条持久化 Message |

一次 publish 1–11 个明确目标；在同一提交中冻结全体目标并验证权限。任何目标不合法时整次不发布，提交后各目标独立投递。重试必须使用相同 key、目标集合、正文和有效选项；目标次序无关。部分目标失败不会重发成功目标；查询仍按消息 ID/游标。没有自动广播、转发或“紧急特权”。

消息 `dependsOn` 为最多 8 个已存在消息 ID，必须属于当前发送者、当前 epoch、同一接收者。接收方原生上下文已纳入前置消息后才派发；未知状态等待，撤回/丢弃则取消依赖消息并记录 CAUSAL_FAILED。优先级不能越过显式因果前置；其他无依赖消息继续运行。只有已存在 ID 可作前置，不允许构建前向环。**admitted 仍不是业务任务完成**，业务结果需 reply/ack/事件表达。

### team_shared 增补

- `action: variables`：可选 `options.projectId`，同 team_protocol variables。
- `action: batch`：`value` 为 JSON 数组（1–20 项），每项 `key,value,expected,reason,kind?,local?`；`options` 提供公共 projectId/evidence。任一 CAS、schema 或容量失败则值、历史、通知全部不提交。
- Web `user-constraint`：teamId/key/value/expected/reason，创建标为 source=user、protected=true 的决定；模型 set/batch 不可覆盖。模型可另记建议或争议，以证据引用关联原决定。用户修改仍检查 expected。
- Web `archive` 现在可指定 projectId；显式加入项目后可跨归档读取 history/changes，保留最新值及完整替代链。不会把未结束投递及被它引用的前置项归档。

### team_task

所有动作通过原生团队工具调用，参数 `action,key?,expected?,options?`。`options` 是 JSON，支持 ttlMs、target、offerId、note、evidence。

| action | 行为 |
|---|---|
| list | 当前团队任务及版本/归属/交接状态 |
| claim | CAS 认领未占用或到期任务；默认 5 分钟，范围 1 秒至 1 天 |
| renew / release | 有效拥有者续期或释放，均校验 expected |
| offer | 有向通信范围内的目标，note 为交接摘要，可带 evidence；原成员保留拥有权 |
| accept | 指定接收者按 expected 与 offerId 接受；原租期内才有效 |
| cancel-offer | 原拥有者撤销待接受交接 |

没有自动任务消息：使用获准 route 传递 offerId/任务 key/版本与简短证据。任务表可不用；不会禁止原生成员自行工作，也不自动停止过期拥有者。每团队 200 个任务，每个任务保留最近 500 条协调记录；业务证据仍保存在项目文件及决定历史中。

## 12. 工具实例、控制授权、预算与维护（0.8）

### 原生工具入口适配

`src/adapter/resources.ts` 注册 DSH `tools/execute` 包装器；直接工具与 `run_code` 内的原生子调用经过同一入口。普通未配置工具立即调用 next，不改变权限、输出或人格。适配器等待完整原生 promise，不用 Promise.race 提前释放锁。状态提交由现有单写者管理，真实调用在提交队列之外运行。

在 **管理 → 共享工具实例** 添加实例，Web action `resource-configure` 参数：

```json
{
  "action":"resource-configure", "expected":0,
  "resource":{
    "id":"blender-main", "label":"Blender 主实例",
    "instance":"blender://localhost:9876", "mode":"guarded", "maxReaders":1,
    "bindings":[{"tool":"mcp__blender__execute_blender_code","mode":"write"}]
  }
}
```

不绑定 `run_code` 复合传输本身，应绑定它调用的具体实例工具。工具名必须是当前 DSH 暴露的准确名称，MCP 通常为 `mcp__服务器名__工具名`；不是服务端原始简称。可一实例绑定多个工具，但同一工具不能绑定两个实例。默认不自动推断 read。选择实际只读入口才允许并行读；write 与其他读写互斥，读并发上限 1–32。多个实例独立进行，不用全局执行锁。已有活动操作/租约时不能改写配置。

实例 `mode=advisory` 只记录自愿占用；`guarded` 还检查配置入口的每次调用（包括非团队会话）。保护仅限当前 DSH 进程：未登记入口、外部应用/进程、禁用插件后的访问不会受控。**generation 是本地审计序号，不能冒充后端 fencing token**。

### team_resource

参数 `action,resource?,options?`，options JSON 为 `mode(read/write),ttlMs,token`。

| action | 语义 |
|---|---|
| status | 实例、绑定、活动调用和占用；他人的租约令牌不会返回 |
| acquire | 有效团队成员占用，默认 write、60 秒；1 秒至 1 小时；返回 token 字段为租约 `id` |
| renew | 必须传自己的 token；已过期租约不能续期伪装仍有效 |
| release | 只有自己的 token 且无活动/未知操作才可释放 |

工具不要求模型先 acquire：无人工租约时，保护入口会为一次调用保存操作占用；多步一致性工作可显式 acquire。占用冲突返回 RESOURCE_BUSY，本次底层调用没有运行。相同成员的两次并发 write 也互斥。

调用正常结束移除操作占用。调用抛错、原生错误或取消后保留 uncertain，租约过期不能解除；重启将原 running 改为 uncertain。用户核对真实实例已完成/停止后，在页面填写依据，调用 `resource-resolve(resourceId,operationId,reason)`，解除该操作及对应成员租约，保留审计记录。无后端 fencing 的实例不自动抢锁；不要通过删除占用文件“恢复”。历史显示最近 500 条协调事件，原生工具执行细节仍在会话历史。

### 控制授权

用户 Web `control-grant(teamId,from,to,expiresAt)` 建立一次、最长 24 小时、当前 epoch 的 interrupt 授权；页面快捷授权为 1 小时。`control-revoke(teamId,grantId)` 撤销。授权不存入可迁移预设，编辑预设不能获得停止权限。

`team_control`：action=grants 只列当前发起者的授权；action=interrupt 需 target/grant_id/request_key/reason。发起前持久化意图并一次性消耗授权；重启或未知结果不自动再发停止请求。同 key 重试返回同记录。调用 DSH 原生 session cancel：accepted 为取消请求已接收，idle 为观察到原生空闲，uncertain 为无法确认；**idle 不证明外部程序停止**。紧急事件及“监督”名称没有额外权限。记录最多 1000 条、授权最多 200 项，失效授权可在 UI 撤销。

这是协作控制接口，不是针对有完整 Shell/HTTP 权限的模型建立独立安全沙箱；原生权限仍由 DSH 管理。

### 预算和积压

Web `budget(teamId,budget)`，budget=null 关闭；对象 `{mode:"warn"|"pause",dispatches?,wakeups?,durationMs?}` 从设置时重新计数。dispatches 是成员消息的原生投递尝试（重试也计入），wakeups 是带 wakeup 的尝试，系统同步通知不计。到上限仅提醒或暂停插件派发，待处理消息保留，用户/其他插件原生输入不受影响。设置页读取已保存的投递、唤醒和时间限额；留空表示该项不限，修改其他限额不移除已配置项。保存会从当前时间重新计数，取消预算或增加限额后可重新启用通信；不估算 Token 费用。

仍有每团队每分钟 60 条成员消息、10,000 条活动消息保护上限；增加单接收者 1,000 条 queued/dispatching/uncertain 上限。批量发布逐目标计数；达到上限返回 RATE_LIMIT/QUEUE_FULL/RECIPIENT_BACKLOG。不得删除不确定项腾空间。state.health 提供 per-recipient pending/causalWaiting、resourceUncertain、oldestWaitMs、同步缺口。

### 新增错误及恢复

| 错误 | 处理 |
|---|---|
| SCHEMA_INVALID / EVENT_UNDECLARED / EVENT_VERSION | 重读 definitions，修正声明/版本/数据后用新请求键发布 |
| CAUSAL_SCOPE / CAUSAL_FAILED | 核对同目标前置与当前 epoch；不要越过失败的前置 |
| RESOURCE_BUSY | 本次工具未执行；在有意义的检查点重试或读取占用，不忙轮询 |
| LEASE_STALE / RESOURCE_STATE | 重读实例状态；有未知操作由用户核对，不能仅续期或释放 |
| TASK_BUSY / TASK_OWNER / HANDOFF_STALE | 重读认领和版本，交接须由指定接收者接受 |
| CONTROL_DENIED | 没有对应用户授权，不靠提升消息优先级绕过 |
| USER_CONSTRAINT | 保留原用户约束，另记录争议或询问用户 |
| REVISION_CONFLICT / IDEMPOTENCY_CONFLICT | 重读当前记录，不能盲覆盖或更改重试内容 |

所有新增协调接口沿用原生会话与插件作用域；禁用时撤销模型工具、原生监听和页面，等待正在经过适配器的调用收尾；原生历史与人格数据不迁入插件。配置锁的实例不在公开包中默认启用。


## 13. 0.9 可靠性与维护契约

### 固定来源与资源身份

原生写入前保存诊断标记，观察到修改时固定 `ObservationOrigin {id,teamId,epoch,projectId?,observedAt}`。写入后的同步日志版本为 2。补记只进入原团队／项目；旧批次或已移出的作者只补历史，不向新任务注入通知。旧版没有来源的补偿文件、已删除原团队、未完成写入标记保留供核对，不能按当前成员归属猜测。

`team_shared report_change` 的 options 还支持 `operation: rename`、`previousResource`。原生路径解析为 canonicalPath；同一资料范围内路径别名关联同一资源，显式重命名保留身份，删除后重建增加 generation。输出 `identity:{id,generation}`。成员报告仍标注未核实；没有捕获到的外部重命名无法自动推断。跨项目需要明确报告双方资料范围。

### 有效变量与任务批次

普通变量按成员局部值 → 团队／指定项目值 → 预设值解析。保护的共享用户约束优先于局部值；不能新建同名局部覆盖，也不能在 batch 中绕过。`variables` 返回 `source`（member/team/preset）、`provenance`（member/user/migration/preset）、`protected`、`revision`。团队与不同项目仍为明确的不同资料范围。

认领带 epoch，交接带原发送者和 epoch；接受时重新检查双方当前成员资格、原方向和发送操作。更换配置的旧交接拒绝接受，旧历史保留，可以用当前 revision 重新认领。认领不等于工具锁，不会强制停止原生任务。

### 双游标检查点

```json
{"action":"checkpoint","options":"{\"messageCursor\":120,\"changeCursor\":92,\"epoch\":\"current-epoch\",\"projectId\":\"optional-project\"}"}
```

`team_shared checkpoint` 返回：
- `shared`：当前有效范围的值与最近修改摘要；
- `messages` 和 `changes`：各自的 cursor/hasMore；分别推进，不能混用；自动读取归档中的对应增量；
- `snapshot:{sequence,revision,throughSequence}`：开始读取与完成读取的水位；不是跨多个异步查询的隔离事务；
- `epoch`、`resyncRequired`：传入批次过期则重读配置与当前值。读取期间批次改变直接返回 STALE_EPOCH；
- `health`：限当前调用者可见的收发记录，不泄露其他团队收件人。

旧 options.cursor 仍作为消息游标。消息和修改每页最多 100 条；hasMore 时继续读取。归档缺失或损坏返回错误，不悄悄跳过。

### 模型错误和宿主操作

所有团队工具保持 DSH 原生 `isError=true` 语义。失败 content 的文本为 `Error: ` 后的 JSON 对象，原生 error.info.code 保留错误码。对象含 `error,code,retryable,details`；CAS 错误 details.currentRevision 供重新读取；不是成功返回的错误字符串。

路由拒绝保留 `ROUTE_DENIED`，并返回 `details.reason`、`details.field` 和 `details.hint`，分别指出拒绝条件、参数位置和处理建议。路由试算的 `details` 使用相同结构；缺少方向、消息类型、事件代码、优先级或一次性回复授权会分别说明。发布前拒绝不会保存消息或占用幂等键；仅当明确未发布时，才可修正参数后重试。已发布消息仍须以原参数、原幂等键查询或重试，不能通过修改参数重复派工。

常见 code：ROUTE_DENIED、TEAM_PAUSED、STALE_EPOCH、RECIPIENT_UNAVAILABLE、REVISION_CONFLICT、USER_CONSTRAINT、HANDOFF_STALE、RESOURCE_BUSY、HOST_OPERATION_PENDING、STORAGE_UNAVAILABLE、STORAGE_UNCERTAIN。后者 `details.committed=true` 表示快照已替换但目录同步失败：先查结果，不能换一个幂等键重做。

状态中的 `hostOperations` 保存创建、切换、启动和释放的意图及涉及会话。宿主调用在全局提交链之外执行；同团队结构变更暂时串行，其他团队继续发布。重启／失败后标记 uncertain，不自动新建或重复发指令。用户核对后调用 `host-operation-resolve`，新建但未绑定的受管会话作为停用成员恢复；待切换配置仍需取消后重新选绑定。解除团队重试只重试幂等的释放。

### 维护与恢复接口

| 接口 | 配置与行为 |
| --- | --- |
| `team_task get` | key 查询活动或归档任务完整历史与 revision；重新认领归档任务用返回的 revision |
| POST action `retention` | days 整数 0–3650；默认 30 天，每小时归档检查；0 关闭自动归档；全局生效 |
| POST action `archive` | teamId、before、可选 projectId；移出可安全归档的消息、旧决定、修改、结束任务、确定结果的控制与运行事件 |
| POST action `host-operation-resolve` | operationId、reason；仅可核对 uncertain 操作，不发送指令、不删除原生历史 |
| GET `/api/team-desk.sync-record?id=…` | 下载一条待恢复原始记录，只接受实际日志标识；不能读取任意路径 |
| POST action `sync-reconcile` | 重试有原始来源的补偿；缺失来源和未知写入结果仍留待核对 |

归档后任务 revision 和控制幂等键保留；不会因清空活动记录而再次执行同一控制请求。归档包含校验和及序号范围，增量查询跳过不相交范围。归档不删除原生对话、项目资料、人格或技能。活动上限、幂等索引大小仍是单机容量边界，不能据此宣称无限历史。

工具保护卸载最多等待当前调用 3 秒，仍未确认的操作保持 uncertain。即使之后旧调用返回，也不能把已停止插件的未知占用误报为已释放；重新启用后由用户核对实例。插件关闭期间不提供入口保护。

### 当前验证边界

单元、故障注入、原生 DSH、浏览器、真实模型和真实工具的执行结果分别记录在 0.9 验收文档。短程验收不代表多日可靠性或特定 Token 成本承诺。外部程序修改仍需显式报告；没有全盘监听、远端强制 fencing 或固定监督者。


### Harness 0.2.2-rc.2 接入

支持官方 rc.2 标签构建，宿主接入 revision 9、协议 1；状态继续使用 schema 6。新版通过原生持久化服务导出历史，原生窗口菜单使用 anchorPoint 定位；会话栏保留新版上下文菜单与权限查询。原生 AgentTeam 的工具名称与 Team Desk 工具不冲突，两个功能分别管理各自会话关系。运行时仅需随包安装辅助程序，构建时用 `node scripts/link-sdk.mjs <完整 SDK 目录> --replace` 链接同版本 Host 与 Client 接口。

原生 `fs-observation-policy` 在 rc.2 默认关闭。需要保留旧环境的过期写入保护时，应在部署的 profile patch 中显式设置 `id: fs-observation-policy`、`disabled: false`。这是原生文件策略配置；Team Desk 不替代文件工具。

### 原生界面语言

0.10.0 通过 DSH `ctx.locale` 与插槽 locale 标准席位提供界面 i18n。中英词典在构建时打包，缺失语言按 DSH 回退链处理。语言设置不改变协作协议、成员提示词、人格、用户数据或工具标识符。通用会话归属恢复界面具有独立词典生命周期，接入层修订为 9。

## 14. 原生 AgentTeam 与显示会话

外层成员是 Team Desk 的独立原生会话；每个成员可分别使用 DSH 原生 AgentTeam、任务板及子代理。内部树使用原生 `subagent`、`subagent_fork`、`send_message`、`wait_agent`、`team_task_*`。跨独立成员使用 Team Desk 定向通信；原生子代理不会自动成为外层成员。原生内部任务完成不会自动通过外层验收。

窗格叶子仍是外层成员 ID；浏览目标采用原生 `SessionTarget`，子代理必须包含 `{parentSessionId,childSessionId,mode}`。在原生目录打开子代理或点击祖先时，只替换当前窗格的目标。使用原生 SessionReference 保留、释放、恢复、草稿、权限、历史及只读输入规则；共用标题栏与侧栏跟随实际目标。“返回主会话”回到该窗格的外层成员。浏览地址存于浏览器，排版仍由团队状态保存。普通单会话及未处理的导航保持原生行为。

接入层 rc.2 revision 10 在原生 `uiWorkspace.openSession` 发布可取消事件 `dsh:native-session-open`，详情为 `{target: SessionTarget}`。只在团队面板选中、目标属于该成员原生目录时处理。没有处理者就执行原有导航；不替换原生服务，不使用 DOM 推断成员身份。rc.5 保持既有 revision 9 接入和外层功能，不提供新版嵌套入口。

### 14.1 原生执行者与必要工具

来源解析必须使用当前 live Agent 与 `subagents.rootOf(agent)`，并核对根仍是活动成员。不能依据目录、显示名称或模型传入 ID 猜测。记录同时保留 `memberSessionId`、`actorSessionId`、`rootSessionId`。子代理只贡献归属、显式项目及读取入口；不复制父成员的分工提示词、人格、私信或成员局部值。

在支持原生条件工具注册的宿主上，全局条件注册以下入口，继续受子代理原生 preset 的工具 allow/deny 限制；不以局部注册覆盖禁止规则：

| 入口 | 原生子代理可用操作 | 范围 |
| --- | --- | --- |
| `team_shared` | `read/projects/changes/history/set` | 所属成员已加入的团队或显式项目；read/history 仅团队共享值，set 必须 CAS，author 为实际子代理 |
| `team_reference` | 索引、章节、全文 | 本安装包的接口与预设文档 |
| `team_resource` | `status/acquire/renew/release/delegate/revoke-delegation/return-delegation` | 实际子代理自己的租约或第18章的显式限时委派；不隐式继承 |
| `team_git` | 本章及第 15 章的 Git 操作 | 所属外层成员授权的项目，cwd 与进程归实际子代理 |

`team_shared` 的对象响应保留原字段，并附加 `memberSessionId/actorSessionId`；项目列表仍为数组。子代理没有父成员的私信读取和外层控制接口，跨树消息先交给所属成员。子代理实际写入共享值仍经过保护约束、CAS、决定历史及通知；不会覆盖用户固定约束。它可以用自己的租约操作工具，父级占用会返回 `RESOURCE_BUSY`。可以完成、核对并释放父级占用后由子级获取，也可以按第18章把有效租约显式限时委派给准确子级；没有隐式租约转借。

### 14.2 原生文件事实与恢复

`write/edit/apply_patch` 在执行前保存 durable intent，包含原团队 epoch、实际 Agent、callId 和工具名称。若 intent 不能持久化，该次原生修改不启动。原生 fs 观察与工具 canonical mutation 结果一起确定变化；补丁中的新增、删除、移动、更新逐项记录，部分失败只记录确定发生的效果。预检发现的 absent、unknown 或 skipped 不作为已删除事实。

原生会话日志使用可忽略的 native-intent、native-mutation 和 native-mutation-batch 记录保存调用标记、有限事实及整批结束凭据。每次调用使用独立 origin ID；即使模型复用了 callId，也不会串用旧结果。全部已知事实在写团队记录前先刷入原生日志。缺少完整结束标记时，确定的效果可以补记，但剩余意图继续作为诊断。恢复只读取确切实际执行者和 callId 的日志，核对原 team/epoch/actor；不把当前文件状态当作过去执行证据。明确的原生无修改拒绝可以关闭 intent；旧记录没有调用标记时，仅接受日志中唯一同名 callId、匹配时间窗口且明确拒绝修改的结果，否则保留诊断；证据不足保留诊断，不盲目重试。后续事实仍留在原团队历史，不通知已更换 epoch 的新任务。

Git worktree 的文件记录包含项目与 `{repositoryId,checkoutRoot,branch}`。不同检出的路径不会被合并成同一文件身份。原生工具调用以外的修改不能仅按正在运行的 Agent 推断作者；Git 提交、合入等单独以 Git 事实同步。

## 15. 外层会话之间的 Git 协作

Git 协作直接用于 Team Desk 的独立成员 A、B；不要求创建原生子代理或使用 GitHub。A 可以创建任务 worktree 并提交，B 查验固定提交后整合。原生子代理也可在自己的 cwd 使用同一 Git 入口；独立查验按外层成员判断，同根的两个子代理不能充当彼此的独立验收者。

先通过 `team_shared project_register` 关联实际项目，使用返回的 project ID。工作区可包含多个项目；注册不会自动把整个工作区变成 Git 仓库。仓库身份使用 common Git directory 与显式 project ID，检出与项目根分别记录。普通原生 Git 命令始终可用，并遵守原生会话权限。

### 15.1 `team_git` 参数

顶层参数：`action:string`、`project_id:string`、`options?:string`，options 是 JSON 对象。调用者和外层归属来自实际执行上下文，不接受模型声明的 caller/actor。

| action | options | 行为 |
| --- | --- | --- |
| `status` | `{}` | 仓库、检出根目录 path、HEAD、分支、文件状态、已知共享检出、目标分支与进行中 Git 操作 |
| `state` | `{}` | 本团队 Git 记录、提案与归档索引 |
| `history` | `archiveId` | 读取本团队和项目的已校验归档 |
| `init` | `key, branch?` | 显式初始化项目，默认 main；不添加文件、不创建提交，已有仓库只读取状态 |
| `worktree` | `key, expectedHead, name?, from?` | 原生 `ctx.worktrees.create`；从固定提交创建并进入调用会话的任务目录 |
| `partial` | `paths[]` | 只读：返回 head、snapshot、files[].hunks（id/heading/patch）及不可选原因 |
| `commit-hunks` | `key, expectedHead, paths[], snapshot, hunks[], message, shared?` | 仅提交从当前服务端预览选出的差异块；不接受客户端补丁正文 |
| `commit` | `key, expectedHead, paths[], message, shared?` | 仅明确选择的项目文件；初始提交 expectedHead 为空字符串 |
| `propose` | `sourceSha, targetRef, expectedTarget, summary, evidence?[]` | 固定当前源提交与目标提交；targetRef 为完整本地分支引用 |
| `review` | `proposalId, expected, sourceSha, targetSha, outcome, note, evidence?[]` | expected 为提案 revision；outcome 为 comment/passed/changes_requested |
| `integrate` | `key, proposalId, expected, strategy, commits?[], requireReview?` | strategy 为 ff-only/merge/cherry-pick；拣选按显式完整 SHA 顺序执行 |
| `reconcile` | `operationId` | 按真实 Git 证据核对；不重复提交，选块提交可安全补齐尚未同步的索引 |

变更 key 在同一调用者和团队内保持稳定。参数相同的已完成操作返回已记录结果或完成状态；不同参数重用 key 返回 `GIT_IDEMPOTENCY_CONFLICT`。执行结果不确定或重启中的操作保留 uncertain，不能以新请求自动重做；选块请求明确在执行前被拒绝则记为 failed。expectedHead 及提案 SHA 使用完整对象 ID，支持 SHA-1/SHA-256。

初始化后需由用户或模型明确选择初始提交的文件。创建工作树需先有提交；未提交内容保留原检出。原生工作树服务负责目录、分支、cwd、生命周期和归档清理策略。未启用官方“变更请求与工作树”时，普通 Git 命令和共享目录协作仍可使用。

### 15.2 文件与索引

paths 限于显式项目在仓库中的子目录，拒绝越界和 `.git`；Git pathspec 使用字面值。存在多个已知调用者使用同一检出时，需要 `shared:true` 明确共同提交，也可各自建立任务 worktree。已知检出记录不等于发现了所有外部编辑者。

选中文件已有用户暂存内容时拒绝自动处理。新文件仅对选择范围建立 intent-to-add，再交给原生 `git commit --only`；无关暂存内容保留。执行前保存操作意图，提交消息带 `Team-Desk-Operation` 标记便于恢复。失败时保留实际索引和文件状态供核对；不自动 stash/reset/clean，不清理用户改动。

### 15.3 查验与整合

提案固定 sourceSha、源分支、targetRef 和 targetSha。源分支或目标分支变化后，旧查验不能继续使用，需要更新提案。查验记录保留证据与历史；最近一次非 comment 的独立成员结论必须是 passed，才能满足需要查验的策略。模型可要求更严格的查验，只有用户界面可降低项目策略。

整合要求调用会话在目标分支、目标 HEAD 与提案一致、检出干净且没有 merge/rebase/cherry-pick 等进行中状态。仅快进、合并提交、拣选均调用原生 Git；拣选需明确提交顺序与项目范围。冲突保留真实 Git 冲突，模型用原生工具检查并解决或中止，不能把存在冲突标为已完成。外部原生 Git 命令可绕过插件调度，插件不宣称对其提供全局事务锁。

Git 事实通过持久化 outbox 进入团队非唤醒、next-step 通知，保存提交、查验和恢复依据；通知不分配任务、不强行打断，不把旧 epoch 的事实投递到新任务。Git 执行者保留实际 Agent，独立查验按外层成员身份计算。

### 15.4 HTTP、界面与恢复

- `GET /api/team-desk.git?teamId=...`：Git 状态、可用能力与记录。
- `POST /api/team-desk.git-action`：`{sessionId,projectId,action,options}`；options 为对象。UI sessionId 选择实际执行会话。
- `archive`：用户归档操作，options `{before: timestamp}`；已完成操作、已整合提案和已投递事实移入带摘要校验的归档，未决操作保留。重试键继续索引原结果。
- `GET /api/team-desk.git-archive?id=...`：下载匹配 ID 的校验后归档。
- `configure`：用户管理操作，options `{expected: gitStateRevision,requireReview:boolean}`。
- `resolve`：用户核对操作，options `{operationId,expectedHead,reason}`；先通过原生 Git 解决或中止，再核对实际 HEAD 与无进行中操作。只记录人工处理，不执行回滚，不自动通过提案。
- `GET /api/team-desk.export?teamId=...`：原团队记录连同本团队 Git 快照一起导出。

团队编辑窗口的“项目与 Git”集中关联项目、选择执行会话、创建工作树、提交文件、固定成果、查验、整合和核对。“查看原生差异”复用官方 Forge 本地差异面板；该入口打开会话的原生差异视图，提案卡片的“比较准确提交”则使用保存的目标/源完整 SHA，通过原生 Git 读取、原生 CodeBlock 显示；两个入口分别用于本地工作差异和提案提交差异。

## 16. 数据、兼容与生命周期边界

未使用人设预设的团队状态保留 schema 6；首次保存或应用包含 `soul` 的配置时升至 schema 7。managed protocol 仍为 1。Git 数据单独保存在 `team-desk/git.v1.json`（schema 2），包含仓库/检出绑定、固定提案、查验、操作意图与事实 outbox，并使用独立单写者锁。文件不存在时创建空 Git 状态；旧的 schema 1 在原文件旁保存字节不变的备份后迁移，已有提交与历史保留。旧协议的查验作为历史依据保留，未整合提案需重新核对精确 SHA 后才能满足新版独立查验策略；已完成整合不重做。不迁移或替换会话、人格、旧预设、旧队列或原项目文件。不支持的新 Git schema 或损坏记录使 Git 入口不可用，原文件保留，外层团队仍可加载。

停用/卸载撤销本插件的工具、事件和显示接入；Git 进程使用原生 subprocess、原生 sandbox policy 与生命周期取消信号，停止后排空持久化写入。未知副作用保留诊断；插件不删除仓库、分支、worktree、提交和未提交修改。原生工作树是否在会话归档时清理由官方 retainOnArchive 策略控制，应在开始任务前确认。

重装恢复既有团队与 Git 记录。降级到旧插件后，新 Git 文件仍保留；旧版本没有 Git 管理功能，不应假装已处理新意图。恢复宿主接入必须使用匹配 manifest 的原文件摘要，不能覆盖其他插件改过的宿主文件。rc.2 的会话、子代理、工作目录和 subprocess/sandbox 接口是本章新增能力的运行条件；旧版缺少的服务不使用私有替代实现。

### 16.1 模块与预设入口

`domain` 管理通信、共享值、决定历史和资源占用；`domain/git` 独立保存仓库、提案、查验及 Git 操作意图。`adapter/lineage` 识别原生实际执行者，`native-context` 提供有条件的共享入口，`changes/native-mutations/native-recovery` 将原生文件事实与可恢复凭据接到原有修改记录。`git-host` 复用宿主工作树、进程与沙箱，`git-actions` 在模型工具和 HTTP 入口之间共用参数解析。`client/native-panes` 仅管理原生展示地址，不创建第二套会话数据。

预设示例位于 `examples/presets`。`free-collaboration.json` 不注入职责；`parallel-git.json` 展示外层会话直接使用 Git；`native-team-bridge.json` 展示原生内部团队与外层成员协作。预设只提供协作提示与方向，不替用户授予中断权限，也不绕过原生工具限制。缺少目标和完成条件时在对话中询问。


## 17. 原生任务、成果、状态与用量桥接

`domain/connections.ts` 管理显式引用、逐条 CAS 历史和实际会话的子代理默认值；`adapter/connections.ts` 读取原生 SessionQuery、后代目录、任务投影、模型和用量；`adapter/connection-tools.ts` 仅提供调用原生执行管线的便利入口。它们不拥有第二套原生任务或执行循环。

### 原生与外层任务

`team_native` 参数为 `action` 和可选 JSON 字符串 `options`。只对活动团队的根或经原生目录验证的后代提供；普通会话不注入。支持 `status`、`tasks`、`usage`、`defaults`、`link-task`。

`status/tasks/usage` 返回同一时点附近的原生读取视图：`sessions`（实际 ID、外层 member、parent、mode、status、cwd、模型、preset、原生任务投影）、`tasks`、`overlaps`、`records`、`usage`、`diagnostics`、`truncated`。各根任务仍由 `team_task_*` 管理；依赖、claim、release、complete、修订和关闭模式的原生限制保持有效。原生内部 `send_message` 不等同外层通信；消息不授予任务、中断或合并权限。

`link-task` options：`key, member?, taskId, taskRevision, expected`，可选 `taskKey, projectId, proposalId, evidence, active`。member 为当前团队内的原生任务根；默认当前实际执行者所属外层根。taskRevision 必须等于读取到的原生任务修订。taskKey 引用已存在的外层认领；proposalId 引用本团队明确项目的 Git 提案。保存提案当时的完整 sourceSha、targetSha 和任务修订，不复制原生任务。更新和解除关联均保留历史；`active:false` 解除，不能删除历史。界面标记任务／提案在引用后是否变化，不能把任务 completed 当作独立验收通过。记录上限会明确拒绝写入，不静默裁剪决定依据。

### 设置与原生委派

通过 `team_delegate` 传入稳定且唯一的 `name`、简短的 `description` 和任务 `prompt`。`tool` 默认使用 `subagent` 新建子代理，也可选 `subagent_fork` 继承历史。可选 `options` 是 JSON 字符串，字段必须由当前原生工具声明。0.4.1-alpha.1 的标准和 PTC 预设不接受 `cwd`，仅在原生工具提供可选预设时才能传 `agent_preset`。

新子代理按以下顺序选择模型。

1. 显式选择需成对传入 `provider` 和 `model`，可同时指定 `reasoning_effort`。只传其中一项会触发原生参数错误。显式选择未指定推理强度时使用该模型的默认强度。
2. 未显式选择时，`team_delegate` 使用实际调用会话单独保存的子代理选项。父会话保存的选项不会自动传给后代。
3. 选项留空时由 DSH 决定。标准和 PTC 的新建工具优先使用宿主配置的子代理默认模型，未配置时继承父模型。分叉不套用这里保存的新建默认值。直接使用原生工具遵循 DSH 自身配置。

每次委派都在当前实际 Agent 的原生工具集合中查找定义，经 `ToolExecutionPipeline` 执行。工具限制、审批、取消、预设授权和并发上限由 DSH 执行。原生运行时发布子代理身份后才提供限定的协作工具。任务结果不确定时，先核对原生目录和稳定名称再决定是否重试。

普通会话通过 `SessionController.selectModel` 和 `AgentPresetRegistry.select` 保存。原生模型选择也会尝试更新全局默认模型。会话开始后的预设锁定由 DSH 执行。子代理当前模型和预设只读，使用普通会话接口改动会返回 `NATIVE_SUBAGENT_OPTIONS`。可通过 `native-state` 的 `ordinaryControls` 判断。

全局子代理配置使用 DSH 原生设置。0.4.1-alpha.1 会在每次调用时读取授权，现有会话同样受新设置约束。关闭子代理模型选择时仅能显式指定当前父模型，未显式指定时仍由宿主默认配置决定。会话级默认项采用版本校验，保存和执行都受原生授权限制。仅在保存了非空选项时，协作上下文才附带这些选项和委派提示。

### 用量与文件提醒

原生不可变 SessionQuery cut 与后代目录是读取来源。根和非 fork 会话复用 `sessionStats` 的步骤／耗时投影；fork 只折叠 inheritedEventCount 之后的实际事件。usage 包含 retry attempt 和最终响应的已报告用量；流中累计 usage 仅取最后一条。按实际 Session 去重后汇总外层成员及团队，不能重复加父汇总、fork 前缀、cache 或 reasoning。缺失用量保持 unknown；totalTokens 缺失时也保留未知，不按 input/output/cache 猜总量；不估算费用。中断或离线诊断、外部 one-shot 无本地日志和 2048 行截断都明确显示不完整。读取不会唤醒模型。

文件范围取原生 in_progress 任务的 writeScopes，结合任务拥有者的实际 cwd 比较同一检出的路径边界；不同 worktree 不按相对文件名误合并。它是计划提醒，不能代替原生先读／旧版本拒绝、真实修改同步、Git 冲突处理或工具锁；不推断 symlink、glob 或外部程序的全局锁。

### HTTP 与持久化

- `GET /api/team-desk.native-state?teamId=...`：上面的原生读取视图。
- `GET /api/team-desk.native-options`：原生模型目录与 preset 名册。
- `POST /api/team-desk.native-action`：`{sessionId,actorSessionId?,action,options}`；sessionId 为所属团队根，actorSessionId 必须为同团队活动根或已验证可继续后代。action 为读取动作、link-task、save-defaults、session-option 或 lease。
- `save-defaults` options 为 `{expected,options:{provider?,model?,reasoningEffort?,agentPreset?}}`，仅用户入口；模型工具不能编辑授权默认值。
- `session-option` options 为 `{action:"model",provider,model,reasoningEffort?}` 或 `{action:"preset",preset}`，调用原生控制器。
- 全量导出增加 `connections`；带 teamId 时仅导出该团队及已验证实际会话的引用和默认值。

`team-desk/connections.v1.json` 格式 version 1，独立单写者锁、原子快照和 CAS。原生会话、团队任务、模型配置不复制成另一份权威。未来格式／损坏文件保留原文并关闭新写入，不影响已加载的旧协作与 Git 功能。停用撤销便利工具和 UI，重装读取引用；旧插件不删除独立 connections 文件。导出和备份应包含该文件。

### 执行模式与可见能力

Team Desk 不注册或替换 bash、read、write、edit、run_code、subagent 等官方名称。team_task 是外层协作认领，原生 team_task_create/list/update 仍是内部任务板，两者语义与名称分别保留。

标准、Minimal 与 Cordis 使用其原生执行器和工具目录；PTC 使用原生 run_code 和生成的 tools.team_* SDK。PTC 直接调用非 run_code 名称会按原生规则拒绝；不能为解决这个拒绝而同时暴露另一套直接入口。调用的原生模型权限、guard、取消、并发调度与子调用结果继续由同一原生管线处理。

team_delegate 仅在实际 Agent 可见原生 subagent 或 subagent_fork，且宿主具备公开批调用能力时参与工具集合；Minimal 或显式限制移除这些原生工具时，便利入口与保存默认值的调用提示一起隐藏，配置数据保留。子代理创建／恢复／继续始终由原生路由负责，冷子代理不会为了读取状态而恢复为普通会话。

协作范围、共享值、变化与默认值提示通过原生 systemPrompt.context 形成动态 user-role 快照，不逐次注册工具或把变化的状态塞进 system section。工具定义在同一能力集合内保持稳定；改变 preset、权限或原生团队模式可按原生机制改变工具集合。此设计不承诺零额外上下文或固定服务商缓存命中率。

## 18. 显式工具租约委派

继续使用 `team_resource`：status、acquire、renew、release，以及新增 delegate、revoke-delegation、return-delegation。resource 是已配置的准确实例 ID；options 为 JSON。

- delegate：`{token,target,ttlMs?}`，token 必须属于实际调用者的有效租约。target 是同一活动团队的准确根或可继续原生后代，跨外层成员需已有允许方向；不能仅凭协作名称或子代理自报 ID 授权。委派最长不超过父租约，1 秒至 1 小时，一次一个接收者；存在运行／未知操作时不能改派。
- revoke-delegation：`{token,delegationId}`，拥有者撤回准确授权。
- return-delegation：`{delegationId}`，准确接收者归还，不需要获知父租约 token。

委派保留 teamId、epoch、grantorMember、target 实际 Session 和所属 member。每次工具进入时校验真实执行者、有效期、当前团队方向和 epoch，不能从父子关系自动继承。read 不提升为 write。拥有者在有效委派期间不能与接收者抢用，包括两个调用之间。接收者仍经过现有原生工具权限与登记的 guard；无单独的隐式系统角色。

工具操作保留实际 owner、leaseId 与 delegationId。归还、撤回、到期和成员切换只阻止后续借用，不取消后端操作，不把 unknown 当完成；仍有 operation 时父租约也保留占用。用户核对真实实例后才能解除未知状态。非拥有者的 status 同时遮蔽 lease token 和 operation 中的 leaseId。

租约不是外部 fencing：未登记的原生工具、其他进程或直接访问后端仍不受本插件保护。停用保留现有未知操作恢复机制。降级后的旧插件不能发起委派；需要先暂停协作并收束委派和运行操作，不能把版本回退当作授权撤回。


## 19. 固定提交比较、工作树留存与 LFS

沿用 `team_git`，没有增加同名官方工具。模型的 `options` 为 JSON 字符串；HTTP `/api/team-desk.git-action` 的 `options` 为对象，继续校验实际执行者、团队和项目范围。

| action | options | 结果 |
| --- | --- | --- |
| `compare` | `{proposalId, expected}`，expected 为提案 revision | `{proposalId,revision,sourceSha,targetSha,path,projectPrefix,patch}` |
| `lfs` | `{}` | `{basis:"index",path,files,scanned,omitted,complete,readLimitBytes}` |

`compare` 比较提案保存的 `targetSha` → `sourceSha` 两个提交树，限制在关联项目目录。不是 merge-base 三点比较，也不是当前 HEAD/暂存区差异。分支继续提交、工作区未提交内容均不改变本次结果。使用原生 subprocess/Git 权限与取消机制，不执行外部 diff、textconv 或替换引用；不暂存、切换、拉取或提交。缺失对象明确失败；提案 revision 变化返回 `GIT_COMPARE_STALE`。超过 2 MiB 返回 `GIT_COMPARE_LIMIT`，可用原生 Git 按返回/保存的完整 SHA 分段检查。二进制修改显示 Git 的二进制摘要，不展示实体内容。查看比较不等于通过查验，独立查验与预期 HEAD 保护保持有效。

“原生工作树归档留存”通过 DSH ConfigForm 的 `worktree.retainOnArchive` 读取和修改同一原生配置，带 revision 并发检查。它作用于整个当前 profile，非某个团队的私有开关。开启后归档原生会话保留工作树；关闭后由原生服务判断是否清理干净、未被其他会话引用的工作树。团队记录归档不删除 Git 目录。宿主未提供该 ConfigForm 时显示不可用，不另存一份假设置。

`lfs` 读取当前索引中的正常 stage-0 文件，识别 LFS v1 SHA-256 指针，再通过当前会话的原生文件服务检查本地路径。无需安装 git-lfs，也不下载、执行 smudge/clean 或改变索引。

| files[].state | 含义 |
| --- | --- |
| `pointer` | 本地仍是与索引相同的指针 |
| `materialized` | 实体大小与 SHA-256 都匹配指针 |
| `modified` | 实体或本地指针与索引记录不一致 |
| `missing` | 本地文件不存在 |
| `unsafe` | 符号链接、非普通文件或越出目录 |
| `unchecked` | 读取能力、大小/总量上限或读取期间变化使核验未完成 |

每次最多扫描 1000 个索引文件、展示 100 个指针；实体每文件最多读取 8 MiB，总计 64 MiB。较大实体明确标为未核验。`complete` 只表示扫描枚举没有遗漏，不代表每个实体都已核验；以各文件的 state 为准。冲突 stage、未追踪文件、远端可下载性及 LFS 锁服务器不在该检查范围。缺少 Git LFS 过滤器导致普通 status 失败时仍可独立执行 LFS 检查。

## 20. 可选 Soul Desk 人设预设

Team Desk 0.14.0 与 Soul Desk 0.4.2-local.1 的 `privateSoulBridge` protocol 1 联动；会话绑定仍由 Soul 的原数据库、规则解析和注入流程负责。缺少或停用 Soul 时不显示人设控件，预设仍可保存/应用；以后重新启用不会追补覆盖已有会话。Soul 全局开关继续有效，应用预设不会擅自开启人格注入。

每个预设成员可包含：

```json
{
  "key": "work",
  "label": "工作",
  "prompt": "结合已有信息处理任务；缺少目标时询问用户。",
  "targets": ["review"],
  "operations": ["send", "read", "wait"],
  "soul": {
    "persona": {"mode":"persona","personaId":"existing-persona-id"},
    "children": {"mode":"parent"}
  }
}
```

`persona` 支持 `persona/none/follow`，`children` 另支持 `parent`。`personaId` 使用现有 Soul 库中的 ID。未填写字段表示不改动对应规则；界面的“不指定，沿用灵魂规则”会省略字段。API 显式 `follow` 则把已有会话覆盖还原为跟随原规则。`none` 是明确不使用人设，不能与未指定混淆。

应用时先校验所引用人设，再正常创建原生成员，最后原子提交本批会话规则；明确选择优先于全局、工作区及被覆盖的旧会话选择。未指定继续走原有规则。应用成功即整体生效，创建和保存本身不发送模型请求。当前配置的独立编辑不重放未改变的人设规则；即使成员在保存期间开始运行，待处理编辑也保留此语义。待配置中的 `modified=true` 标明当前编辑，重启仍要求用户核对，不自动恢复执行。缺失人设或并发修改被拒绝，不猜测名称或换用其他角色。跨插件不是分布式事务；若宿主操作之后失败，保留待核对记录及已创建会话，禁止盲目重放。

之后可在“当前团队”的成员节点编辑人设预设，经统一“保存并应用”提交；Soul 原生会话菜单仍可单独修改本会话及子代理规则，两边使用同一份存档。仅修改团队名称、提示词或连线，不重置未变的人设声明；再次明确应用预设则重用该预设的选择。编辑库中预设不立即改变已创建团队。“另存为预设”保存团队配置中声明的规则；会话菜单的临时改动若需复用，应在预设节点中明确设置。

子代理规则只作用于之后创建的原生子代理；已创建子代理保留派生时的决定，并能单独修改。`parent` 在派出时解析派出者的人设，不是持续跟随；后续层级沿用 Soul 原生规则，不扩大 Team Desk 的消息或资源权限。fork 仍会继承原生历史，关闭以后的人格注入不清除历史。

宿主服务使用 `prepare([{sessionId,rules}])` → 不透明 token → `apply(token)`；每批最多 12 个不重复会话。准备阶段记录被修改字段的原值，提交时重新验证字段和值及人设是否存在；整个批次原子保存，其他字段保留。此服务不向模型注册改人设工具，也不复制人格文本或记忆。前端读取 compact 元数据；配置编辑的人设引用随团队配置批量提交，独立会话人设菜单仍调用 Soul 原有 `rule-set` 接口。

首次保存包含人设规则的预设/团队配置时，核心状态保存 `state.v1.json.pre-v7.json` 并升级为 schema 7。0.13 及更旧插件拒绝加载 schema 7，避免静默丢失新字段；原生会话及 Soul 数据不随之删除。重新安装 0.14 可恢复；回退旧版须保留新数据并使用升级前备份，不能只改版本号。未使用人设规则的旧状态继续是 schema 6。

## 21. Git 差异块选择与预设入口（0.15）

在“项目与 Git → 阶段提交”切换“差异块”，选择文件、读取差异、勾选差异块并填写提交说明。代码差异采用原生 CodeBlock，按钮与切换栏采用原生 UI primitives；说明使用延迟提示。

模型调用 `team_git`，先 `action=partial`，`options={"paths":["src/example.ts"]}`，再将原样返回的 `head`、`snapshot` 和选中的 hunk `id` 传给 `action=commit-hunks`：

```json
{"key":"stage-one","expectedHead":"<preview.head>","paths":["src/example.ts"],"snapshot":"<preview.snapshot>","hunks":["<selected-hunk-id>"],"message":"Implement selected change","shared":false}
```

preview 按实际调用者、团队、项目、目录、HEAD、分支与所选文件完整差异固定快照。已有普通文本的未暂存修改支持选块，最多 200 个路径、1000 个差异块、512 KiB 预览。新文件、删除、二进制、LFS、符号链接、子模块、权限位变动和所选文件已有暂存修改不提供选块；仍可使用原生 Git 处理。预览需要 read，提交和恢复需要 send；同一 Git 范围、路径校验、共享目录共同提交确认与原有操作幂等规则仍生效。

提交从固定 HEAD 创建临时索引，使用原生 `git apply --cached` 写入所选块，再通过原生 `git commit` 执行，保留用户的钩子和签名配置。检查真实提交的 parent/tree，确认无额外修改后，仅把选中的块同步到真实索引；不改工作区文件，不自动 reset/stash/clean，其他暂存文件保留。临时索引在结束时经原生文件服务清理。提交期间若钩子修改内容、选中文件被他人暂存或 HEAD 移动，会保留真实结果并标记待核对。原生钩子自身的副作用不属于插件可回滚范围。

`GIT_PARTIAL_STALE` 表示预览过期，重新读取后使用新的操作键；相同键保持相同请求。`GIT_PARTIAL_LIMIT` 表示减少所选文件。`GIT_PARTIAL_INDEX_PENDING` 表示提交存在但真实索引需核对。已写入操作的 partialPatch/partialPaths/partialTree 用于 `reconcile` 验证，不会把结果丢失误当成尚未提交；有并发改动时拒绝覆盖。新增 action 使用 Git schema 2 的严格白名单；0.14.x 不能读取含 commit-hunks 的 Git 记录，降级应先备份并使用升级前 Git 记录，不可把未知操作静默丢弃。

默认预设不包含 Soul 人设引用，因此成员与子代理继续遵循 Soul 原有规则。用户可在预设编辑器分别设置成员和子代理人设，创建时覆盖相应项；以后仍能在当前成员中修改。没有安装 Soul 时保持原生会话行为。库预设与已应用的团队快照分开；删除或编辑库中的定义不会改写正在使用它的其他团队。

### 默认预设的启动与结束

目标、验收条件或允许范围不明时，先提问；用户尚未想清楚时给出具体方案供确认。澄清阶段不派工或运行测试、样本，咨询同伴时明确标注尚未授权执行。工作目录中的规格用于形成建议，不能替代用户对本轮任务的确认。确认后按既有范围执行，监督依据实际证据退回或通过；达到完成条件后结束循环。未授权的账号、费用、联网或范围扩展应暂停并询问。上述行为由可编辑的预设提示词表达，通信权限和 DSH 原生工具权限继续独立生效。

默认预设由主窗口记录本轮完成/暂停状态，使用高优先级、下一步投递、不唤醒的通知结束成员工作；旧请求和迟到回执不会被视作新的用户授权。它在原生安全检查点生效，不强制取消正在执行的工具。恢复协作仍需要用户的新指令。

## 22. 首页团队入口与窗格选中状态

rc.2 接入层 revision 11 在空白原生会话的顶部右侧提供 `conversation.session.header.home.utilities`，为 `list / session` 槽位。普通会话继续使用 `conversation.session.header.utilities`；团队共享顶部栏只显示当前成员的入口。两者使用同一个团队按钮、原生 Button、Tooltip 与主题变量。首页当前会话不存在时先按 DSH 原生流程选择工作区。

入口仅打开当前会话的团队编辑器。确认创建时才建立团队；不创建替代主会话，不发送模型消息，不修改草稿、模型或 Soul Desk 规则。已有团队直接进入编辑。

选中条依据实际显示的窗格数量，而非团队成员总数。仅一个窗格或最大化时不绘制选中条；多窗格时只标出选中的窗格。此规则不修改持久化布局。rc.5 沿用 revision 9 的既有入口，不提供这个 rc.2 首页槽位。
