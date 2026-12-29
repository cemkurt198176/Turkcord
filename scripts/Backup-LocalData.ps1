[CmdletBinding()]
param(
    [string]$DestinationDirectory,
    [string]$DataDirectory = (Join-Path $PSScriptRoot 'data')
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$source = (Resolve-Path -LiteralPath $DataDirectory).ProviderPath.TrimEnd('\')
if (!(Test-Path -LiteralPath (Join-Path $source 'accounts.json') -PathType Leaf)) {
    throw 'This folder does not contain a Turkcord profile registry.'
}
if ((Get-Item -LiteralPath $source).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'Choose the actual data directory rather than a linked directory.'
}
Write-Host 'This ZIP keeps each profile encrypted with its own password. Usernames and desktop startup settings are readable.'
if (!$DestinationDirectory) {
    $DestinationDirectory = Read-Host 'Enter a private backup folder outside the portable application directory'
}
if ([string]::IsNullOrWhiteSpace($DestinationDirectory)) {throw 'A destination directory is required.'}
$backupDir = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($DestinationDirectory))
$appDir = [IO.Path]::GetDirectoryName($source)
if ($backupDir.Equals($appDir,[StringComparison]::OrdinalIgnoreCase) -or $backupDir.StartsWith($appDir+'\',[StringComparison]::OrdinalIgnoreCase)) {
    throw 'Choose a destination outside the portable application folder.'
}
[IO.Directory]::CreateDirectory($backupDir) | Out-Null
$destInfo = Get-Item -LiteralPath $backupDir
while ($destInfo) {
    if ($destInfo.Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Use a backup destination without directory links.'}
    $destInfo = $destInfo.Parent
}
$stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
$archive = Join-Path $backupDir ('Turkcord-data-' + $stamp + '-' + [Guid]::NewGuid().ToString('N').Substring(0,8) + '.zip')
$tempArchive = $archive + '.partial'

function Confirm-Offline {
    $marker = $source + '.running.pid'
    if (Test-Path -LiteralPath $marker) {
        $owner = [IO.File]::ReadAllText($marker) | ConvertFrom-Json
        $running = Get-Process -Id $owner.pid -ErrorAction SilentlyContinue
        if ($running -and (!$running.Path -or $running.Path -eq $owner.exe)) {throw 'Close Turkcord completely before making a backup.'}
    }
    # Older or renamed portable builds may not publish a PID file.
    foreach ($exe in Get-ChildItem -LiteralPath $appDir -File -Filter '*.exe') {
        foreach ($candidate in @(Get-Process -Name $exe.BaseName -ErrorAction SilentlyContinue)) {
            if ($candidate.Path -eq $exe.FullName) {throw 'Close Turkcord completely before making a backup.'}
        }
    }
}
function Get-Entries {
    $entries = @(Get-ChildItem -LiteralPath $source -Force -Recurse)
    foreach ($entry in $entries) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'External links inside the data directory cannot be backed up safely.'}
    }
    $registry = Get-Content -Raw -LiteralPath (Join-Path $source 'accounts.json') | ConvertFrom-Json
    $ids = @($registry.accounts | ForEach-Object { $_.id })
    $peers = Join-Path $source 'peers'
    if (Test-Path -LiteralPath $peers) { $ids += @(Get-ChildItem -LiteralPath $peers -Directory | Select-Object -ExpandProperty Name) }
    foreach ($id in ($ids | Sort-Object -Unique)) {
        if ($id -notmatch '^(default|[a-f0-9-]{36})$' -or
            !(Test-Path -LiteralPath (Join-Path $peers "$id/browser-vault-ready") -PathType Leaf)) {
            throw 'Open each saved profile in the updated app, wait for the profile to load, then close Turkcord and retry the backup.'
        }
    }
    $plain = [Text.Encoding]::ASCII.GetBytes("SQLite format 3" + [char]0)
    foreach ($entry in $entries) {
        $relative = $entry.FullName.Substring($source.Length+1).Replace('\','/')
        if ($relative -in @('accounts.json','desktop.json','pending-registrations.json')) { $entry; continue }
        if ($relative -notmatch '^(peers|history)/([^/]+)/([^/]+)$' -or $entry.PSIsContainer) { continue }
        $id = $Matches[2]
        if ($id -notin $ids) { throw 'A profile directory is missing from the account list. Open it before backing up.' }
        if ($entry.Name -like '*.sqlite') {
            $stream = [IO.File]::OpenRead($entry.FullName)
            try {
                $header = [byte[]]::new(16)
                $count = $stream.Read($header,0,16)
                if ($count -gt 0 -and [BitConverter]::ToString($header) -eq [BitConverter]::ToString($plain)) {
                    throw 'A saved database still needs encryption. Open the corresponding profile before making a backup.'
                }
            } finally { $stream.Dispose() }
            $entry
        } elseif ($entry.Name -match '^(profile-index\.json|browser-vault-ready|vault-[a-f0-9]{32}\.bin|[a-z0-9-]+\.sqlite-(wal|journal))$') { $entry }
    }
}
function Get-ArchiveName($entry) {
    $relative = $entry.FullName.Substring($source.Length+1).Replace('\','/')
    if ($entry.PSIsContainer) {return 'data/' + $relative + '/'}
    return 'data/' + $relative
}
function Get-StreamDigest($stream) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {return [Convert]::ToBase64String($sha.ComputeHash($stream))}
    finally {$sha.Dispose()}
}

# DeleteOnClose removes the reservation when the helper exits or Windows terminates it.
$markerPath = $source + '.backup.lock'
$gate = [IO.FileStream]::new($markerPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read,4096,[IO.FileOptions]::DeleteOnClose)
try {
    Confirm-Offline
    $initial = @(Get-Entries)
    $out = [IO.File]::Open($tempArchive,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    try {
        $zip = [IO.Compression.ZipArchive]::new($out,[IO.Compression.ZipArchiveMode]::Create,$true)
        try {
            foreach ($entry in $initial) {
                $name = Get-ArchiveName $entry
                if ($entry.PSIsContainer) {$null = $zip.CreateEntry($name)}
                else {$null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$entry.FullName,$name,[IO.Compression.CompressionLevel]::Optimal)}
            }
        } finally {$zip.Dispose()}
        $out.Flush($true)
    } finally {$out.Dispose()}

    Confirm-Offline
    $now = @(Get-Entries)
    $reader = [IO.Compression.ZipFile]::OpenRead($tempArchive)
    try {
        if ($reader.Entries.Count -ne $now.Count) {throw 'The data directory changed during backup.'}
        foreach ($entry in $now) {
            $saved = $reader.GetEntry((Get-ArchiveName $entry))
            if (!$saved) {throw 'The backup file list does not match the data folder.'}
            if (!$entry.PSIsContainer) {
                if ($saved.Length -ne $entry.Length) {throw 'A backed-up file changed size.'}
                $original = [IO.File]::OpenRead($entry.FullName)
                try {$originalDigest = Get-StreamDigest $original} finally {$original.Dispose()}
                $stored = $saved.Open()
                try {$storedDigest = Get-StreamDigest $stored} finally {$stored.Dispose()}
                if ($originalDigest -cne $storedDigest) {throw 'A backed-up file failed independent byte verification.'}
            }
        }
    } finally {$reader.Dispose()}
    [IO.File]::Move($tempArchive,$archive)
    Write-Output $archive
} finally {
    if ([IO.File]::Exists($tempArchive)) {[IO.File]::Delete($tempArchive)}
    $gate.Dispose()
}
