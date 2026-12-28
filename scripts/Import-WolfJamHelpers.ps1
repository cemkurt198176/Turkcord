# Kemal supplied these two compiled Windows helpers with his WolfJam build.
param([string]$PortableFolder)
$ErrorActionPreference = 'Stop'
$native = Join-Path $PSScriptRoot '../native'
$files = @{
    'WolfJamTab.exe' = '1BDCFABD522FBC8D13C536606CCE7159F57A54B93E117422DF68095E19760203'
    'WolfJamTransport.exe' = 'F16B19490DD6136EB4F81C0C771C03DE8FD7520786B737E19F98585C780E76BD'
}
foreach ($name in $files.Keys) {
    $target = Join-Path $native $name
    if ((Test-Path -LiteralPath $target -PathType Leaf) -and (Get-FileHash -LiteralPath $target).Hash -eq $files[$name]) { continue }
    if (!$PortableFolder) { throw "Missing or unrecognized $name. Run scripts/Import-WolfJamHelpers.ps1 -PortableFolder <extracted Turkcord folder with WolfJam>." }
    $source = Join-Path $PortableFolder "resources/app/native/$name"
    if (!(Test-Path -LiteralPath $source -PathType Leaf) -or (Get-FileHash -LiteralPath $source).Hash -ne $files[$name]) {
        throw "The selected folder does not contain the expected $name."
    }
    Copy-Item -LiteralPath $source -Destination $target -Force
}
