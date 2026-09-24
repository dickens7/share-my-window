#Requires -Version 5.1
<#
.SYNOPSIS
Create/update or remove a narrowly scoped Share My Window firewall rule.
.EXAMPLE
.\scripts\configure-firewall.ps1 -WhatIf
.EXAMPLE
.\scripts\configure-firewall.ps1 -Port 18787
.EXAMPLE
.\scripts\configure-firewall.ps1 -Port 18787 -Remove
.NOTES
Run mutations in an Administrator PowerShell. No automatic elevation, no global
firewall disable, no certificate installation and no network-category changes.
Default profiles include Public for Windows LANs classified as Public; source
addresses are still restricted to LocalSubnet and the exact executable path.
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Medium')]
param(
    [ValidateRange(1, 65535)] [int] $Port = 18787,
    [string] $ProgramPath,
    [ValidateSet('Any', 'Domain', 'Private', 'Public')] [string[]] $Profile = @('Any'),
    [ValidateNotNullOrEmpty()] [string[]] $RemoteAddress = @('LocalSubnet'),
    [switch] $Remove
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
if (-not $ProgramPath) {
    $ProgramPath = Join-Path $root 'share-my-window.exe'
    if (-not (Test-Path -LiteralPath $ProgramPath -PathType Leaf)) {
        $ProgramPath = Join-Path $root 'target\release\share-my-window.exe'
    }
}
$ProgramPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ProgramPath)
if (-not $Remove -and -not (Test-Path -LiteralPath $ProgramPath -PathType Leaf)) {
    throw "Executable not found: $ProgramPath. Build cargo release or supply -ProgramPath."
}
if ([IO.Path]::GetFileName($ProgramPath) -ine 'share-my-window.exe') {
    throw 'ProgramPath must name share-my-window.exe; this script does not open ports for other programs.'
}
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $hash = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($ProgramPath.ToLowerInvariant())))).Replace('-', '').Substring(0, 12)
} finally { $sha.Dispose() }
$name = "ShareMyWindow-TCP-$Port-$hash"
$group = 'Share My Window'
$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $WhatIfPreference -and -not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Administrator permission is required. Open PowerShell as administrator, or first preview with -WhatIf.'
}
$existing = Get-NetFirewallRule -PolicyStore PersistentStore -Name $name -ErrorAction SilentlyContinue
if ($existing -and $existing.Group -ne $group) {
    throw "Refusing to modify a rule not owned by this script: $name"
}
if ($Remove) {
    if ($existing -and $PSCmdlet.ShouldProcess($name, 'Remove only this program/port firewall rule')) {
        Remove-NetFirewallRule -PolicyStore PersistentStore -Name $name
        Write-Output "Removed $name"
    } elseif (-not $existing) {
        Write-Output "Rule already absent: $name"
    }
    return
}
$summary = "TCP $Port; program=$ProgramPath; sources=$($RemoteAddress -join ','); profiles=$($Profile -join ',')"
if (-not $PSCmdlet.ShouldProcess($summary, 'Allow inbound Share My Window signaling')) { return }
$options = @{
    PolicyStore = 'PersistentStore'; Name = $name
    Direction = 'Inbound'; Action = 'Allow'; Enabled = 'True'
    Profile = $Profile; Protocol = 'TCP'; LocalPort = "$Port"
    LocalAddress = 'Any'; RemoteAddress = $RemoteAddress; RemotePort = 'Any'
    Program = $ProgramPath; EdgeTraversalPolicy = 'Block'
    Description = 'Share My Window signaling. Scoped to this executable, TCP port and configured source subnets.'
}
if ($existing) {
    Set-NetFirewallRule @options | Out-Null
} else {
    New-NetFirewallRule @options -DisplayName "Share My Window - TCP $Port - LAN ($hash)" -Group $group | Out-Null
}
$rule = Get-NetFirewallRule -PolicyStore PersistentStore -Name $name
$ports = $rule | Get-NetFirewallPortFilter
$addresses = $rule | Get-NetFirewallAddressFilter
$application = $rule | Get-NetFirewallApplicationFilter
[PSCustomObject]@{
    Name = $rule.Name; Enabled = "$($rule.Enabled)"; Direction = "$($rule.Direction)"
    Action = "$($rule.Action)"; Profile = "$($rule.Profile)"
    Protocol = "$($ports.Protocol)"; LocalPort = $ports.LocalPort
    RemoteAddress = $addresses.RemoteAddress; Program = $application.Program
}
