$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$vswhere=Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$vs=& $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if(!$vs){throw 'Visual Studio C++ x64 build tools are required.'}
& (Join-Path $vs 'Common7/Tools/Launch-VsDevShell.ps1') -Arch amd64 -HostArch amd64 -SkipAutomaticLocation | Out-Null
$source=Join-Path $root 'native/whiteboard/FilteredDisplay.cpp'
$binary=Join-Path $root 'native/whiteboard/FilteredDisplay.exe'
$obj=Join-Path ([IO.Path]::GetTempPath()) ('TurkcordDisplay-'+[Guid]::NewGuid()+'.obj')
try {
  & cl.exe /nologo /std:c++20 /EHsc /O2 /MT /W3 /permissive- /DUNICODE /D_UNICODE "/Fo$obj" "/Fe$binary" $source /link /INCREMENTAL:NO windowsapp.lib user32.lib dxgi.lib d3d11.lib
  if($LASTEXITCODE){throw 'Filtered display helper build failed.'}
} finally {if(Test-Path -LiteralPath $obj){Remove-Item -LiteralPath $obj}}
