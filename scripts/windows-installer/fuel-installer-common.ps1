# Windows PowerShell 5.1+. This file runs only through the entry scripts.
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$CandidateVersion = '1.1.7'
$PreviousCandidateVersion = '1.1.6'
$FallbackVersion = '1.0.1'
$FallbackSHA = 'c06ccadb2cf4ab2b3356e48fb8472505144a247a8caae7436bc1a915f8898c39'

function Assert-PlainPath([string]$Path) {
  # Reject junctions/symlinks in the existing path or its parents.
  $p = [IO.Path]::GetFullPath($Path)
  while ($p) {
    if (Test-Path -LiteralPath $p) {
      $it = Get-Item -Force -LiteralPath $p
      if ($it.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "路径含链接，未修改：$p" }
    }
    $p = [IO.Path]::GetDirectoryName($p)
  }
}
function Get-FuelContext([string]$ProfileName, [bool]$SkipProcessCheck) {
  if ($ProfileName -notmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$') { throw '无效的 profile 名称' }
  if ($ProfileName -eq 'desktop') {
    if ($SkipProcessCheck) { throw 'desktop 不支持跳过关闭检查。' }
    if (Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue) { throw '请保存工作并正常退出 DeepSeek Harness，再执行。不强制关闭进程。' }
  }
  $root = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
  if (![IO.Path]::IsPathRooted($root)) {throw 'DSH_HOME 须为绝对路径。'}
  $root = [IO.Path]::GetFullPath($root)
  $pd = Join-Path $root "profiles\$ProfileName"
  Assert-PlainPath $pd
  $cliPaths = @()
  if ($env:DSH_CLI) { $cliPaths = @($env:DSH_CLI) }
  else {
    foreach ($base in @($env:LOCALAPPDATA, $env:ProgramFiles)) {
      if ($base) {
        $rel = if ($base -eq $env:LOCALAPPDATA) { 'Programs\DeepSeek Harness' } else {'DeepSeek Harness'}
        $cliPaths += Join-Path $base "$rel\resources\runtime\cli\bin\dsh.cmd"
      }
    }
    $cmd = Get-Command 'dsh.cmd' -ErrorAction SilentlyContinue
    if ($cmd) { $cliPaths += $cmd.Source }
  }
  $cli = $cliPaths | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
  if (!$cli) { throw '找不到 Harness CLI，请检查官方安装或 DSH_CLI。' }
  [PSCustomObject]@{Root=$root; Profile=$pd; Name=$ProfileName; CLI=(Get-Item -LiteralPath $cli).FullName}
}
function Test-FuelPackage([string]$PackagePath,[bool]$Rollback) {
  $ver = if ($Rollback) { $FallbackVersion } else { $CandidateVersion }
  $name = "dsh-fuel-$ver.tgz"
  if (!$PackagePath) { $PackagePath = Join-Path $PSScriptRoot $name }
  $pkg = Get-Item -LiteralPath $PackagePath -ErrorAction Stop
  if ($pkg.PSIsContainer -or $pkg.Name -cne $name) { throw "只接受指定普通版安装包：$name" }
  Assert-PlainPath $pkg.FullName
  if ($Rollback) { $expected = $FallbackSHA }
  else {
    $manifest = Join-Path $pkg.DirectoryName 'SHA256SUMS.txt'
    $pattern = '^(?<sha>[0-9a-fA-F]{64})\s+\*?' + [regex]::Escape($name) + '$'
    $sums = @(Get-Content -LiteralPath $manifest -Encoding UTF8 | Where-Object { $_ -cmatch $pattern })
    if ($sums.Count -ne 1) { throw 'SHA256SUMS.txt 中须有唯一、完全匹配的安装包记录。' }
    $expected = $sums[0].Substring(0,64)
  }
  if ((Get-FileHash -LiteralPath $pkg.FullName -Algorithm SHA256).Hash -ne $expected) {throw 'SHA-256 校验失败，未运行安装。'}
  # Git and Windows can both expose tar.exe. Use only the native archive reader.
  $tar = Join-Path ([Environment]::SystemDirectory) 'tar.exe'
  if ([Environment]::Is64BitOperatingSystem -and ![Environment]::Is64BitProcess) {
    $tar = Join-Path $env:SystemRoot 'Sysnative\tar.exe'
  }
  if (!(Test-Path -LiteralPath $tar -PathType Leaf)) {throw 'Windows tar.exe is required to verify the package.'}
  $json = & $tar -xOf $pkg.FullName 'package/package.json'
  if ($LASTEXITCODE -ne 0 -or !$json) {throw '不能验证包内 package.json。'}
  $id = ($json -join [Environment]::NewLine) | ConvertFrom-Json
  if ($id.name -cne 'dsh-fuel' -or $id.version -cne $ver) {throw '包内名称或版本不符。'}
  [PSCustomObject]@{Path=$pkg.FullName;Version=$ver}
}
function Get-FuelInstalled($Context) {
  foreach ($item in @('node_modules\dsh-fuel','plugins\node_modules\dsh-fuel')) {
    $p = Join-Path $Context.Profile "$item\package.json"
    if (Test-Path -LiteralPath $p -PathType Leaf) {
      Assert-PlainPath $p
      $id = Get-Content -LiteralPath $p -Raw -Encoding UTF8 | ConvertFrom-Json
      [PSCustomObject]@{Path=$p;Name=$id.name;Version=$id.version}
    }
  }
}
function Copy-FuelItem([string]$Source,[string]$Destination) {
  $it=Get-Item -LiteralPath $Source -Force
  if ($it.Attributes -band [IO.FileAttributes]::ReparsePoint) {throw "备份拒绝链接：$Source"}
  if ($it.PSIsContainer) {
    [void][IO.Directory]::CreateDirectory($Destination)
    foreach ($child in @(Get-ChildItem -LiteralPath $Source -Force -ErrorAction Stop)) {
      Copy-FuelItem $child.FullName (Join-Path $Destination $child.Name)
    }
  } else {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Destination))
    [IO.File]::Copy($Source,$Destination,$false)
  }
}
function Save-FuelBackup($Context) {
  # Only allowlisted personal files/configuration, not other plugin or enterprise data.
  $root = Join-Path $Context.Root 'fuel-backups'
  Assert-PlainPath $root
  # Keep destination short on Windows PowerShell 5.1. The profile + timestamp
  # are metadata, not part of the directory name. Never reuse a directory.
  [void][IO.Directory]::CreateDirectory($root)
  do {
    $dest = Join-Path $root ([guid]::NewGuid().ToString('N').Substring(0,12))
  } while (Test-Path -LiteralPath $dest)
  [void](New-Item -ItemType Directory -Path $dest -ErrorAction Stop)
  $manifest = Join-Path $dest 'backup-scope.json'
  $summary = [ordered]@{profile=$Context.Name;createdAt=(Get-Date).ToString('o');complete=$false;copied=@();current=$null}
  $utf8=[Text.UTF8Encoding]::new($false)
  [IO.File]::WriteAllText($manifest,($summary | ConvertTo-Json -Depth 4),$utf8)
  $items = @('plugins.json','cordis.yml','cordis.yaml','cordis.json','cordis.patch.yml','package.json','package-lock.json','pnpm-lock.yaml','pnpm-workspace.yaml','npm-shrinkwrap.json','dsh-fuel','dsh-fuel-reuse','dsh-fuel-personal','node_modules\dsh-fuel','plugins\node_modules\dsh-fuel')
  $covered = @()
  try {
    foreach ($item in $items) {
      $source = Join-Path $Context.Profile $item
      if (Test-Path -LiteralPath $source) {
        $summary.current=$item
        [IO.File]::WriteAllText($manifest,($summary | ConvertTo-Json -Depth 4),$utf8)
        Assert-PlainPath $source
        Copy-FuelItem $source (Join-Path $dest $item)
        $covered += $item
        $summary.copied=@($covered)
      }
    }
    $summary.current=$null
    # Write the success marker only when every allowlisted item was copied.
    $summary.complete=$true
    $pending=Join-Path $dest 'backup-scope.tmp'
    [IO.File]::WriteAllText($pending,($summary | ConvertTo-Json -Depth 4),$utf8)
    [IO.File]::Replace($pending,$manifest,(Join-Path $dest 'backup-scope.previous.tmp'))
  } catch {
    $summary.complete=$false
    $summary.copied=@($covered)
    try {[IO.File]::WriteAllText($manifest,($summary | ConvertTo-Json -Depth 4),$utf8)} catch {}
    throw "备份未完成，未调用安装或卸载命令；请保留部分现场 $dest，检查磁盘空间、文件占用、目标路径长度：$($_.Exception.Message)"
  }
  Write-Host "[FUEL] 备份已完成（$($covered.Count) 项）；位置：$dest"
  $dest
}
function Invoke-FuelCli($Context,[string[]]$Operation) {
  $cli=$Context.CLI
  & $cli plugin --profile $Context.Name @Operation | Out-Host
  if ($LASTEXITCODE -ne 0) {throw "Harness CLI 返回 $LASTEXITCODE。保留备份和失败现场；不会自动还原整份配置。"}
}
