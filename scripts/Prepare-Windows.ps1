# Restore the Windows-only runtime from the lock file and compile the native helpers.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
if (!$IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'Windows x64 and PowerShell 7 are required.'
}
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs) { throw 'Install Visual Studio C++ x64 build tools with a Windows SDK.' }

$transport = Join-Path $root 'native/transport'
& npm.cmd ci --prefix $transport --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE) { throw 'Transport dependency installation failed.' }
foreach ($component in 'storage','signal') {
    & npm.cmd ci --prefix (Join-Path $root "native/$component") --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE) { throw "Dependency installation failed for $component." }
}

$runtime = Join-Path $transport 'runtime'
$redist = Get-ChildItem (Join-Path $vs 'VC/Redist/MSVC/*/x64/Microsoft.VC*.CRT/vcruntime140.dll') -File |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (!$redist) { throw 'Visual Studio x64 redistributable runtime missing.' }
New-Item -ItemType Directory -Force -Path $runtime | Out-Null
Copy-Item -LiteralPath $redist.FullName -Destination $runtime -Force

$board = Join-Path $root 'native/whiteboard'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
Push-Location -LiteralPath (Join-Path $root 'native')
try {
    & $compiler /nologo /target:winexe /optimize+ /platform:x64 /out:UpdateHost.exe UpdateHost.cs
    if ($LASTEXITCODE) { throw 'Update host compilation failed.' }
} finally { Pop-Location }
Push-Location -LiteralPath $board
try {
    & $compiler /nologo /target:exe /optimize+ /platform:x64 /out:WindowAnchor.exe WindowAnchor.cs
    if ($LASTEXITCODE) { throw 'Window anchor compilation failed.' }
} finally { Pop-Location }
& (Join-Path $PSScriptRoot 'Build-FilteredDisplay.ps1')
& (Join-Path $PSScriptRoot 'Build-ShareAudio.ps1')
& (Join-Path $PSScriptRoot 'Build-WolfJamTimeline.ps1')

# Download the exact branding tool used by the portable build. Never run an
# unverified executable or leave a partial download under the final name.
$tool = Join-Path $PSScriptRoot 'vendor/rcedit/rcedit-x64.exe'
$expected = '3E7801DB1A5EDBEC91B49A24A094AAD776CB4515488EA5A4CA2289C400EADE2A'
if (!(Test-Path -LiteralPath $tool) -or (Get-FileHash -LiteralPath $tool).Hash -ne $expected) {
    $stage = [IO.Path]::GetTempFileName()
    try {
        Invoke-WebRequest 'https://github.com/electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe' -OutFile $stage
        if ((Get-FileHash -LiteralPath $stage).Hash -ne $expected) { throw 'rcedit checksum mismatch.' }
        Copy-Item -LiteralPath $stage -Destination $tool -Force
    } finally { Remove-Item -LiteralPath $stage -Force }
}
