[CmdletBinding()]
param(
    [switch]$Package,
    [switch]$SkipTests,
    [string]$Configuration = 'Release',
    [ValidateSet('x64', 'ARM64')][string]$Platform = 'x64',
    [string]$WinMdPath = '',
    [string]$WinappExe = '',
    [string]$SigningThumbprint = '',
    [string]$SignTool = ''
)

# Builds the Command Palette extension. Install the prerequisites listed in
# ../docs/INSTALL.md first. `-Package` additionally needs WinApp CLI (0.9.x) and,
# for signing, signtool + a code-signing cert in Cert:\CurrentUser\My.
$ErrorActionPreference = 'Stop'
$extensionRoot = $PSScriptRoot
$project = Join-Path $extensionRoot 'AgentStatusDock\AgentStatusDock.csproj'
$projectDir = Split-Path -Parent $project
$rid = if ($Platform -eq 'x64') { 'win-x64' } else { 'win-arm64' }

$dotnet = Get-Command dotnet -ErrorAction SilentlyContinue
if (-not $dotnet) { throw 'dotnet was not found on PATH. Install the .NET 10 SDK first (see docs/INSTALL.md).' }
$dotnetExe = $dotnet.Source

$buildArgs = @('build', $project, '-c', $Configuration, ('-p:Platform=' + $Platform), ('-p:RuntimeIdentifier=' + $rid), '--nologo', '-v:minimal')
if ($WinMdPath) {
    if (-not (Test-Path $WinMdPath)) { throw "WinMdPath not found: $WinMdPath" }
    $buildArgs += ('-p:CsWinRTWindowsMetadata=' + $WinMdPath)
}
& $dotnetExe @buildArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (-not $SkipTests) {
    & $dotnetExe run --project (Join-Path $extensionRoot 'tests\AgentStatusDock.Tests.csproj') -c $Configuration --nologo
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (-not $Package) { return }

$buildDir = Join-Path $projectDir "bin\$Platform\$Configuration\net10.0-windows10.0.26100.0\$rid"
$artifacts = Join-Path $extensionRoot 'artifacts'
$stage = Join-Path $artifacts 'stage'
if (Test-Path $artifacts) { Remove-Item -Recurse -Force $artifacts }
New-Item -ItemType Directory -Force -Path $stage | Out-Null

# MSBuild does not copy Assets/ to the output folder; AppxManifest references them.
$payload = @(
    'AgentStatusDock.exe', 'AgentStatusDock.dll', 'AgentStatusDock.deps.json', 'AgentStatusDock.runtimeconfig.json',
    'AppxManifest.xml', 'resources.pri', 'Microsoft.CommandPalette.Extensions.dll',
    'Microsoft.CommandPalette.Extensions.Toolkit.dll', 'Microsoft.CommandPalette.Extensions.winmd',
    'Microsoft.Windows.SDK.NET.dll', 'Shmuelie.WinRTServer.dll', 'WinRT.Runtime.dll'
)
foreach ($name in $payload) {
    $from = Join-Path $buildDir $name
    if (-not (Test-Path $from)) { throw "Build output is missing $from. Build first and check the output directory." }
    Copy-Item -LiteralPath $from -Destination (Join-Path $stage $name) -Force
}
Copy-Item -LiteralPath (Join-Path $projectDir 'Assets') -Destination $stage -Recurse -Force

# Include the notices inside the MSIX itself, so a standalone copy of the package
# still carries the MIT / Microsoft SDK attribution it is distributed with.
$repoRoot = Split-Path -Parent $extensionRoot
$licenses = Join-Path $stage 'Licenses'
New-Item -ItemType Directory -Force -Path $licenses | Out-Null
foreach ($name in 'LICENSE', 'THIRD-PARTY-NOTICES.md') {
    $from = Join-Path $repoRoot $name
    if (-not (Test-Path $from)) { throw "Required license notice is missing: $from" }
    Copy-Item -LiteralPath $from -Destination (Join-Path $licenses $name) -Force
}
Copy-Item -LiteralPath (Join-Path $repoRoot 'THIRD-PARTY-NOTICES') -Destination (Join-Path $licenses 'THIRD-PARTY-NOTICES') -Recurse -Force

if (-not $WinappExe) {
    $cmd = Get-Command winapp -ErrorAction SilentlyContinue
    if ($cmd) { $WinappExe = $cmd.Source }
}
if (-not $WinappExe -or -not (Test-Path $WinappExe)) {
    throw 'WinApp CLI not found. Install it (winget install Microsoft.WinAppCli --source winget) or pass -WinappExe <path>. See docs/INSTALL.md.'
}
if (-not $env:WINAPP_CLI_CACHE_DIRECTORY) {
    $env:WINAPP_CLI_CACHE_DIRECTORY = Join-Path ([IO.Path]::GetTempPath()) 'powertoys-agent-winapp-cache'
}
$env:WINAPP_CLI_UPDATE_CHECK = '0'
$env:WINAPP_CLI_TELEMETRY_OPTOUT = '1'
$unsigned = Join-Path $artifacts "AgentStatusDock-0.1.0-$Platform-unsigned.msix"
& $WinappExe package $stage --no-sign --output $unsigned
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$finalDir = Join-Path $extensionRoot 'dist'
New-Item -ItemType Directory -Force -Path $finalDir | Out-Null
$final = Join-Path $finalDir "AgentStatusDock-0.1.0-$Platform.msix"

if ($SigningThumbprint) {
    if (-not $SignTool) {
        $cmd = Get-Command signtool.exe -ErrorAction SilentlyContinue
        if ($cmd) { $SignTool = $cmd.Source }
        if (-not $SignTool) {
            $kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
            $candidate = Get-ChildItem $kits -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue |
                Where-Object { $_.FullName -match '\\x64\\' } | Sort-Object FullName -Descending | Select-Object -First 1
            if ($candidate) { $SignTool = $candidate.FullName }
        }
    }
    if (-not $SignTool -or -not (Test-Path $SignTool)) { throw 'signtool.exe not found. Use a Developer PowerShell or pass -SignTool <path>.' }
    $thumb = $SigningThumbprint.Replace(' ', '').ToUpperInvariant()
    & $SignTool sign /fd SHA256 /sha1 $thumb /d 'Agent Status Dock' $unsigned
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Copy-Item -LiteralPath $unsigned -Destination $final -Force
} else {
    Copy-Item -LiteralPath $unsigned -Destination $final -Force
    Write-Warning 'Packaged without signing. Use -SigningThumbprint <cert thumbprint> before installing with Add-AppxPackage or deploy it from Visual Studio.'
}
Write-Host "Packaged: $final"
