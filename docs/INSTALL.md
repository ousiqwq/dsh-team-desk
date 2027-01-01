# 安装、核验和回退

本包只支持官方 npm 发行的 DSH 0.4.1-alpha.1，使用 Node 26.13.1。建议先在隔离实例验证。命令中的 HOST 指含 node_modules 的独立停机副本。从源码运行时先执行以下步骤，已解包的发行文件可直接使用适配器。

```sh
npm ci
npm run typecheck
npm test
npm run build
npm pack
```

## 迁移前

1. 在副本内保存同一时间点的整套宿主、Web profile、会话、附件、工作区和环境记录、team-desk、team-title-sources、旧标题清单及存在时的 managed-sessions。浏览器本地布局与偏好需单独保留。不要让两个实例共用数据目录。
2. 先检查版本和文件摘要。只支持已知的官方原件或本包完整适配的文件。未知改动或符号链接会中止本次操作。检查返回 0 表示已符合要求，2 表示有待适配文件，1 表示失败。
3. 若历史标题引用过团队派单，在可信的停机备份上生成摘要清单。只读扫描仅接受明确给出的 sessions 备份目录，输出文件必须尚不存在。也可直接使用以前保存的 version 1 字段 entries 摘要清单。不要把任意来源的清单加入读取器。

```sh
node scripts/adapt-host.mjs "$HOST" --check
node scripts/adapt-host.mjs --inventory "$BACKUP/sessions" "$OUT/citations.json"
node scripts/adapt-host.mjs "$HOST" --apply "$OUT/citations.json"
node scripts/adapt-host.mjs "$HOST" --check
```

新建空实例可以省去清单生成与 --apply 后的清单参数。适配器在内存中预检全部文件，逐一原子替换，失败时尝试按反序撤回已完成的修改。请保存检查输出。九项为会话标题栏、预设、附件、右栏、工作区界面、工作区服务、会话历史读取、标题服务和 Auto 只读分类。另核对原生 agent-loop，不改动其实现。

仅在目标实例的 Web profile 中通过原生本地插件安装入口安装 dsh-plugin-team-desk-0.16.0-isolated.6.tgz。启动后核实四窗焦点、草稿、单窗附件、旧历史、团队归档和恢复。高级模式开关由用户在宿主设置中控制。

## 分项撤回

停止隔离实例后，按需要选择以下方式。

- 保留团队功能并完全恢复官方审核器时执行前两行。只读分类在原生 safeCalls 设置开启且同一响应全部符合限定时才可命中。此选项也可用于比较审核次数。
- 停用插件后只保留历史读取能力时执行第三行。保留旧会话所需的 team-title-sources 和摘要清单。
- 完全还原官方文件时执行第四行。依赖团队标题读取的旧会话可能无法在纯官方读取器中打开。需要回到旧宿主时，应整套恢复同一时间点的旧宿主、插件、数据和浏览器资料。

```sh
node scripts/adapt-host.mjs "$HOST" --native-auto
node scripts/adapt-host.mjs "$HOST" --check-native-auto
node scripts/adapt-host.mjs "$HOST" --reader-only
node scripts/adapt-host.mjs "$HOST" --restore
```

重新启用九项适配时执行 --apply，再用 --check 核对。若有旧标题清单，适配器会将已验证格式的摘要保存在 HOST/.team-desk-title-citations.json。命令不会替换用户的会话日志。卸载插件或撤回宿主适配前，应先停下正在执行的任务，避免对仍绑定的团队单独删除成员。
