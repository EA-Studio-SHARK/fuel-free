param([ValidateSet('install','uninstall')][string]$Action)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
& (Join-Path $PSScriptRoot "$Action-fuel.ps1") -NonInteractive
exit $LASTEXITCODE
