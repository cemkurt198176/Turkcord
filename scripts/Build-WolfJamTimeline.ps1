$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs) { throw 'Visual Studio C++ x64 build tools and Windows SDK 10.0.20348 or newer are required.' }
& (Join-Path $vs 'Common7/Tools/Launch-VsDevShell.ps1') -Arch amd64 -HostArch amd64 -SkipAutomaticLocation | Out-Null
$source = Join-Path $root 'native/WolfJamTimeline.cpp'
$binary = Join-Path $root 'native/WolfJamTimeline.exe'
$obj = Join-Path ([IO.Path]::GetTempPath()) ('TurkcordWolfJamTimeline-' + [Guid]::NewGuid() + '.obj')
try {
    & cl.exe /nologo /std:c++20 /EHsc /O2 /MT /W4 /permissive- /DUNICODE /D_UNICODE "/Fo$obj" "/Fe$binary" $source /link /INCREMENTAL:NO windowsapp.lib
    if ($LASTEXITCODE) { throw 'WolfJam timeline reader build failed.' }
} finally {
    if (Test-Path -LiteralPath $obj) { Remove-Item -LiteralPath $obj }
}
