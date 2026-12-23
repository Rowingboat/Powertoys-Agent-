# Third-party notices

This project is MIT-licensed (see `LICENSE`). It builds on and redistributes the
following third-party components. Full license texts supplied by their packages
are in `THIRD-PARTY-NOTICES/`.

PowerToys, Windows and Microsoft are trademarks of the Microsoft group of
companies. This is an independent project and is not affiliated with, sponsored
by, or endorsed by Microsoft.

## Microsoft.PowerToys Command Palette extension template and SDK

- **Microsoft.CommandPalette.Extensions** / **Microsoft.CommandPalette.Extensions.Toolkit**
  0.11.260520004 — MIT — <https://github.com/microsoft/PowerToys>
- PowerToys Command Palette extension template (`Assets/*.png`, project/manifest
  scaffolding, build conventions) — MIT — Copyright (c) Microsoft Corporation.
- `AgentStatusDock/Assets/StoreLogo.png`, `Square44x44Logo*.png`, `Square150x150Logo*.png`,
  `Wide310x150Logo*.png`, `SplashScreen*.png`, `LockScreenLogo*.png` come from the
  official PowerToys extension template and are redistributed under its MIT license.

The MIT text for Microsoft.CommandPalette.Extensions (from the package metadata,
`license=https://licenses.nuget.org/MIT`) is reproduced below:

```
MIT License

Copyright (c) Microsoft Corporation. All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Binaries included in the sample MSIX

| Component | Version | License | Source |
|---|---|---|---|
| Microsoft.CommandPalette.Extensions / Toolkit | 0.11.260520004 | MIT | <https://github.com/microsoft/PowerToys> |
| Microsoft.Windows.CsWinRT (`WinRT.Runtime.dll`, cswinrt build tool) | 2.3.1 | MIT; NOTICE included | <https://github.com/microsoft/cswinrt> |
| Shmuelie.WinRTServer | 2.1.1 | MIT | <https://www.nuget.org/packages/Shmuelie.WinRTServer> |
| Microsoft.Windows.SDK.NET.Ref (Microsoft.Windows.SDK.NET.dll) | 10.0.26100.87 (stable) | Microsoft Windows SDK license (redistributable code terms) | <https://www.nuget.org/packages/Microsoft.Windows.SDK.NET.Ref/10.0.26100.87/license> |
| Microsoft.Windows.SDK.BuildTools.MSIX (build/packaging tool, not shipped in the MSIX) | 1.7.251221100 | Microsoft SDK license; NOTICE and SDK text included | <https://www.nuget.org/packages/Microsoft.Windows.SDK.BuildTools.MSIX> |
| Microsoft.Windows.SDK.BuildTools (build tool, not shipped in the MSIX) | 10.0.26100.9169 | Microsoft Windows SDK license | <https://www.nuget.org/packages/Microsoft.Windows.SDK.BuildTools> |

The package metadata license URLs for the SDK-related packages are:
<https://aka.ms/WinSDKLicenseURL> and <https://www.nuget.org/packages/Microsoft.Windows.SDK.BuildTools.MSIX>.

Microsoft's Windows SDK **REDIST.TXT** list explicitly permits distributing the
`Microsoft.Windows.SDK.NET.Ref` package files unmodified as part of a program:
<https://learn.microsoft.com/en-us/legal/windows-sdk/redist>. The sample MSIX
contains the unmodified runtime DLLs from the stable package. A copy of the
stable Windows SDK license is included at
`THIRD-PARTY-NOTICES/Microsoft.Windows.SDK.LICENSE.rtf`.

Files adapted from the PowerToys extension template carry a Microsoft copyright
and MIT-license header; the template assets are covered by the notice above and by
`THIRD-PARTY-NOTICES/Microsoft.PowerToys.LICENSE.txt`.

Earlier revisions of this project used `Microsoft.Windows.SDK.NET.Ref 10.0.26100.68-preview`,
whose Preview SDK license does not grant redistribution rights. The public build now uses
the stable `10.0.26100.87` reference package; do not rebuild the public MSIX with the preview
version.

## Build- and runtime-adjacent tools (not part of this repository)

- **.NET 10 SDK** — MIT — <https://github.com/dotnet/sdk>
- **WinApp CLI 0.9.0** — MIT — <https://github.com/microsoft/winappCli>
- **Node.js** — MIT-style — <https://nodejs.org>
- **DeepSeek Harness** and **Claude Code** are separate products; this repository only
  reads/publishes status for them and does not redistribute their software.

See `THIRD-PARTY-NOTICES/` for the MIT text of PowerToys, the supplied third-party
license texts, and the stable Microsoft Windows SDK license text. This notice is
informational, not legal advice; the license text shipped with each dependency
controls that dependency.
