[CmdletBinding()]
param([string]$ProfileName='desktop',[switch]$NonInteractive,[switch]$SkipProcessCheck)
. (Join-Path $PSScriptRoot 'fuel-installer-common.ps1')
try {
  $ctx=Get-FuelContext $ProfileName $SkipProcessCheck.IsPresent
  $before=@(Get-FuelInstalled $ctx)
  if ($before.Count -ne 1 -or $before[0].Name -cne 'dsh-fuel' -or $before[0].Version -notin @($CandidateVersion,$PreviousCandidateVersion,$FallbackVersion,'1.1.5','1.1.4','1.1.3','1.1.2','1.1.1','1.1.0','1.1.1-rc.3')) {throw '未找到唯一、可识别的普通版；未卸载。'}
  if (!$NonInteractive -and (Read-Host "仅移除 $ProfileName 的 FUEL 插件，保留历史。输入 Y 继续") -notin @('y','yes')) {Write-Host '已取消。'; exit 0}
  $backup=Save-FuelBackup $ctx
  Invoke-FuelCli $ctx @('remove','dsh-fuel')
  if (@(Get-FuelInstalled $ctx).Count -ne 0) {throw "CLI 后仍找到插件。请保留现场与备份：$backup"}
  Write-Host "[FUEL] 已核对插件移除。脚本不主动清理个人历史、备份或其他插件。"
  exit 0
} catch { [Console]::Error.WriteLine("[FUEL] $($_.Exception.Message)"); exit 1 }
