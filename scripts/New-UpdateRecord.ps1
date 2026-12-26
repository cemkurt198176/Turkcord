# Sign the precise Windows artifact with this publisher's Windows CNG key.
# Only the public key belongs in the application or in source control.
[CmdletBinding()]
param(
    [string]$ReleaseDirectory = (Join-Path $PSScriptRoot '../release'),
    [string]$Configuration = (Join-Path $PSScriptRoot '../update-config.json')
)
$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath $Configuration -Raw | ConvertFrom-Json
$manifest = Get-Content -LiteralPath (Join-Path $ReleaseDirectory 'manifest.json') -Raw | ConvertFrom-Json
$name = 'Turkcord-Portable-Windows-x64.zip'
$file = Get-Item -LiteralPath (Join-Path $ReleaseDirectory $name)
$sha = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
if ($manifest.architecture -ne 'win32-x64' -or $sha -ne $manifest.artifacts.$name.sha256 -or
    $file.Length -ne $manifest.artifacts.$name.bytes -or $config.repository -cnotmatch '^[A-Za-z0-9-]+/Turkcord$') {
    throw 'Package, publisher or archive manifest mismatch.'
}
# A rebuilt manifest alone cannot tell us whether the app inside the ZIP
# still has last month's feed, public key or installer. Check the packaged
# files against this checkout before signing a distribution.
$archive = [IO.Compression.ZipFile]::OpenRead($file.FullName)
try {
    $files = @{
        'update-config.json' = $Configuration
        'Install-Update.ps1' = Join-Path $PSScriptRoot 'Install-Update.ps1'
        'native/UpdateHost.exe' = Join-Path $PSScriptRoot '../native/UpdateHost.exe'
        'package.json' = Join-Path $PSScriptRoot '../package.json'
        'main.cjs' = Join-Path $PSScriptRoot '../main.cjs'
        'updates.cjs' = Join-Path $PSScriptRoot '../updates.cjs'
    }
    foreach ($path in $files.Keys) {
        $member = $archive.GetEntry("Turkcord-Portable/resources/app/$path")
        if (!$member) { throw "Missing application file in release ZIP: $path" }
        $stream = $member.Open()
        try {
            $actual = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
            if ($actual -ne (Get-FileHash -LiteralPath $files[$path]).Hash) { throw "Rebuild the ZIP after changing $path." }
        } finally { $stream.Dispose() }
    }
} finally { $archive.Dispose() }
$version = [version]$manifest.version
$label = "v$($version.Major).$($version.Minor)"
if ($version.Build -gt 0) {
    $label = if ($version.Minor -eq 0) { 'v{0}.{1:D2}' -f $version.Major,$version.Build } else { "v$version" }
}
$key = [Security.Cryptography.CngKey]::Open('Turkcord.Release.v1')
try {
    $signer = [Security.Cryptography.ECDsaCng]::new($key)
    if ([Convert]::ToBase64String($signer.ExportSubjectPublicKeyInfo()) -cne $config.publicKey) {
        throw 'This Windows account does not hold the configured release signing key.'
    }
    # Keep the original signature namespace so v1.01 can verify future updates.
    $publisher = $config.repository + '-Downloads'
    $payload = @('Turkcord-win32-x64-v1', $publisher, $manifest.version, $label, $file.Length, $sha) -join [char]10
    $signature = $signer.SignData([Text.Encoding]::UTF8.GetBytes($payload), [Security.Cryptography.HashAlgorithmName]::SHA256)
    $record = [ordered]@{
        version=$manifest.version;label=$label;size=$file.Length;sha256=$sha
        signature=[Convert]::ToBase64String($signature)
    }
    $record | ConvertTo-Json | Set-Content -Encoding utf8 -LiteralPath (Join-Path $ReleaseDirectory 'update.json')
} finally {
    if ($signer) { $signer.Dispose() }
    $key.Dispose()
}
