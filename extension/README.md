# Command Palette extension

`AgentStatusDock/` is a C# out-of-proc PowerToys Command Palette extension. It
shows one dynamic Dock band, a detail page, and the provider picker. It contains
**no Agent-specific code**: DSH, Claude Code and future tools are JSON snapshots.

For the user-facing install path see [`../docs/INSTALL.md`](../docs/INSTALL.md);
for the overall design see [`../docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md).

## Source map

| file | role |
|---|---|
| `AgentStatusDockExtension.cs` | `IExtension` COM class; GUID must match the manifest |
| `Program.cs` | WinRT out-of-proc server entry point |
| `AgentStatusDockCommandsProvider.cs` | top-level command + the single `WrappedDockItem` band |
| `AgentStatusStore.cs` | polls `%LOCALAPPDATA%\AgentStatusDock` every 750 ms; selection and heartbeat expiry |
| `AgentStatusBandItem.cs` | the dynamic Dock row |
| `AgentDetailPage.cs` | detail rows and provider picker |
| `StatusText.cs` | Chinese labels, formatting, state glyphs, display rules |
| `Models.cs`, `AgentStatusJsonContext.cs` | DTOs and `System.Text.Json` source generation |

## Build from source

Prerequisites and the full explanation are in [`../docs/INSTALL.md`](../docs/INSTALL.md).
In short, install the .NET 10 SDK and the Windows 11 SDK / MSIX tooling, then:

```powershell
dotnet build .\extension\AgentStatusDock\AgentStatusDock.csproj `
  -c Release -p:Platform=x64 -p:RuntimeIdentifier=win-x64
dotnet run --project .\extension\tests\AgentStatusDock.Tests.csproj -c Release
```

`extension/build.ps1` wraps the build, tests, optional MSIX packaging and optional
signing:

```powershell
.\extension\build.ps1 -Configuration Release -Platform x64 -Package
```

Useful parameters:

- `-WinMdPath <dir>`: feed a WinMD folder from a NuGet Windows SDK reference pack
  to CsWinRT when a normal Windows SDK install is missing.
- `-WinappExe <path>`: WinApp CLI used for MSIX packaging (the official CLI is
  available from `https://github.com/microsoft/winappCli/releases`; version 0.9.0
  was tested).
- `-SigningThumbprint <hex>` and optional `-SignTool <path>`: sign the packaged
  MSIX with a code-signing certificate already in `Cert:\CurrentUser\My`.
- `-SkipTests`: skip the C# checks (not recommended for releases).

The project sets `DebugType=none`, `DebugSymbols=false` and a neutral `PathMap` in
Release. This keeps local source paths and PDB debug-directory data out of the
published binary. Use a **Release** build for anything you publish.

MSBuild writes `AppxManifest.xml` and `resources.pri` but does not copy the
`Assets` directory into the build output; `build.ps1 -Package` copies `Assets/` into
the staging folder explicitly. The staged payload is:

`AgentStatusDock.exe`, `.dll`, `.deps.json`, `.runtimeconfig.json`,
`AppxManifest.xml`, `resources.pri`, `Microsoft.CommandPalette.Extensions.dll`,
`Microsoft.CommandPalette.Extensions.Toolkit.dll`, `Microsoft.CommandPalette.Extensions.winmd`,
`Microsoft.Windows.SDK.NET.dll`, `Shmuelie.WinRTServer.dll`, `WinRT.Runtime.dll`, `Assets/`.

## Signing / manifest invariants

- COM class id: `D0D4BFCF-6DC2-4EFE-89DF-8A8EB66ED13F` (must equal the manifest `ClassId`).
- The package is an extension only. `<uap:VisualElements ... AppListEntry="none">` in
  `Package.appxmanifest` keeps it out of the Start menu while Windows Settings → Apps →
  Installed apps still lists it for management/uninstall. Keep the `<Application>` entry and
  its COM/app-extension declarations; `AppListEntry` hides the icon, it doesn't remove the app.
- `Package.appxmanifest` `Publisher` must exactly equal the **leaf** code-signing
  certificate subject. The sample package uses `CN=AgentStatusDock Package`.
- A self-signed leaf needs a trusted root. In our test the root was a local CA
  (`CN=AgentStatusDock, O=AgentStatusDock, L=Local, S=Local, C=US`) and Windows
  accepted the package only after the root was trusted in **both**
  `LocalMachine\Root` and `LocalMachine\TrustedPeople`. The public root
  certificate for the sample package is `dist/AgentStatusDock-dev.cer`.
- Prefer your own certificate. If you replace it, update the manifest `Publisher`,
  rebuild, repack, sign, and change `install.ps1` to trust your root certificate.
  The sample `install.ps1` installs the sample `dist` package and trusts the sample
  root; it is a convenience for inspecting the workflow, not a requirement.
- For Store or general distribution, use a trusted code-signing certificate or
  Store identity. Self-signed packages are for local testing.

## Install / debug

`dist/AgentStatusDock-0.1.1-x64.msix` is the author's signed sample package;
`dist/AgentStatusDock-dev.cer` is its public root. The sample `install.ps1` runs one
UAC elevation, adds the root to the two machine stores, and calls
`Add-AppxPackage`. Afterwards run `Reload` in Command Palette, enable Dock in its
settings, and add **Agent 状态** in Dock edit mode.

For extension development, Visual Studio can deploy the project's loose MSIX layout.
Without developer mode, a signed MSIX is required. The build is a plain .NET
console/WinRT server, not a WinUI XAML application.
