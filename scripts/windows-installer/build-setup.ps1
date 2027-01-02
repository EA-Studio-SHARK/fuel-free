param([Parameter(Mandatory)][string]$Package,[Parameter(Mandatory)][string]$OutputDirectory,[Parameter(Mandatory)][ValidatePattern("^[a-fA-F0-9]{64}$")][string]$ExpectedSHA256)
$ErrorActionPreference='Stop'
$pkg=Get-Item -LiteralPath $Package
$hash=$ExpectedSHA256.ToLowerInvariant()
if ($pkg.Name -cne 'dsh-fuel-1.1.7.tgz' -or (Get-FileHash -LiteralPath $pkg.FullName).Hash -ne $hash) { throw 'Expected official FUEL 1.1.7 TGZ' }
$out=[IO.Directory]::CreateDirectory($OutputDirectory).FullName
$exe=Join-Path $out 'FUEL-Free-1.1.7-Setup.exe'
$root=(Get-Item $PSScriptRoot).Parent.Parent.FullName
$tmp=[IO.Directory]::CreateDirectory((Join-Path $out ([guid]::NewGuid().ToString('N')))).FullName
Add-Type -AssemblyName System.Drawing
# Rasterize the three paths and rounded square from assets/logo.svg for the Windows shell.
$ico=Join-Path $tmp 'fuel.ico'
$w=[IO.BinaryWriter]::new([IO.File]::Create($ico))
$sizes=@(16,32,48,64,128,256)
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
$offset=6+16*$sizes.Count
$images=@()
foreach ($n in $sizes) {
  $b=[Drawing.Bitmap]::new($n,$n)
  $g=[Drawing.Graphics]::FromImage($b)
  $g.SmoothingMode='AntiAlias'
  $g.ScaleTransform($n/128,$n/128)
  $p=[Drawing.Drawing2D.GraphicsPath]::new()
  $p.AddArc(0,0,56,56,180,90);$p.AddArc(72,0,56,56,270,90);$p.AddArc(72,72,56,56,0,90);$p.AddArc(0,72,56,56,90,90);$p.CloseFigure()
  $dark=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#151517'))
  $blue=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#3964fe'))
  $g.FillPath($dark,$p)
  $g.TranslateTransform(22,24);$g.ScaleTransform(2.625,2.625)
  foreach ($x in 1,10,19) {
    $d=if($x -eq 19){7}else{10}
    $g.FillPolygon($blue,[Drawing.Point[]]@([Drawing.Point]::new($x,25),[Drawing.Point]::new(($x+$d),(25-2*$d)),[Drawing.Point]::new(($x+$d+6),(25-2*$d)),[Drawing.Point]::new(($x+6),25)))
  }
  $m=[IO.MemoryStream]::new(); $b.Save($m,[Drawing.Imaging.ImageFormat]::Png)
  $images+=,($m.ToArray())
  $w.Write([byte]($n%256));$w.Write([byte]($n%256));$w.Write([uint16]0);$w.Write([uint16]1);$w.Write([uint16]32);$w.Write([int]$m.Length);$w.Write([int]$offset)
  $offset+=$m.Length
  foreach ($obj in $m,$p,$blue,$dark,$g,$b){$obj.Dispose()}
}
foreach($im in $images){$w.Write([byte[]]$im)}
$w.Dispose()
$resources=@("/resource:$($pkg.FullName),$($pkg.Name)")
foreach($name in 'install-fuel.ps1','uninstall-fuel.ps1','fuel-installer-common.ps1','launch.ps1'){
  $resources+="/resource:$PSScriptRoot\$name,$name"
}
foreach($name in 'LICENSE','docs/guide.en.md','SECURITY.md','docs/data-lifecycle.zh.md','docs/service-boundaries.zh.md','docs/third-party-notices.md','docs/LiquidGlass-MIT.txt','docs/model-fingerprint-MIT.txt','dist/parser/LICENSE.txt','dist/parser/ThirdPartyNoticeText.txt'){
  $resources+="/resource:$root\$name,$name"
}
$compiler="$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$setupSource=Join-Path $tmp 'Setup.cs'
[IO.File]::WriteAllText($setupSource,([IO.File]::ReadAllText("$PSScriptRoot\Setup.cs")).Replace('__FUEL_SHA256__',$hash),[Text.UTF8Encoding]::new($true))
& $compiler /nologo /reference:System.Management.dll /target:winexe /platform:x64 /optimize+ "/out:$exe" "/win32icon:$ico" "/win32manifest:$PSScriptRoot\setup.manifest" @resources $setupSource
if ($LASTEXITCODE) {throw 'Build failed'}
Remove-Item -LiteralPath $ico,$setupSource
[IO.Directory]::Delete($tmp,$false)
Get-FileHash -LiteralPath $exe
