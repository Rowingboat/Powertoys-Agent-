# 安装、重新签名与卸载

本文覆盖三条路径：快速安装仓库里的示例包、从源码用**自己的证书**重新构建安装、
以及卸载和故障排查。

## 1. 环境与工具链

| 组件 | 是否必需 | 本项目实测／说明 |
|---|---|---|
| Windows 10 19041+ 或 Windows 11，x64 | 必需 | 实测 Windows 11 x64 |
| PowerToys，启用 Command Palette 与 Dock | 必需 | 实测 0.102.3290.0；扩展使用官方 Command Palette Extension SDK `0.11.260520004`（NuGet 自动还原） |
| .NET 10 Desktop Runtime | 用预构建 MSIX 时必需 | 实测 10.0.16；示例包是框架依赖包，不是 self-contained |
| PowerShell 5.1+ | 安装时需要 | Windows 自带；`install.ps1` 通过 `powershell.exe` 提权 |
| 管理员权限（UAC） | 信任自签名证书时需要 | 需要写入 `LocalMachine\Root` 和 `LocalMachine\TrustedPeople` |
| DSH | 用 DSH 适配器时 | 实测 0.3.0-rc.4；插件 APIs 可能随 0.3 后续版本变化 |
| Claude Code | 用 Claude Code 适配器时 | 实测 2.1.353 |
| Node.js 20 或更新版 | Claude Code 适配器、CLI、Dock 配置脚本需要 | 实测 Node 26.15.0；DSH 插件本身的 Node 由 DSH 提供 |
| **源码构建：**.NET SDK 10 | 构建扩展时 | 实测 10.0.405；`dotnet` 必须在 PATH 中 |
| **源码构建：**Windows 11 SDK 10.0.26100 与 MSIX 工具 | 构建／打包时 | 提供 Windows metadata、MakePri、MakeAppx、SignTool；也可以安装 Visual Studio 的 Windows 应用开发工作负载。本项目实测还可用 NuGet 的 `Microsoft.Windows.SDK.BuildTools`／`.MSIX` 包提供工具 |
| **源码构建：**WinApp CLI 0.9.x | 可选的命令行打包路径 | 实测 0.9.0；`winget install Microsoft.WinAppCli --source winget` 或从 <https://github.com/microsoft/winappCli/releases> 下载；NuGet 包为 `Microsoft.Windows.SDK.BuildTools.WinApp` 0.9.0。用 Visual Studio Deploy 时可不用它 |

`Microsoft.CommandPalette.Extensions` 扩展 SDK 是 NuGet 依赖，**不需要单独下载**。
如果只安装示例 MSIX，不需要 .NET SDK、Windows SDK、WinApp CLI 或 SignTool。

> 这台项目机器实测过没有完整 Windows SDK 的构建：项目引用了 NuGet `Microsoft.Windows.SDK.BuildTools`
> 与 `Microsoft.Windows.SDK.BuildTools.MSIX`，给 CsWinRT 传入 Windows SDK reference 包里的
> `winmd` 目录，并用 WinApp CLI 打包。正常安装 Windows SDK 后不需要这些绕法，见第 3 节。

## 2. 快速体验：仓库里的示例自签名包

`extension/dist/AgentStatusDock-0.1.1-x64.msix` 和 `dist/AgentStatusDock-dev.cer` 是用仓库
自带的本地开发证书签的，适用于自用和测试，**不是**公开可信的发行签名。请先阅读
`extension/install.ps1` 与 `build.ps1`，确认接受后再安装；在安全上更推荐第 3 节的自签流程。

可先核对哈希：`extension/dist/SHA256SUMS.txt`。

在仓库根目录运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\extension\install.ps1
```

脚本会做这些事：

1. 通过标准 Windows UAC 请求管理员权限；
2. 把 `dist\AgentStatusDock-dev.cer`（示例包的本地根 CA）加入本机的
   `TrustedPeople` 与 `Root` 证书存储；
3. 执行 `Add-AppxPackage dist\AgentStatusDock-0.1.1-x64.msix`；
4. 提示你到 Command Palette 执行 `Reload` 并启用 Dock。

手动等价命令（管理员 PowerShell）：

```powershell
certutil -addstore -f TrustedPeople .\extension\dist\AgentStatusDock-dev.cer
certutil -addstore -f Root .\extension\dist\AgentStatusDock-dev.cer
Add-AppxPackage .\extension\dist\AgentStatusDock-0.1.1-x64.msix
```

安装后：

1. 打开 Command Palette，运行 `Reload`（Reload Command Palette extensions）。
2. 在 Command Palette 的设置（某些版本界面把 Dock 写作“快捷栏(预览)”）中启用 **Dock**。
3. 右键 Dock → **Edit Dock** → 在 Start / Center / End 任一区域点 `+` → 选择
   **Agent 状态** → Save。多显示器时，自定义过布局的显示器各自有自己的 band 列表；
   要加到实际显示 Dock 的那块屏幕。
4. 如果不容易用 UI 编辑，可以在**关闭 Command Palette 之后**运行：

   ```powershell
   node .\extension\add-dock-band.mjs
   ```

   它给 `EndBands` 添加一个 band（provider id `com.agentstatusdock.extension`，
   command id `com.agentstatusdock.band`），备份 `settings.json`，然后需要重新启动
   Command Palette。之后再从托盘/快捷键打开即可。

### 打开 Dock 的“自动隐藏”时

Dock 需要 Command Palette 在后台运行。Dock 的设置、位置和多显示器行为由 PowerToys
自己管理，本项目只添加一个 band。Dock UI 或设置项的名称随 PowerToys 版本可能略有不同。

## 3. 推荐：检查源码，自己构建并用自己的签名

### 3.1 构建准备好的扩展

需要的工具链见第 1 节。打开能访问 `dotnet`、必要时能访问 `signtool` 的 PowerShell
（Visual Studio 的 Developer PowerShell 通常可以直接用）：

```powershell
dotnet build .\extension\AgentStatusDock\AgentStatusDock.csproj `
  -c Release -p:Platform=x64 -p:RuntimeIdentifier=win-x64
dotnet run --project .\extension\tests\AgentStatusDock.Tests.csproj -c Release
```

必须用 **Release**（仓库用 `DebugType=none`、`DebugSymbols=false` 和 `PathMap` 防止把
构建机的本地路径带进公开二进制）。`Debug` 构建适合本地调试，不应拿来发布。

`extension/build.ps1` 把构建、测试、打包、签名串起来：

```powershell
.\extension\build.ps1 -Configuration Release -Platform x64
```

- `-WinMdPath <dir>`：当 CsWinRT 报 “Could not find the Windows SDK path in the registry”
  时可以手动指定 WinMD 目录。正常安装 Windows 11 SDK 后不需要。
- `-WinappExe <path>`：指定 WinApp CLI。打包时脚本在 PATH 里找 `winapp`；
  若只装了 NuGet 里的包，把 `tools\win-x64\winapp.exe` 的路径传进来。
- `-SkipTests`：跳过 C# 检查（发布时不要用）。

没有 `signtool` 的命令行环境可用 Visual Studio 的 Developer PowerShell 或手动
`winget install Microsoft.WinAppCli`；也可以试试 `extension\build.ps1` 不带 `-Package`
的构建，然后在 Visual Studio 里 Deploy。

### 3.2 生成你自己的代码签名证书

示例包使用作者本地生成的证书。要重新打自己的签名，先生成自己的证书。下面生成的
**根 CA** 用来建立本机信任，**叶证书**才是实际签 MSIX 的证书：

```powershell
$rootSubject = 'CN=My Agent Dock Root'
$leafSubject = 'CN=My Agent Dock Package'

$root = New-SelfSignedCertificate -Type Custom -Subject $rootSubject `
  -KeyUsage DigitalSignature,CertSign -KeyUsageProperty Sign `
  -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3','2.5.29.19={critical}{text}ca=1&pathlength=0') `
  -KeyExportPolicy Exportable -FriendlyName 'My Agent Dock root' `
  -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(5)

$leaf = New-SelfSignedCertificate -Type CodeSigningCert -Subject $leafSubject `
  -Signer $root -KeyExportPolicy Exportable -FriendlyName 'My Agent Dock signing' `
  -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(2)

$leaf.Thumbprint
Export-Certificate -Cert $root -FilePath .\my-agent-dock-root.cer
```

把 `extension\AgentStatusDock\Package.appxmanifest` 的
`<Identity ... Publisher="..." />` 改成**叶证书的 Subject**（例如 `CN=My Agent Dock Package`，
要和上面对应）。`build.ps1` 会把修改传给生成的 Appx 清单；`Publisher` 必须和叶证书 Subject
完全一致，否则 Add-AppxPackage 会报 `0x800B0109` 等证书错误。

### 3.3 打包与签名

```powershell
.\extension\build.ps1 -Configuration Release -Platform x64 -Package `
  -SigningThumbprint (Get-Item Cert:\CurrentUser\My\$($leaf.Thumbprint)).Thumbprint
```

如果 `signtool` 不在 PATH 里，用 `-SignTool <路径>` 指定。脚本先让它找 `winapp`，也可以
用 `-WinappExe <路径>`。成功后会生成更新后的
`extension\dist\AgentStatusDock-0.1.1-x64.msix`；原来的符号文件不会被自动覆盖。
如果你改了 Publisher，**之前的示例说明和示例 `install.ps1` 就不再适配你的包**。

在**管理员 PowerShell**里信任你自己的根证书（不是示例的证书）：

```powershell
certutil -addstore -f TrustedPeople .\my-agent-dock-root.cer
certutil -addstore -f Root .\my-agent-dock-root.cer
Add-AppxPackage .\extension\dist\AgentStatusDock-0.1.1-x64.msix
```

实测时，Windows 对“自签 CA 签的叶证书”要求根同时存在于机器级 `TrustedPeople` 与 `Root`
才接受这个 MSIX。若你不想动机器信任库，可以在开发机启用 Windows 开发者模式后用
Visual Studio 的 Deploy 或 `Add-AppxPackage -Register <输出目录>\AppxManifest.xml` 注册
未打包的 loose layout（本仓库的测试机当时没有开开发者模式，所以这条备选路径未验证）。

### 3.4 没有完整 Windows SDK 时（可选绕法）

如果 `CsWinRT` 报找不到 Windows SDK，通常是没装 Windows 11 SDK 的 UAP/Windows metadata。
最简单的做法是安装 Windows 11 SDK 10.0.26100 后重试。命令行下也实测过：

- 项目通过 NuGet 还原 `Microsoft.Windows.SDK.BuildTools` 与 `.MSIX`（工程文件已引用）；
- 在 NuGet cache 里找 `microsoft.windows.sdk.net.ref\<version>\winmd`，把该路径通过
  `extension\build.ps1 -WinMdPath <该目录>` 或
  `-p:CsWinRTWindowsMetadata=<该目录>` 传给 MSBuild；
- 用 WinApp CLI 0.9.0 的 `winapp package <staging> --no-sign --output <file.msix>`
  （`build.ps1 -Package` 已封装）。

注意 `makeappx` 直接打出的包在本项目测试的 SignTool 版本里出现过
“This file format cannot be signed because it is not recognized”，所以仓库脚本用了
WinApp CLI 打包；如果你的 SDK 环境 SignTool 能直接签 `makeappx` 输出，也可以自行使用。

## 4. 安装 Agent 适配器

### DSH

1. 打开 DSH 的 Plugins 页面 → 添加本地插件 → 选择仓库里的 `adapters\dsh` 目录并启用；
   或让 DSH 的 agent 用官方的 `plugin_manager install_bundle` 安装这个绝对路径。
2. 打开一个新的 DSH 会话。约 2 秒内应出现
   `%LOCALAPPDATA%\AgentStatusDock\providers\dsh.json`。
3. 检查：

   ```powershell
   node .\bin\agent-status.mjs print
   node .\bin\agent-status.mjs validate "$env:LOCALAPPDATA\AgentStatusDock\providers\dsh.json"
   ```

DSH 插件是 host-only bundle，没有 npm 构建步骤；它用公开的 `agents` 与
`sessionProjections` 服务，以及 `agent/status`、`approval/request`、
`user-questions/request`、`session/event` 等事件。它每 2 秒发 heartbeat，写
`providers\dsh.json`，卸载时写 `offline`。

### Claude Code

1. 确认 `node --version` ≥ 20。Node 也负责运行 hook 脚本，所以安装后不要卸载 Node。
2. 在仓库根目录运行：

   ```powershell
   node .\adapters\claude-code\install.mjs
   ```

   它会合并 16 个 hooks 到 `%USERPROFILE%\.claude\settings.json`，把旧设置备份为
   `settings.json.agent-status-dock-<时间戳>.bak`，不会覆盖已有的 hooks，也不设置
   `statusLine`。脚本只写状态，不向 Claude 输出决策，始终 exit 0。
3. **重新打开** Claude Code 会话（已经打开的会话不会热更新 hooks）。
4. 只开一个简单会话，确认 `providers\claude-code.json` 变成 `idle`/`working` 等状态。
   若没有，先结束会话让它写 offline，再看 hook 错误日志：
   `%LOCALAPPDATA%\AgentStatusDock\adapters\claude-code\hook-errors.log`。
5. 卸载：`node .\adapters\claude-code\install.mjs --uninstall`。

适配器从 Claude Code 的 transcript（`transcript_path`）增量读取模型名、token usage
和 AI 标题；不保存 prompt 文本。任务清单来自 `TodoWrite` 的 `tool_input.todos` 以及
`TaskCreated`/`TaskUpdate`/`TaskCompleted`。

### 管理 CLI

```powershell
node .\bin\agent-status.mjs init             # 初始化目录与 selection.json
node .\bin\agent-status.mjs print            # 查看当前两个工具的摘要
node .\bin\agent-status.mjs validate <file>
node .\bin\agent-status.mjs select <id>      # 切换 Dock 显示（写 selection.json）
node .\bin\agent-status.mjs new-adapter <id> --name "<显示名>"
```

## 5. 卸载

1. 扩展（会提权，移除扩展及示例证书的机器信任）：

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\extension\install.ps1 -Uninstall
   ```

   如果要保留扩展只清理证书，可手动从 `TrustedPeople` 与 `Root` 删除对应的
   `AgentStatusDock-dev.cer`。如果你用自己的证书签了包，示例 `install.ps1` **不会**删你的证书。
2. Claude Code：`node .\adapters\claude-code\install.mjs --uninstall`。
3. DSH：在 Plugins 页面停用／移除 `Agent Status Dock — DSH`。
4. 可选的本地数据：`%LOCALAPPDATA%\AgentStatusDock\`（`providers\`、`selection.json`、
   `adapters\claude-code\`）。删除前请确认没有别的程序在用。

## 6. 故障排查

| 现象 | 检查 |
|---|---|
| Dock 里没有 Agent 状态 | Command Palette 是否在后台运行、Dock 是否在**这块显示器**启用；先 `Reload`，再检查 `Get-AppxPackage -Name AgentStatusDock.Extension`；重新启动 Command Palette 会重读 Dock 布局 |
| 只有“未启动” | 适配器是否启动？`%LOCALAPPDATA%\AgentStatusDock\providers\<id>.json` 是否存在、是否 heartbeat 过期？先用 `agent-status print` |
| `Add-AppxPackage` 报 `0x800B0109` / 根证书不受信任 | 签名证书 Subject 是否和 manifest `Publisher` **完全一致**；根证书是否同时进了 `LocalMachine\Root` 和 `TrustedPeople` |
| `0x87EA0003` 或 manifest reader 失败 | 用本项目 `build.ps1 -Package` 的 WinApp CLI 打包，再用 SignTool 的 `/sha1 <叶证书指纹>` 签名；避免手工拼接不完整的 MSIX |
| `CsWinRT` 报找不到 Windows SDK | 安装 Windows SDK 10.0.26100，或参见 3.4 的 `-WinMdPath` 绕法 |
| 扩展安装成功但加载失败 | 确认 PowerToys 版本支持 Dock band（0.102+）；执行 `Reload` 或重启 PowerToys / Command Palette；检查 `%LOCALAPPDATA%\AgentStatusDock\providers` 中快照格式 |
| Claude Code 不更新 | 确认运行 `node --version` 正常、hook 路径存在于 `settings.json`、已经重开会话；看 `adapters\claude-code\hook-errors.log` |
| Agent 执行显式提权命令时显示“需要操作” | 属预期：Windows UAC 正在等待用户。Claude Code 和 DSH 适配器识别 `Start-Process -Verb RunAs`、`gsudo`、`sudo`、`runas`、`StartInfo.Verb = "RunAs"` 等显式命令；间接 UAC 弹窗可能识别不到，见 `docs/ARCHITECTURE.md` 的“Windows UAC 提权提示” |
| DSH 内部审批弹窗时显示“需要操作” | 属预期：适配器监听持久的 `approval/asked` / `approval/decided` 会话事件，显示 `等待批准：<toolName>`；处理后会恢复 `working`。如果 DSH 更换事件名或自定义答器不写这些事件，需要同步适配器 |
| 选 Claude Code 没立即切换 | 默认 `SingleClickActivates=False`；先点选那一行，再按 Enter。可在 Command Palette 常规设置中开启单击激活 |
| `x-cmdpal://reload` 没反应 | 该链接要在 Command Palette 设置里开启外部 reload；直接运行 `Reload` 命令更简单 |
| 上下文百分比不显示 | 工具尚未返回 usage/context window；不猜值，显示已有 token 数。稍后再看或检查对应工具的版本和日志 |
