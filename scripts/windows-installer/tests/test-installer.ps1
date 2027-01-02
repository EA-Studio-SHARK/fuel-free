# Independent offline contract test. No real CLI invocation. Retains synthetic fixture + log.
[CmdletBinding()]param([string]$Free101Package='')
$ErrorActionPreference='Stop'
$tools=Split-Path $PSScriptRoot -Parent
$tmp=Join-Path ([IO.Path]::GetTempPath()) ('fuel-installer-test-'+[guid]::NewGuid().ToString('N'))
$tmp=Join-Path $tmp 'nested-path-reproduction'
if ($tmp.Length -lt 106) { $tmp=Join-Path $tmp ('x'*(106-$tmp.Length)) }
[void][IO.Directory]::CreateDirectory($tmp)
$utf8=[Text.UTF8Encoding]::new($false)
function Put([string]$P,[string]$V){[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($P));[IO.File]::WriteAllText($P,$V,$utf8)}
function Assert([bool]$Good,[string]$What){if (!$Good){throw $What};Write-Output "PASS $What"}
$install=Join-Path $tools 'install-fuel.ps1'
$remove=Join-Path $tools 'uninstall-fuel.ps1'
$oldHome=$env:DSH_HOME; $oldCli=$env:DSH_CLI; $oldTest=$env:FUEL_TEST_ROOT; $oldProfile=$env:FUEL_TEST_PROFILE
try {
  $env:FUEL_TEST_ROOT=$tmp
  $env:FUEL_TEST_PROFILE='dotqa-isolated-c67533dbca4d434c9505cd7db68375fd'
  $env:DSH_HOME=Join-Path $tmp 'dsh'
  $env:DSH_CLI=Join-Path $tmp 'mock-cli.ps1'
  $prof=Join-Path $env:DSH_HOME ('profiles\'+$env:FUEL_TEST_PROFILE)
  foreach($f in @('cordis.yml','cordis.patch.yml','pnpm-lock.yaml','pnpm-workspace.yaml','dsh-fuel\synthetic-data.txt','node_modules\other\fixture.txt')){Put (Join-Path $prof $f) "synthetic-$f"}
  Put (Join-Path $prof 'node_modules\dsh-fuel\package.json') '{"name":"dsh-fuel","version":"1.0.1"}'
  Put (Join-Path $prof 'node_modules\dsh-fuel\scripts\windows-installer\fuel-installer-common.ps1') 'synthetic deep fixture'
  $deep='node_modules\dsh-fuel\scripts\windows-installer\fuel-installer-common.ps1'
  $oldPath=Join-Path $env:DSH_HOME ("fuel-backups\20261231-200420-$env:FUEL_TEST_PROFILE-{0}\$deep" -f ('a'*32))
  # The original QA profile name was dotqa-isolated; with its GUID folder
  # suffix the old calculated path length is reduced by 33 chars.
  $oldPath=Join-Path $env:DSH_HOME "fuel-backups\20261231-200420-dotqa-isolated-c67533dbca4d434c9505cd7db68375fd\$deep"
  $newPath=Join-Path $env:DSH_HOME "fuel-backups\123456789abc\$deep"
  Assert ($oldPath.Length -gt 260 -and $newPath.Length -lt 260) "old backup destination $($oldPath.Length) chars; compact $($newPath.Length)"
  $mock=@'
$ErrorActionPreference='Stop'
if($args[0] -eq '--version'){if($env:FUEL_MOCK_VERSION){Write-Output $env:FUEL_MOCK_VERSION}else{Write-Output '0.3.0-rc.4'};exit 0}
$root=[IO.Path]::GetFullPath($env:FUEL_TEST_ROOT)
$homePath=[IO.Path]::GetFullPath($env:DSH_HOME)
if($root -ne $PSScriptRoot -or $homePath -ne (Join-Path $root 'dsh') -or $args[0] -ne 'plugin' -or $args[1] -ne '--profile' -or $args[2] -ne $env:FUEL_TEST_PROFILE){exit 79}
$target=Join-Path $homePath ('profiles\'+$env:FUEL_TEST_PROFILE+'\node_modules\dsh-fuel\package.json')
$mode=$args[3]
Add-Content -LiteralPath (Join-Path $root 'calls.txt') -Value $mode
if(Test-Path (Join-Path $root 'fail')){exit 37}
if($mode -eq 'add'){
  $v=if([IO.Path]::GetFileName($args[4]) -ceq 'dsh-fuel-1.0.1.tgz'){'1.0.1'}else{'1.1.7'}
  [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
  [IO.File]::WriteAllText($target,('{"name":"dsh-fuel","version":"'+$v+'"}'))
}elseif($mode -eq 'remove' -and $args[4] -eq 'dsh-fuel'){
  [IO.File]::Delete($target)
}else{exit 78}
exit 0
'@
  Put $env:DSH_CLI $mock
  $pkg=Join-Path $tmp 'dsh-fuel-1.1.7.tgz'
  $manifest=Join-Path $tmp 'SHA256SUMS.txt'
  Put (Join-Path $tmp 'pkg\package\package.json') '{"name":"dsh-fuel","version":"1.1.7"}'
  & tar.exe -czf $pkg -C (Join-Path $tmp 'pkg') package
  if($LASTEXITCODE){throw 'tar failed'}
  # Reproduce multiple tar.exe resolutions without depending on a Git installation.
  $oldPathEnv=$env:Path
  Put (Join-Path $tmp 'tar.exe') 'fixture only'
  $env:Path=$oldPathEnv+';'+$tmp
  function Run([string]$Script,[string[]]$Switches,[bool]$ShouldPass,[string]$Label){
    $ErrorActionPreference='Continue'
    $output=& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Script -ProfileName $env:FUEL_TEST_PROFILE -NonInteractive -SkipProcessCheck @Switches 2>&1
    $status=$LASTEXITCODE
    $ErrorActionPreference='Stop'
    [IO.File]::AppendAllText((Join-Path $tmp 'run.log'),("$Label : $status "+($output -join ' ') +[Environment]::NewLine))
    if (($status -eq 0) -ne $ShouldPass) { Write-Output ("Synthetic installer $Label returned $status. "+($output -join " ")) }
    Assert (($status -eq 0) -eq $ShouldPass) $Label
  }
  function Sum{Put $manifest ((Get-FileHash $pkg -Algorithm SHA256).Hash+'  '+[IO.Path]::GetFileName($pkg))}
  Run $install @('-PackagePath',$pkg) $false 'missing manifest rejected'
  Put $manifest (('0'*64)+'  '+[IO.Path]::GetFileName($pkg))
  Run $install @('-PackagePath',$pkg) $false 'wrong checksum rejected'
  Sum
  Put (Join-Path $tmp 'pkg\package\package.json') '{"name":"other","version":"1.1.7"}'
  & tar.exe -czf $pkg -C (Join-Path $tmp 'pkg') package; if($LASTEXITCODE){throw 'tar failed'}
  Sum; Run $install @('-PackagePath',$pkg) $false 'wrong internal name rejected'
  Assert (!(Test-Path (Join-Path $tmp 'calls.txt'))) 'all invalid packages rejected before CLI'
  Put (Join-Path $tmp 'pkg\package\package.json') '{"name":"dsh-fuel","version":"1.1.7"}'
  & tar.exe -czf $pkg -C (Join-Path $tmp 'pkg') package; if($LASTEXITCODE){throw 'tar failed'}
  Sum
  $env:FUEL_MOCK_VERSION='9.9.9'
  Run $install @('-PackagePath',$pkg) $false 'incompatible host rejected'
  Remove-Item Env:FUEL_MOCK_VERSION
  Assert (!(Test-Path (Join-Path $tmp 'calls.txt'))) 'incompatible host made no plugin changes'
  Run $install @('-PackagePath',$pkg) $true 'candidate install verified'
  $dirs=@(Get-ChildItem (Join-Path $env:DSH_HOME 'fuel-backups') -Directory)
  Assert ($dirs.Count -eq 1) 'one non-overwritten snapshot'
  $d=$dirs[0].FullName
  foreach($f in @('cordis.yml','cordis.patch.yml','pnpm-lock.yaml','pnpm-workspace.yaml','dsh-fuel\synthetic-data.txt')){
    Assert ((Get-FileHash -LiteralPath (Join-Path $d $f)).Hash -eq (Get-FileHash -LiteralPath (Join-Path $prof $f)).Hash) "backup exact $f"
  }
  Assert ((Get-Content (Join-Path $d 'node_modules\dsh-fuel\package.json') -Raw|ConvertFrom-Json).version -eq '1.0.1') 'snapshot previous installed binary metadata'
  Assert (!(Test-Path (Join-Path $d 'node_modules\other'))) 'unrelated plugin not copied'
  Assert ((Get-Content (Join-Path $d 'node_modules\dsh-fuel\scripts\windows-installer\fuel-installer-common.ps1') -Raw) -eq 'synthetic deep fixture') 'PS5.1 deeply nested installation file backed up'
  Assert ((Get-Content (Join-Path $d 'backup-scope.json') -Raw|ConvertFrom-Json).complete) 'complete manifest'
  $priorCalls=@(Get-Content (Join-Path $tmp 'calls.txt')).Count
  $locked=Join-Path $prof 'dsh-fuel\locked.db'
  Put $locked 'synthetic lock'
  $fh=[IO.File]::Open($locked,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
  try{ Run $install @('-PackagePath',$pkg) $false 'copy failure aborts install' } finally {
  if($oldPathEnv){$env:Path=$oldPathEnv}$fh.Dispose()}
  [IO.File]::Delete($locked)
  Assert (@(Get-Content (Join-Path $tmp 'calls.txt')).Count -eq $priorCalls) 'backup failure never reaches CLI'
  $incomplete=@(Get-ChildItem (Join-Path $env:DSH_HOME 'fuel-backups') -Directory | ForEach-Object {Get-Content (Join-Path $_.FullName 'backup-scope.json') -Raw|ConvertFrom-Json} |Where-Object {!$_.complete})
  Assert ($incomplete.Count -eq 1 -and $incomplete[0].current -eq 'dsh-fuel') 'partial snapshot marked incomplete'
  if ($Free101Package){Run $install @('-PackagePath',$Free101Package,'-RollbackToFree101') $true 'frozen Free 1.0.1 rollback through simulated CLI'}
  Put (Join-Path $tmp 'fail') 'on'
  Run $remove @() $false 'CLI failure propagated'
  [IO.File]::Delete((Join-Path $tmp 'fail'))
  Run $remove @() $true 'uninstall verified'
  Assert ((Get-Content (Join-Path $prof 'node_modules\other\fixture.txt') -Raw) -eq 'synthetic-node_modules\other\fixture.txt') 'other plugin survives'
  Assert ((Get-Content (Join-Path $prof 'dsh-fuel\synthetic-data.txt') -Raw) -eq 'synthetic-dsh-fuel\synthetic-data.txt') 'personal fixture survives'
  Write-Output "EVIDENCE $tmp"
} finally {$env:DSH_HOME=$oldHome;$env:DSH_CLI=$oldCli;$env:FUEL_TEST_ROOT=$oldTest;$env:FUEL_TEST_PROFILE=$oldProfile}
