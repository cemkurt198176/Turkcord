# Publish the Windows build from the same commit as the public source tag.
# Upload the verified package, update record and available source archive to a draft.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][hashtable]$Headers,
    [Parameter(Mandatory)][string]$Repository,
    [Parameter(Mandatory)][string]$Tag,
    [Parameter(Mandatory)][string]$Notes
)
$ErrorActionPreference = 'Stop'
if ($Repository -cnotmatch '^[A-Za-z0-9-]+/Turkcord$') { throw 'Unexpected public repository.' }
$api = "https://api.github.com/repos/$Repository"
$assets = Join-Path $PSScriptRoot '../release'
$files = @('Turkcord-Portable-Windows-x64.zip','update.json')
$sourceName = "Turkcord-Source-$Tag.zip"
if (Test-Path -LiteralPath (Join-Path $assets $sourceName) -PathType Leaf) { $files += $sourceName }
$record = Get-Content -Raw -LiteralPath (Join-Path $assets 'update.json') | ConvertFrom-Json
if ($record.label -cne $Tag) { throw 'Update tag mismatch.' }

$release = Invoke-RestMethod "$api/releases/tags/$Tag" -Headers $Headers -SkipHttpErrorCheck -StatusCodeVariable code
if ($code -eq 404) {
    $releases = Invoke-RestMethod "$api/releases?per_page=100" -Headers $Headers
    $release = $releases | Where-Object { $_.draft -and $_.tag_name -ceq $Tag } | Select-Object -First 1
    if (!$release) {
        $body = @{tag_name=$Tag; name="Turkcord $Tag"; body=$Notes; draft=$true} | ConvertTo-Json
        $release = Invoke-RestMethod "$api/releases" -Headers $Headers -Method Post -Body $body -ContentType 'application/json; charset=utf-8'
    }
} elseif ($code -ne 200) { throw "GitHub release lookup failed with HTTP $code." }

foreach ($name in $files) {
    $file = Get-Item -LiteralPath (Join-Path $assets $name)
    $digest = 'sha256:' + (Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()
    $asset = $release.assets | Where-Object name -CEQ $name | Select-Object -First 1
    if ($asset -and $asset.digest -ne $digest) {
        if (!$release.draft) {
            # P-256 signatures vary across runs. Verify the previously
            # published record rather than replacing an immutable asset.
            if ($name -eq 'update.json') {
                $published = Invoke-RestMethod "https://github.com/$Repository/releases/download/$Tag/update.json"
                $published | ConvertTo-Json -Compress | node -e "const fs=require('node:fs');const u=require('./updates.cjs');const record=JSON.parse(fs.readFileSync(0,'utf8'));u.verifyUpdate(record,require('./update-config.json'));"
                if (!$LASTEXITCODE -and $published.sha256 -ceq $record.sha256 -and $published.label -ceq $Tag) { continue }
            }
            throw "Published file changed for $Tag. Bump the version first."
        }
        # A failed upload may have left an incomplete asset in this draft.
        Invoke-RestMethod "$api/releases/assets/$($asset.id)" -Method Delete -Headers $Headers | Out-Null
        $asset = $null
    }
    if (!$asset) {
        if (!$release.draft) { throw "The published release is missing $name." }
        $type = if ($name -eq 'update.json') { 'application/json' } else { 'application/zip' }
        $url = "https://uploads.github.com/repos/$Repository/releases/$($release.id)/assets?name=$name"
        $asset = Invoke-RestMethod -Uri $url -Headers $Headers -Method Post -ContentType $type -InFile $file.FullName
    }
    if ($asset.state -ne 'uploaded' -or $asset.size -ne $file.Length -or $asset.digest -ne $digest) {
        throw "Could not verify uploaded $name."
    }
}
if ($release.draft) {
    $body = @{ draft=$false; prerelease=$false; make_latest='true'; body=$Notes } | ConvertTo-Json
    $release = Invoke-RestMethod "$api/releases/$($release.id)" -Headers $Headers -Method Patch -Body $body -ContentType 'application/json; charset=utf-8'
}
Write-Output $release.html_url

# Test the public route without a GitHub login before retiring older packages.
# An interrupted upload, a stale redirect or a failed verification leaves
# previous releases available. Re-running the publisher resumes this step.
& node (Join-Path $PSScriptRoot 'Verify-Release.cjs')
if ($LASTEXITCODE) { throw 'The live download failed verification. Older releases were retained.' }
$latest = Invoke-RestMethod "$api/releases/latest" -Headers $Headers
if ($latest.id -ne $release.id -or $latest.tag_name -cne $Tag -or $latest.draft -or $latest.prerelease) {
    throw 'The latest release changed during verification. Older releases were retained.'
}

# Keep commits and tags for developers. Remove only previous stable Turkcord
# release entries with their matching package and signed update record.
$previous = @()
for ($page = 1; ; $page++) {
    $batch = Invoke-RestMethod "$api/releases?per_page=100&page=$page" -Headers $Headers
    foreach ($item in $batch) {
        if ($item.id -eq $latest.id -or $item.draft -or $item.prerelease -or
            $item.published_at -ge $latest.published_at -or $item.tag_name -cnotmatch '^v\d+\.\d+(?:\.\d+)?$' -or
            $item.name -cne "Turkcord $($item.tag_name)" -or $item.assets.Count -notin @(2,3) -or
            $files[0] -cnotin $item.assets.name -or $files[1] -cnotin $item.assets.name -or
            ($item.assets.Count -eq 3 -and "Turkcord-Source-$($item.tag_name).zip" -cnotin $item.assets.name)) { continue }
        $previous += $item
    }
    if ($batch.Count -lt 100) { break }
}
foreach ($item in $previous) {
    $active = Invoke-RestMethod "$api/releases/latest" -Headers $Headers
    if ($active.id -ne $latest.id) { throw 'A different release is now active. Stopping cleanup.' }
    Invoke-RestMethod "$api/releases/$($item.id)" -Method Delete -Headers $Headers | Out-Null
    Write-Output "Retired $($item.name) from Releases. Its Git history is unchanged."
}
