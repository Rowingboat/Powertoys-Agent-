[CmdletBinding()]
param(
    [switch]$Uninstall,
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
$packageName = 'AgentStatusDock.Extension'
$msix = Join-Path $PSScriptRoot 'dist\AgentStatusDock-0.1.0-x64.msix'
$cer = Join-Path $PSScriptRoot 'dist\AgentStatusDock-dev.cer'

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
$isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

# Trusting the self-signed development certificate and registering an app package
# need administrator rights. Re-launch this same script once through the normal
# Windows consent (UAC) prompt. Windows itself shows and validates that prompt.
if (-not $isAdmin) {
    $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'))
    if ($Uninstall) { $arguments += '-Uninstall' }
    if ($NoPause) { $arguments += '-NoPause' }
    Write-Host 'Windows will ask for administrator permission to trust the local dev certificate / install the Command Palette extension...'
    try {
        $process = Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -Verb RunAs -PassThru -Wait -ErrorAction Stop
        exit $process.ExitCode
    } catch {
        Write-Host ('Administrator permission was not granted: ' + $_.Exception.Message)
        exit 1
    }
}

if ($Uninstall) {
    Get-AppxPackage -Name $packageName -ErrorAction SilentlyContinue | Remove-AppxPackage
    if (Test-Path $cer) { certutil.exe -delstore TrustedPeople $cer | Out-Null }
    if (Test-Path $cer) { certutil.exe -delstore Root $cer | Out-Null }
    Write-Host 'Removed the Agent Status Dock extension and its development certificate from the machine trust stores.'
    if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null }
    exit 0
}

if (-not (Test-Path $msix)) { throw "MSIX not found: $msix" }
if (-not (Test-Path $cer)) { throw "Development certificate not found: $cer" }

certutil.exe -addstore -f TrustedPeople $cer | Out-Null
if ($LASTEXITCODE -ne 0) { throw "certutil -addstore failed with exit $LASTEXITCODE" }
certutil.exe -addstore -f Root $cer | Out-Null
if ($LASTEXITCODE -ne 0) { throw "certutil -addstore Root failed with exit $LASTEXITCODE" }
Add-AppxPackage -Path $msix -ErrorAction Stop
Write-Host ''
Write-Host 'Agent Status Dock extension installed.'
Write-Host 'Next: open PowerToys Command Palette, run "Reload", enable Dock, and add the "Agent 状态" band in Edit Dock.'
if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null }
