# 扩展新的 Agent 工具

PowerToys 扩展只认识 **v1 JSON 快照**。只要新工具能写
`%LOCALAPPDATA%\AgentStatusDock\providers\<provider-id>.json`，详情页和工具切换列表就会
自动出现它，**不需要改 C# 扩展，也不需要重新构建 PowerToys 包**。

完整字段、状态规则见 [PROTOCOL.md](PROTOCOL.md) 和
[`protocol/agent-status.schema.json`](../protocol/agent-status.schema.json)。
内部机制见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 10 分钟路径（Node／事件驱动的工具）

1. 在仓库根目录生成骨架：

   ```powershell
   node .\bin\agent-status.mjs new-adapter my-tool --name "My Tool"
   ```

   会生成 `adapters/my-tool/adapter.mjs`（来自 `adapters/_template/`），并立即写一个
   `offline`（未启动）快照，所以还没第一次启动也会出现在切换列表里。

2. 把工具的真实事件接到 `StatusAdapter`。最小示例：

   ```js
   import { createAdapter } from './adapters/my-tool/adapter.mjs';
   const adapter = createAdapter();

   // 工具启动 / 新会话
   adapter.upsertSession('conversation-1', {
     title: 'Fix login flow',
     state: 'working',
     model: { name: 'model-name', provider: 'provider-name' },
   });

   // 执行中：有变化就更新上下文 / token / 任务
   adapter.upsertSession('conversation-1', {
     context: { usedTokens: 12000, limitTokens: 128000, percent: 9.4, estimated: true },
     tokens: {
       totalTokens: 15000, uncachedInputTokens: 10000,
       cacheReadTokens: 4000, cacheWriteTokens: 0, outputTokens: 1000,
     },
     tasks: {
       completed: 1, total: 2, inProgress: 1, current: 'Write tests',
       items: [
         { title: 'Investigate', status: 'completed' },
         { title: 'Write tests', status: 'in_progress' },
       ],
     },
     activity: 'running edit_file',
   });

   // 需要用户批准/回答/确认；msg 显示在 Dock 的副标题和详情
   adapter.setAttention('conversation-1', {
     kind: 'approval',
     message: '等待批准：run_command',
   });

   // 用户处理完后：回到 working，attention 自动清空
   adapter.clearAttention('conversation-1', 'working');

   // 这一轮结束但工具还活着
   adapter.upsertSession('conversation-1', { state: 'idle', activity: undefined });

   // 插件卸载 / 工具退出：停止定时器并写 offline
   adapter.close();
   ```

   `upsertSession(id, patch)` 是浅合并：`context`、`tokens`、`tasks` 等对象要么整块传新值，
   要么不传。删除可选字段用 `null`；`activity` 可用空字符串清除。`setAttention` 会自动
   把会话设为 `needs_user`；`clearAttention(id, 'working'|'idle')` 会清掉 attention 并设状态。

3. 选一种存活语义：

   - **heartbeat**（推荐给常驻插件/进程）：模板默认 `{ mode: 'heartbeat', ttlMs: 10000 }`。
     适配器定时调用 `heartbeat()`（`StatusAdapter` 默认会自动定时写）。超过 TTL + 2 秒没更新
     就显示“未启动”。进程崩溃也会自动离线。
   - **session**（工具用 hook/事件驱动，状态文件存在即视为在运行）：用
     `liveness: { mode: 'session' }`；退出时写 `offline` / 删除会话。要在工具崩溃时也能
     变“未启动”，需要额外的心跳设计。

4. 边运行边检查：

   ```powershell
   node .\bin\agent-status.mjs print
   node .\bin\agent-status.mjs validate "$env:LOCALAPPDATA\AgentStatusDock\providers\my-tool.json"
   node .\tests\run-tests.mjs
   ```

## 非 Node 实现

直接写 JSON 即可，无运行时依赖。推荐流程：

1. 用工具自己的事件/状态 API 得到真实状态（别用 CPU 占用、进程名之类猜）；
2. 若用 heartbeat，每隔 TTL/2 写一次完整快照（刷新 `heartbeatAt`）；没有变化也要写；
3. 先写到同目录临时文件，再 `rename` 原子替换 `providers\<id>.json`；
4. 工具退出/插件卸载时写 `offline`；首次安装写一次 `offline` 以便注册到列表；
5. `provider.id` 必须匹配 `^[a-z0-9][a-z0-9-]{0,63}$`，且等于文件名（不含 `.json`）。

未知额外字段会被 v1 读取器忽略，所以增加字段可以先加在快照里，再渐进改 UI。

## 必须遵守的语义

- `needs_user` 必须带 `attention`（`kind` 为 `approval`/`permission`/`question`/
  `plan_review`/`error`/`other`，附可选 `message`、`since`）。用户处理后必须清掉，
  否则 Dock 永远显示“需要操作”。
- 有多个会话时，适配器自己聚合：`needs_user > error > working > idle`；`provider.session`
  只放最重要的一个（通常是需要 attention 或正在工作的主会话）；`summary` 可选。
- 不要把完整 prompt、工具输入输出、文件内容、凭据写进快照／私有状态。只写标题、任务名、
  model id 和数字。目录未加密，同机用户可读。
- 文本都做截断和去控制字符（SDK 的 `truncateText` 可复用），避免撑爆 UI。
- 更新别太频繁：`StatusAdapter` 默认合并 40ms 内的事件；任务清单一次最多 200 条。
- 时间戳统一用 UTC 的 ISO 8601（`new Date().toISOString()`）。
- 工具必须自己把握「用户是否真的需要操作」。如 Claude Code 的 `PermissionRequest`
  同时有 hook 应答或用户拒绝，状态应随之后事件清除，不应一直卡住。

## 两个真实适配器作为参考

### DSH（host-only 插件）

`adapters/dsh/index.js` 用 `agents` 与 `sessionProjections` 服务，并监听
`agent/status`、`approval/request`、`user-questions/request`、`session/event`。它读
`title`、`todos`、`tokenUsage`、`contextPressure`、`modelSelection` 这些投影。
waterfall 监听器必须 `await next()` 并把结果原样返回，且要 `try/finally` 清理 attention。
插件用 `ctx.effect` 在卸载时 `adapter.close()`。修改 `core/` 后要同步：

```powershell
Copy-Item .\core\protocol.mjs,.\core\store.mjs,.\core\adapter-sdk.mjs .\adapters\dsh\lib\ -Force
```

从 DSH 的 Plugins 页面添加本地目录 `adapters\dsh`，或使用 DSH 的官方插件安装接口。
它依赖 DSH 的 version-specific API：换 DSH 大版本后先检查事件与投影名是否还在。

### Claude Code（observer hooks）

`adapters/claude-code/hook.mjs` 被 16 个 hook 事件调用。`install.mjs` 把
`{"type":"command","command":node.exe,"args":[hook.mjs],"timeout":10}` 合并进
`%USERPROFILE%\.claude\settings.json`，保留现有 hooks，并备份旧设置。**hook 只能观察，
不可以在 stdout 输出决策，必须始终 exit 0**，否则可能阻断 Claude Code。

`hook.mjs` 用 `%LOCALAPPDATA%\AgentStatusDock\adapters\claude-code\` 下按 session 分的
私有 JSON 状态（加 `state.lock` 处理并发 hook），从 `transcript_path` 增量读 usage/模型/
AI 标题，避免重复计 `message.id`；`Stop`/`SessionEnd` 等清理。新增 hook 时要同时改
`install.mjs` 的 `HOOK_EVENTS`、`hook.mjs` 的 `applyEvent` 和 `tests/claude-hook.test.mjs`。

## 新适配器验收清单

- [ ] 唯一合法的 `provider id`；安装时写初始 `offline` 快照
- [ ] 按真实事件实现 `offline` / `idle` / `working` / `needs_user`（可支持 `error`）
- [ ] attention 只在真的等待用户时存在，处理后能清掉
- [ ] `title`、`model.name`、`context`、`tokens`、`tasks` 有就写，没有就省略
- [ ] heartbeat 定时刷新，或 session 模式在退出时写 offline
- [ ] 原子写；不泄漏提示词/输出/凭据
- [ ] 不阻塞工具：DSH waterfall 原样返回 `next()`，Claude hook 不输出决策且 exit 0
- [ ] `node bin/agent-status.mjs validate` 通过
- [ ] 新测试已挂在 `tests/run-tests.mjs`（或 `extension/tests`），并且 `node tests/run-tests.mjs` 全部通过

完成这些，新的工具就会自动出现在 Dock 详情的“切换 Agent 工具”列表里。
