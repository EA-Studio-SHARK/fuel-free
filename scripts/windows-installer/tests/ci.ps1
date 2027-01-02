$ErrorActionPreference='Stop'
$version=(Get-Content package.json -Raw | ConvertFrom-Json).version
$dir=(New-Item -ItemType Directory -Force out/windows).FullName
npm.cmd pack --ignore-scripts --silent --pack-destination $dir
if ($LASTEXITCODE) {throw 'pack'}
$package=Join-Path $dir "dsh-fuel-$version.tgz"
node scripts/check-bundle.mjs $package
if ($LASTEXITCODE) {throw 'bundle'}
$hash=(Get-FileHash $package).Hash
& "$PSScriptRoot/../build-setup.ps1" -Package $package -ExpectedSHA256 $hash -OutputDirectory $dir
$exe=Join-Path $dir "FUEL-Free-$version-Setup.exe"
$a=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes($exe))
if((Get-FileHash -InputStream $a.GetManifestResourceStream("dsh-fuel-$version.tgz")).Hash -ne $hash){throw 'Embedded package mismatch'}
Get-Item -LiteralPath $exe,$package | ForEach-Object {(Get-FileHash $_.FullName).Hash.ToLower()+'  '+$_.Name} |Set-Content "$dir/SHA256SUMS.txt" -Encoding ascii
& "$PSScriptRoot/test-installer.ps1"
