[CmdletBinding()]
param([string]$ProfileName='desktop',[string]$PackagePath='',[switch]$NonInteractive,[switch]$SkipProcessCheck,[switch]$RollbackToFree101)
. (Join-Path $PSScriptRoot 'fuel-installer-common.ps1')
try {
  $pkg = Test-FuelPackage $PackagePath $RollbackToFree101.IsPresent
  $ctx = Get-FuelContext $ProfileName $SkipProcessCheck.IsPresent
  $supported=@('0.2.2-rc.5','0.3.0-rc.1','0.3.0-rc.4','0.4.0-rc.2')
  if (!$RollbackToFree101) {
    $detected=([string](& $ctx.CLI --version)).Trim()
    if ($LASTEXITCODE -ne 0 -or $detected -notin $supported) {throw "Harness $detected incompatible. Supported: $($supported -join ', '). Check the Desktop version before installing."}
    Write-Host "[FUEL] Harness $detected"
  }
  $before = @(Get-FuelInstalled $ctx)
  if ($before.Count -gt 1 -or ($before.Count -and ($before[0].Name -cne 'dsh-fuel' -or $before[0].Version -notin @($CandidateVersion,$PreviousCandidateVersion,$FallbackVersion,'1.1.5','1.1.4','1.1.3','1.1.2','1.1.1','1.1.0','1.1.1-rc.3')))) {throw '当前安装不明确或为其他版本；未覆盖。'}
  $backup = Save-FuelBackup $ctx
  Invoke-FuelCli $ctx @('add',$pkg.Path)
  $after = @(Get-FuelInstalled $ctx)
  if ($after.Count -ne 1 -or $after[0].Name -cne 'dsh-fuel' -or $after[0].Version -cne $pkg.Version) {throw "安装后名称、版本或路径核对失败。备份：$backup"}
  Write-Host "[FUEL] 普通版 $($pkg.Version) 已写入 $ProfileName。打开目标宿主的 FUEL，首次使用会显示隐私与开源说明；请核对页面、历史和设置。"
  exit 0
} catch { [Console]::Error.WriteLine("[FUEL] $($_.Exception.Message)"); exit 1 }
