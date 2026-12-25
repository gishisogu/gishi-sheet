# Starts the local web server. Run start.bat instead of this file.
param(
  [int]$Port = 8787,
  # JV-Link comes in 32-bit and 64-bit versions, so both PowerShells are tried in this order.
  [string[]]$Shells = @('SysWOW64', 'Sysnative', 'System32' | ForEach-Object { "$env:SystemRoot\$_\WindowsPowerShell\v1.0\powershell.exe" } | Where-Object { Test-Path $_ }),
  [switch]$NoBrowser,
  # The server starts this same script with -JvLink in another process, which calls JV-Link.
  [switch]$JvLink
)
$ErrorActionPreference = 'Stop'
$options = @{ IgnoreWarnings = $true; TypeDefinition = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Server.cs')) }
if ($PSVersionTable.PSVersion.Major -le 5) { $options.ReferencedAssemblies = 'System', 'System.Core' }
Add-Type @options
if ($JvLink) { [KeibaEv.JvWorker]::Run() }
else { [KeibaEv.Program]::Run((Join-Path (Split-Path $PSScriptRoot) 'public'), $Port, $Shells, $PSCommandPath, -not $NoBrowser) }
