# 实现与修改指南

本文面向要改代码的人／AI。先用一页看懂数据流，再按功能定位文件。安装与使用见
[INSTALL.md](INSTALL.md)，新适配器的接口见 [EXTENDING.md](EXTENDING.md)。

## 1. 总览

```
 DSH host plugin ───┐                                      ┌─> PowerToys Dock band
 (Event + projections)│                                      │   (one dynamic ListItem)
                    ├─> %LOCALAPPDATA%\AgentStatusDock\ ────┤
 Claude Code hooks ─┘      providers\<id>.json (v1)          └─> AgentDetailPage
 future adapters ───┘      selection.json                         (details + provider picker)
```

没有常驻 HTTP 服务或 RPC。所有跨进程通信是**当前用户本地目录里的 JSON 文件**：
适配器写 `providers/<provider-id>.json`；扩展每 750ms 读取一次。UI 在详情页写
`selection.json`。这样任何语言、任何进程都能做适配器，扩展不需要为每个工具改代码。

快照的正式定义见 [PROTOCOL.md](PROTOCOL.md) 与
[`protocol/agent-status.schema.json`](../protocol/agent-status.schema.json)。

## 2. 目录与职责

| 路径 | 职责 |
|---|---|
| `core/protocol.mjs` | schema 版本、状态/任务枚举、`validateSnapshot`、`effectiveState`、路径解析、文案 |
| `core/store.mjs` | 原子写、读快照、读/写 `selection.json`、offline 快照 |
| `core/adapter-sdk.mjs` | Node `StatusAdapter`：多会话聚合、心跳、attention、`close()` 写 offline |
| `bin/agent-status.mjs` | `init` / `print` / `validate` / `select` / `new-adapter` CLI |
| `adapters/dsh/` | DSH host-only bundle；`lib/` 是 `core/` 三个文件的副本，以便独立安装 |
| `adapters/claude-code/` | `hook.mjs` 观察 hooks、`install.mjs` 合并设置；Node 运行 |
| `adapters/_template/` | 新适配器模板，`new-adapter` 复制并替换占位符 |
| `extension/AgentStatusDock/` | C# PowerToys Command Palette 扩展（Dock band + 详情页） |
| `extension/tests/` | C# 纯逻辑检查（链接同一批源文件，无 WinRT UI 依赖） |
| `tests/` | Node 协议、SDK、DSH、Claude hook 的测试 |
| `extension/build.ps1` | 构建 → C# 测试 → 可选 WinApp 打包 → 可选签名 |
| `extension/install.ps1` | 示例包的 UAC 安装/卸载脚本 |
| `extension/add-dock-band.mjs` | 不能/不想用 Dock 编辑模式时，更新 Command Palette 的 Dock 设置 |

## 3. 状态模型与聚合

提供者状态：`offline`、`idle`、`working`、`needs_user`、`error`。
`offline` 对应 Dock 上的“未启动”；`needs_user` 对应“需要操作”。
会话状态取前四个（没有 `offline`，会话随提供者存活）。

聚合优先级是 `needs_user > error > working > idle`。`StatusAdapter._primarySession()`
在同等状态下优先非 subagent 会话、再按更新时间；DSH 传入 `isSubagent` 标记。
适配器负责把聚合后的状态、主会话和 `attention` 发布到快照。PowerToys 只显示，
不重新推断工具语义。

`needs_user` 必须带 `attention.kind` 和 `message`。DSH 同时在
`approval/request`、`user-questions/request` 这两个 waterfall 监听器里登记 attention，
**`finally` 时清除，且原样返回 `await next()` 的结果**，因此不改变审批/回答。
但实际 DSH 的内置应答器可能先消费 waterfall，排在后面的观察者不会执行；因此 DSH
内部审批弹窗还以持久的 `session/event` **`approval/asked` → `approval/decided`** 为准
（见第 6 节）。Claude Code 在 `PermissionRequest`、`Notification(permission_prompt)`、
`AskUserQuestion`、`ExitPlanMode` 等 hook 里设 attention，在 `PostToolUse`、
`PermissionDenied`、`Stop` 等事件里清除。

## 4. 读取、存活与刷新

- `core/protocol.mjs` 的 `effectiveState(snapshot, now)`：`heartbeat` 模式下，
  `now > heartbeatAt + ttlMs + 2000ms` 即视为 offline；`session` 模式信任快照。
- DSH 插件：`heartbeat`，TTL 8s；SDK 每 2s 写一次。插件卸载的 `ctx.effect` 清理
  调用 `adapter.close()` 写 offline。进程崩溃后最多约 10s 显示未启动。
- Claude Code：`session` 模式；全部会话结束后由 `rebuildProviderSnapshot` 写 offline。
  强杀进程可能不会触发 `SessionEnd`，这就是文档里的残留状态限制。
- C# `AgentStatusStore`：`System.Threading.Timer` 每 750ms 调 `PollOnce()`。它在锁内读
  `selection.json` 与 `providers/*.json`、校验 `schemaVersion==1` 和 provider id，再生成
  `AgentProviderView`。读文件失败时保留该 provider 上一次成功解析的快照（心跳过期仍
  会使其显示 offline），避免半写文件造成闪烁。
- `AgentStatusStore.BuildSignature` 只把可见内容拼进签名（不包含 `heartbeatAt`）。
  所以心跳更新不会每 2s 重绘 UI；心跳过期、标题、上下文、任务变化、选择变化才会触发
  `Changed`。
- 时间：JS 使用 ISO 8601 UTC；C# 用 `DateTimeOffset`。两边都实现了相同的 TTL + 2s
  宽限期，改这里时要同步改 `AgentStatusRules.EffectiveState`。

## 5. PowerToys 扩展：Dock 与详情

入口链路：

1. `Program.Main`（`-RegisterProcessAsComServer`）用 `Shmuelie.WinRTServer` 提供 COM 类；
   `AgentStatusDockExtension.GetProvider(ProviderType.Commands)` 返回
   `AgentStatusDockCommandsProvider`。
2. `AgentStatusDockCommandsProvider` 的 `Id = "com.agentstatusdock.extension"`；
   `TopLevelCommands()` 返回一个“Agent 状态”命令，打开共享的 `AgentDetailPage`。
3. `GetDockBands()` 返回一个 `WrappedDockItem`，其 `Id = "com.agentstatusdock.band"`。
   它内部只有 **一个** `AgentStatusBandItem`。`WrappedDockItem` 用单元素
   `ListPage` 把这一项渲染成 Dock 按钮；这就是“同时只显示一个工具”的保证。
4. `AgentStatusBandItem` 监听 `AgentStatusStore.Changed`，用 `StatusText.ForDock(view)`
   取 `Title` / `Subtitle` / 图标并比较后更新。Dock 宿主会响应这些属性变化。
   Claude Code 在 Dock 的短名为 `Claude` 以保证“未启动/工作中”不被截断；详情仍用全名。
5. `AgentDetailPage` 继承 `ListPage`。`GetItems()` 当前选中的 provider 的摘要行、
   详情字段、任务清单，以及所有 provider 的切换行。它监听 `Store.Changed` 并调用
   `RaiseItemsChanged()`。页面不自行读文件。
6. 工具切换行是 `AnonymousCommand(() => _store.SelectProvider(id))`，`Result` 为
   `CommandResult.KeepOpen()`。`SelectProvider` 校验 id、写 `selection.json`（临时文件 +
   重命名）后触发 `Changed`，所以 Dock 和详情页立即更新。DOM 列表的单击默认行为由
   Command Palette 的 `SingleClickActivates` 决定（常见默认是关，需点选后 Enter）。

UI 在 `StatusText.cs`：

- `StateLabel`、`Glyph`（Segoe Fluent Icons）、`ForDock`、`Clean`；
- `ContextValue`/`ContextDetail`、`TokensValue`/`TokensDetail`、`TaskCurrent`/`TaskCounts`；
- `Compact` 是 K/M/B 格式，百分比在 `PercentText`。

新增显示字段的步骤（保持旧快照兼容）：

1. 在 `protocol/agent-status.schema.json` 与 `core/protocol.mjs` 作为可选字段校验；
2. 在 `core/adapter-sdk.mjs`（若由 SDK 生成）和需要的适配器里填值；
3. 在 C# `Models.cs` 加 DTO 属性，并在 `AgentStatusStore.BuildSignature` 里加入它；
4. 在 `StatusText.cs` / `AgentDetailPage.cs` 呈现；更新 `extension/tests/Program.cs`。

## 6. DSH 适配器细节

`adapters/dsh/index.js` 导出 `apply(ctx, config)` 和 `inject = ['agents', 'sessionProjections']`。
它用 `StatusAdapter({ id:'dsh', name:'DSH', liveness:{mode:'heartbeat',ttlMs:8000}, heartbeatIntervalMs:2000 })`。

- `agent/created`、`agent/status`、`agent/disposed`：维护活 agent 状态与清理；
- `approval/request`、`user-questions/request`：异步 waterfall，在 `try/finally` 中登记/清理
  attention，并直接 return `await next()`；不修改结果。它们可能在较早的应答器处被消费，
  **不能单独依赖**；
- `approval/asked` / `approval/decided`（`session/event`）：实际内部审批弹窗的可靠来源。
  asked 按 `event.data.id` + `toolName` 增加 `approval` attention（消息
  `等待批准：<toolName>`，不保存 reason／参数原文），decided 只移除对应 id 的 token；
  `turn/end`、idle、dispose 时兜底清理。多个审批重叠时逐个决定不会提前清除；
- `agent/error`：写入 error attention，下一次 running / 用户消息 / assistant 消息或状态变化
  时清理；
- `session/event`：只对 title、todo、turn、request/header/context、model/selection、
  tool/call/result、approval/asked/decided 等事件触发 30ms 合并后的 `rebuild()`；
- `tools/execute` **不参与**（避免拦截工具）；`tool/call`、`tool/result` 只用于更新简短
  activity 文本。

`rebuild()` 读 `ctx.agents.list()` 和
`ctx.sessionProjections.getProjections(session, ['title','todos','tokenUsage','contextPressure','modelSelection'])`：

- 标题 = `projections.title`，否则用 cwd 末级 + “新对话”兜底；
- 模型 = `session.requestContext()` → `requestHeader()` → `modelSelection` → agent options；
- 上下文 = `contextPressure.projectedTokens ?? pressureTokens` 除以 `contextWindow`，
  标记 `estimated: true`；
- token = `uncachedInputTokens + cacheReadTokens + cacheWriteTokens + outputTokens`；
- todo = `todos[].content/status`，当前任务优先 `in_progress`，否则第一条 `pending`；
- 每次调用 `adapter.upsertSession(...)` 时对不再存在的字段显式传 `null`/空串，防止 SDK
  的浅合并留下旧 activity/tasks/context。

修改时还要同步 `adapters/dsh/lib/{protocol,store,adapter-sdk}.mjs`（它们是 `core/` 的
原样副本，使 bundle 自包含）：

```powershell
Copy-Item .\core\protocol.mjs,.\core\store.mjs,.\core\adapter-sdk.mjs .\adapters\dsh\lib\ -Force
```

DSH 插件在 profile 里是本地目录安装；改完后通过插件页重新启用或让 DSH 重新装载。不要
在仓库里手改用户的 DSH profile 配置文件。

## 7. Claude Code 适配器细节

`install.mjs` 把以下 16 个事件各加一个只读 command hook：
`SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`PostToolUseFailure`、
`PermissionRequest`、`PermissionDenied`、`Notification`、`Stop`、`StopFailure`、`Interrupt`、
`SessionEnd`、`TaskCreated`、`TaskCompleted`、`PreCompact`、`PostCompact`。
它通过 `args` 直接调用 Node 可执行文件和 `hook.mjs`；合并前备份；重复运行是去除旧的
本工具 hook 后再添加。hook 不写 stdout 决策，始终以 0 退出。

`hook.mjs` 主流程：

1. 从 stdin 读 JSON；以 `session_id` 为键。私有状态在
   `%LOCALAPPDATA%\AgentStatusDock\adapters\claude-code\sessions\<sha1(session_id)>.json`。
2. 用 `state.lock` 跨进程串行化（新启动的 hook 是独立进程，工具可能并行触发多个）。
3. `scanTranscript(transcript_path, state)` 从上次偏移量增量读 JSONL，只解析完整行：
   - 只取 `type == "assistant"` 且 `isSidechain !== true`；
   - 按 `message.id` 在 `usageById` 中保留最新 usage，因此流式重复记录不会重复计 token；
   - `usage = input_tokens + cache_creation_input_tokens + cache_read_input_tokens + output_tokens`
     为 context used；model 取最近的 `message.model`；总量是四种桶加 `output_tokens_details.thinking_tokens` 另记；
   - `ai-title.aiTitle`（或自定义 title 字段）作为对话名。**不保存 prompt**。
4. `applyEvent(state, input)`：核心状态表见下面；`SessionEnd` 删除这个会话的状态文件，
   其他事件原子写回。
5. 读所有会话状态，按 `StatusAdapter` 重新聚合、写 `providers/claude-code.json`；没有会话时
   写 `offline`。

状态映射摘要：

| hook | 效果 |
|---|---|
| `SessionStart` | `idle`；source=clear 时清空任务 |
| `UserPromptSubmit` | `working`，清 attention/activity；若旧任务全部 completed 则清空旧清单 |
| `PreToolUse` | `working` 并记 activity；`TodoWrite` 替换任务列表；`TaskUpdate` 更新任务；`AskUserQuestion` → question；`ExitPlanMode` → plan_review；Bash／PowerShell 的显式提权命令 → `permission` attention（见下） |
| `PermissionRequest` | `needs_user` + `permission` attention，只显示工具名，不写完整命令 |
| `Notification` | `permission_prompt` → permission；`elicitation_*` / `agent_needs_input` → question；`idle_prompt` 不设 |
| `PostToolUse` / `PostToolUseFailure` / `PermissionDenied` | 清除 attention，回到 `working` |
| `Stop` / `Interrupt` | `idle`，保留已完成的任务清单 |
| `StopFailure` | `error` + error attention |
| `TaskCreated` / `TaskCompleted` | 维护 `Task*` 列表；任务最多保留 200 条 |
| `SessionEnd` | 删除会话；无剩余会话则 offline |

`buildPatch` 把内部状态映射成协议字段：`title`、`state`、`attention`、`model`、
`context`（`estimated: true`）、`tokens`、`tasks`。`contextWindowLimit` 来自 hook 的
`context_window.context_window_size`；缺失时不显示百分比。

### Windows UAC 提权提示

Claude Code 自己的权限提示和 Windows 的 UAC 是两层：Claude 可能已经自动放行
`Start-Process ... -Verb RunAs`，随后 Bash 停在系统 UAC 弹窗上；UAC 不会向 Claude
hooks 发送事件，所以只在 `PermissionRequest` 上标 `needs_user` 会漏掉这段等待。
`requestsWindowsElevation(tool, toolInput)`（在 `hook.mjs`）在 `PreToolUse` 中检查
Bash／PowerShell 的 `tool_input.command`，只识别显式写法：

- `Start-Process ... -Verb RunAs`，或 `StartInfo.Verb = "RunAs"`；
- 位于命令起始、或 `;`、`|`、`&`、括号后的 `gsudo` / `sudo` / `runas(.exe)`。

命中时设置 `state: needs_user`、`attention.kind: permission`、消息
`等待管理员权限：Windows UAC`，不把命令原文写进状态。`PostToolUse` /
`PostToolUseFailure` / `PermissionDenied` 清除它并回到 `working`，随后的 `Stop`
回到 `idle`。这是启发式而不是通用 UAC 监听：通过脚本内部、GUI 安装包或动态生成的
命令触发的 UAC 可能识别不到；用户批准 UAC 后，在该工具调用返回前状态仍会保持
`needs_user`。要扩展识别，修改 `requestsWindowsElevation` 并在
`tests/claude-hook.test.mjs` 的正反例里加覆盖。

DSH 适配器（`adapters/dsh/index.js`）有同样的 `requestsWindowsElevation`，在
`session/event` 的 `tool/call` 上检查 `data.name`（`pwsh`／`powershell`／`bash` 等
shell 工具）与 `JSON.parse(data.arguments).command`。每个命中调用在 `elevationTools`
里保存 attention token；对应 `tool/result`、`turn/end` 或 `agent/status: idle` 时
清除。它不改任何 DSH waterfall 的返回值；`tests/dsh-adapter.test.mjs` 另有正反例。

## 8. `install.ps1` 与 `add-dock-band.mjs`

`install.ps1` 不是项目运行时依赖，只是示例发布包的便利安装器。它检查管理员
（不是则通过 `Start-Process -Verb RunAs` 用 UAC 重新启动自己），把 `dist` 中的示例
根证书加入机器 `TrustedPeople` 和 `Root`，再 `Add-AppxPackage dist\...msix`。
`-Uninstall` 移除扩展（`Get-AppxPackage -Name AgentStatusDock.Extension |
Remove-AppxPackage`）并从两个机器存储删除该示例证书。

`add-dock-band.mjs` 读
`%LOCALAPPDATA%\Packages\Microsoft.CommandPalette_8wekyb3d8bbwe\LocalState\settings.json`，
在 `DockSettings.EndBands` 和每个 `Enabled==true && IsCustomized==true` 的显示器的
`EndBands` 中追加：

```json
{
  "ProviderId": "com.agentstatusdock.extension",
  "CommandId": "com.agentstatusdock.band",
  "ShowTitles": true,
  "ShowSubtitles": false
}
```

PowerToys 在退出时可能覆盖设置，所以脚本要求**先关闭 Command Palette**；它先备份
`settings.json` 再原子替换。`ShowSubtitles=false` 是为了 Dock 的紧凑空间，仅显示
“DSH · 工作中”等标题；完整信息在详情页。该脚本是便利工具，优先可用 Dock 编辑模式。

## 9. 构建、发布与隐私不变量

- 发布的 MSIX 必须用 **Release** 构建；`AgentStatusDock.csproj` 在 Release 设置
  `DebugType=none`、`DebugSymbols=false`、`Deterministic=true` 和
  `PathMap`（映射到中性的 `C:\src\Powertoys-Agent\...`），避免把构建机的用户名／路径
  写进 DLL 的 debug directory。
- `build.ps1 -Package` 复制 `Assets/` 到 staging（MSBuild 输出不含它），用 WinApp CLI
  打包再通过 `signtool /sha1 <叶证书>` 签名。不要把 `.pfx`、私钥、`.tools/` 或带 PDB
  的 Debug 输出提交进仓库。
- 提交前可做文本扫描（本地用户名、用户目录绝对路径、邮箱等）与解包 MSIX 二进制扫描；发布包里
  不应包含任何用户目录或姓名。
- 测试：`node tests/run-tests.mjs`（24 项）和
  `dotnet run --project extension/tests/AgentStatusDock.Tests.csproj -c Release`（35 checks）。
  它们覆盖协议聚合、心跳、DSH 投影/审批 waterfall、Claude hook 全周期、去重/隐私、
  C# 状态与文案、选择持久化和动态 provider 发现。

## 10. 已知取舍

这些不是待修 bug，而是当前设计边界：Dock 空间只够一行，详情只展示主会话；没有历史
存储，超出 25 条的清单只显示前 25 条；`providers` 文件是明文，同机进程可读；
Claude Code 的会话模式在崩溃时可能残留；当前适配器只在 DSH 0.3.0-rc.4 与
Claude Code 2.1.353 上实测。要改这些行为，入口都在上面对应的文件里。
