# Powertoys-Agent-

一个适配 **PowerToys Command Palette（Windows 命令面板）Dock／停靠栏** 的小工具：
在常驻的 Dock 里显示一个 Agent 工具当前是未启动、空闲、工作中，还是正在等你操作。
这是一个独立的社区项目，不是 Microsoft 官方项目，与 Microsoft 没有关联或背书关系。

## 这是一个 PowerToys 工具

它不是一个独立的任务栏程序，也不修改 PowerToys 源码。它实现为 PowerToys Command
Palette 的扩展，通过官方的 **Dock band** API 把状态显示在 Dock 里；同一时间 Dock 只显示
**一个**选中的 Agent 工具。

- 未启动 / 空闲 / 工作中 / 需要操作（可选“出错”）
- 点击 Dock band 打开详情：对话名、模型、上下文用量、Token 消耗、当前任务、
  任务清单进度和当前活动
- 在详情页底部的“切换 Agent 工具”中选择要显示在 Dock 的工具
- 首批适配 DSH 与 Claude Code；其他工具通过 JSON 协议接入，不需要改 C# 扩展

状态只在本机 `%LOCALAPPDATA%\AgentStatusDock\` 中流转，不联网、不另起服务器。

## 安装

详细步骤、命令和故障排查见 [`docs/INSTALL.md`](docs/INSTALL.md)。这里是最小说明。

### 需要安装的组件

| 用途 | 需要什么 | 本项目实测版本 |
|---|---|---|
| 显示状态 | Windows 10 19041+ / Windows 11，PowerToys（启用 Command Palette 与 Dock） | Windows 11，PowerToys 0.102.3290.0 |
| 使用仓库中的已签名 MSIX | **.NET 10 Desktop Runtime**；管理员确认一次 UAC（信任自签证书） | .NET 10.0.16 |
| 从源码构建扩展 | .NET SDK 10；Windows 11 SDK 10.0.26100 与 MSIX 工具链；打包用 WinApp CLI；签名用 SignTool | .NET SDK 10.0.405，WinApp CLI 0.9.0 |
| DSH 适配器 | DSH（通过插件页安装本仓库 `adapters/dsh`） | DSH 0.3.0-rc.4 |
| Claude Code 适配器 | Claude Code；**Node.js 20+**（运行 hooks 安装器和 hook 脚本） | Claude Code 2.1.353，Node 26 |

从源码构建不需要全局安装 `Microsoft.CommandPalette.Extensions`：它是 NuGet 包，由项目还原。
Visual Studio 的 Windows App SDK／Windows SDK 工作负载可以替代单独安装的 SDK 命令行工具。

### 推荐：检查源码，用自己的签名重新打包安装

这是最推荐、也最适合公开发布的路径。这个仓库包含完整源码、构建脚本和一份示例自签包；
你可以检查后重新构建，并把 `Package.appxmanifest` 的 `Publisher` 改成**你自己的**代码
签名证书 Subject，再用自己的证书签名。不要直接信任陌生人的自签包。

1. 安装上表的构建工具链（详见 `docs/INSTALL.md`）。
2. 构建 Release 并运行仓库的测试。
3. 准备自己的代码签名证书，把 `Package.appxmanifest` 的 `Publisher` 改为该证书 Subject。
4. 运行 `extension/build.ps1 -Configuration Release -Package -SigningThumbprint <你的证书指纹>`。
5. 信任**你自己的**根证书后，用 `Add-AppxPackage` 安装刚生成的 MSIX。

命令、证书步骤和常见错误都写在 [`docs/INSTALL.md`](docs/INSTALL.md)。

### 快速体验：仓库里已签名的示例包

`extension/dist/AgentStatusDock-0.1.1-x64.msix` 是用本项目生成的自签名开发证书签的示例包，
不是公开 CA 或商店签名。它只是方便体验；**信任它等于信任仓库里的签名私钥**。先阅读
`extension/install.ps1` 再运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\extension\install.ps1
```

脚本会申请一次管理员权限，把根证书加入本机信任库并安装 MSIX。也可以手动执行
`certutil -addstore`（`TrustedPeople` 和 `Root`）与 `Add-AppxPackage`，见 `docs/INSTALL.md`。
安装后需要在 Command Palette 的 **Dock 编辑模式**把 **Agent 状态** band 加到 Dock；如果使用
自定义的每显示器布局，还要加到那个显示器的布局里。没有空余位置时也可以运行仓库的
`node extension/add-dock-band.mjs`（运行前关闭 Command Palette）。
安装后它**不会出现在开始菜单的应用列表里**，但仍会出现在 Windows 设置的“应用 > 已安装的
应用”中，可以从那里管理或卸载。

### 安装 Agent 适配器

- **DSH**：在 DSH 的 Plugins 页面选择添加插件，指向本仓库的 `adapters/dsh` 目录并启用。
  插件会写 `%LOCALAPPDATA%\AgentStatusDock\providers\dsh.json`。
- **Claude Code**：安装 Node.js 20+ 后运行 `node adapters/claude-code/install.mjs`。它会合并
  hooks 并备份现有设置；需要重新打开 Claude Code 会话。
- 还没安装任何适配器时，Dock 显示 `未启动`；安装并启动工具后自动更新。

## 现在兼容哪些 Agent 工具

目前只有 **DeepSeek Harness（DSH 0.3.0-rc.4）** 和 **Claude Code 2.1.353** 两个内置适配器。
其他工具尚未适配，需要按下一节的协议新增适配器——不需要修改 PowerToys 扩展本身。

## 扩展其他 Agent 工具

PowerToys 侧不依赖具体工具。任何工具只要能写出 v1 JSON 快照到
`%LOCALAPPDATA%\AgentStatusDock\providers\<provider-id>.json`，就会出现在详情页的
“切换 Agent 工具”中。详细说明见 [`docs/EXTENDING.md`](docs/EXTENDING.md)，完整字段定义
见 [`docs/PROTOCOL.md`](docs/PROTOCOL.md) 与 [`protocol/agent-status.schema.json`](protocol/agent-status.schema.json)。

最小步骤：

```powershell
node bin/agent-status.mjs new-adapter my-tool --name "My Tool"
```

它会生成 `adapters/my-tool/` 骨架并注册“未启动”状态。把工具的真实事件接到
`StatusAdapter` 的 `upsertSession`、`setAttention`、`clearAttention`、`close` 即可。
不写 Node 也可以用任何语言直接写同样的 JSON（先写临时文件再原子重命名）。最少需要：
provider id/name、state、liveness（heartbeat 或 session）、heartbeatAt、attention、session。
接入后运行 `node bin/agent-status.mjs validate <快照文件>` 检查。

## 局限性与已知问题

- **只支持 Windows + PowerToys Command Palette Dock**；Command Palette 必须在后台运行，
  Dock 被关闭或自动隐藏时看不到状态。它不提供历史图表，也不是任务栏或 Windows Widgets 小组件。
- **Dock 空间有限**：一次只显示一个工具的一行标题和短副标题；更多内容必须点击进详情。
  长名称会缩写（例如 Dock 上 `Claude Code` 显示为 `Claude`，详情仍显示全名）。
- **只有 DSH 与 Claude Code 两个适配器**，实测版本见上表。DSH 目前是 0.3.0-rc API，不同
  DSH 版本的插件事件／投影可能变化；Claude Code 的 hooks／转录结构变化也可能需要更新适配器。
- **Claude Code 异常强杀可能残留最后状态**：它用会话模式，不依赖心跳；没有收到
  `SessionEnd` 时可能仍显示旧状态。重开会话或重新运行 hook 安装器通常可恢复。
- **Windows UAC 提权是命令级识别**：Windows UAC 弹窗不会触发适配器事件。Claude Code
  适配器在 `PreToolUse` 的 Bash／PowerShell 命令、DSH 适配器在 `tool/call` 的 `pwsh`
  参数中识别显式提权写法（`Start-Process ... -Verb RunAs`、`gsudo`、`sudo`、`runas`、
  `StartInfo.Verb = "RunAs"`），此时显示 `需要操作` / `等待管理员权限：Windows UAC`，
  直到该工具调用结束。由脚本内部、GUI 安装包或其它间接方式触发的 UAC 可能识别不到。
- **上下文用量是近似值**：DSH 用投影估算（标“约”）；Claude Code 从最后一条 assistant 的
  usage 计算，上限取 Claude Code 提供的 context window。拿不到数据时只显示已有字段。
- **Token 是本会话累计值**：来自 DSH 投影或 Claude 转录并去重 `message.id`；不是账单金额。
- **任务清单依赖工具自身**：DSH 用 `todo_write` 列表，Claude Code 用 `TodoWrite` 或新的
  Task 工具。模型没有建立清单、或工具更改了任务机制时，任务栏可能为空。
- **隐私不是加密存储**：对话名、任务标题等明文保存在当前用户 `%LOCALAPPDATA%`，同机其他
  进程可读。请不要在不可信的共享电脑上使用。它不会复制完整 prompt、工具输入输出或凭据。
- **示例包是自签名开发证书**：Windows 要求管理员信任根证书；签名只证明包来自对应私钥，
  不代表做过代码审计。推荐从源码用你自己的证书重新签名。
- 只在当前的这一台 Windows 环境完整验证过；ARM64 构建配置存在但未实测，其他 Windows 版本、
  其他 PowerToys 版本的兼容性未保证。没有自动更新机制。
- 如果你把 Command Palette 的“单击激活”关着（默认），切换工具要**点选那行然后按 Enter**。
- 仓库里的示例 MSIX 是框架依赖包：目标电脑需要 .NET 10 Desktop Runtime；只用源码构建也要装 SDK。

## 各功能的实现方法

完整内部说明见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)；扩展源码索引在
[`extension/README.md`](extension/README.md)。下面是修改代码时的快速地图：

| 功能 | 实现位置与方法 |
|---|---|
| Dock 只显示一个 band | C# `AgentStatusDockCommandsProvider.GetDockBands()` 返回一个 `WrappedDockItem`，内部只有一个 `AgentStatusBandItem`（`ListItem`），它在 `Store.Changed` 时更新 `Title` / `Subtitle` / `Icon` |
| 多工具聚合、心跳、选择 | `core/protocol.mjs`、`core/adapter-sdk.mjs`、`core/store.mjs`：读取 `providers/*.json`，聚合会话状态并优先级排序；heartbeat 过期逻辑在 `AgentStatusStore.cs` 中镜像一次 |
| 详情页与切换 | C# `AgentDetailPage`（`ListPage`）在 `GetItems()` 生成详情和工具列表；`AgentStatusStore` 每 750ms 轮询并在可见内容变化时刷新；切换写入 `selection.json` 并保持页面打开 |
| 状态文案与图标 | C# `StatusText.cs`：中文状态、数值格式化、Dock 标题/副标题、任务进度和图标 glyph |
| DSH 适配器 | `adapters/dsh/index.js`：监听 `agent/status`、审批／提问 waterfall、`session/event` 等；从 `sessionProjections` 读 `title`、`todos`、`tokenUsage`、`contextPressure`、`modelSelection`；每 2s 发心跳 |
| Claude Code 适配器 | `adapters/claude-code/hook.mjs`：只读 hook 事件更新每会话状态；增量扫描 transcript 得模型、usage、上下文和 AI 标题；私有状态在 `adapters/claude-code/sessions/`，由 `StatusAdapter` 汇总后发布 |
| 接入新工具 | `bin/agent-status.mjs new-adapter <id> --name "<name>"` 生成 `adapters/_template/adapter.mjs` 的副本 |
| 测试 | `node tests/run-tests.mjs`（协议、Claude hook、DSH 单元测试）、`extension/tests`（C# 纯逻辑检查） |

## 文档索引

- [`docs/INSTALL.md`](docs/INSTALL.md) — 工具链、安装、源码自签、卸载与故障排查
- [`docs/EXTENDING.md`](docs/EXTENDING.md) — 为新 Agent 工具写适配器
- [`docs/PROTOCOL.md`](docs/PROTOCOL.md) — v1 JSON 协议和状态语义
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — 各功能的内部实现与修改入口
- [`extension/README.md`](extension/README.md) — 扩展源码地图、构建与签名细节
- [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) — 第三方资源与许可

## 许可

本项目**自己编写的源码**以 MIT License 发布，见 [`LICENSE`](LICENSE)。官方 PowerToys
扩展模板／SDK 同样是 MIT（已保留 Microsoft 版权和许可文本）。示例 MSIX 里还带有
Microsoft Windows SDK 运行库、CsWinRT、Shmuelie.WinRTServer 等第三方二进制，它们按各自
的许可证分发，完整清单与文本在 [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) 与
`THIRD-PARTY-NOTICES/`。发布或再分发前请保留这些声明，并以各依赖包的许可证原文为准。
示例 MSIX 的 `Licenses/` 目录也随包附带同样的声明和许可文本。
