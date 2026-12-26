# Windows PowerShell 5.1. Run the copy in the private download directory so
# the application can replace its own installer without holding a file open.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$InstallDir,
    [Parameter(Mandatory)][string]$Archive,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedHash,
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$ExpectedVersion,
    [Parameter(Mandatory)][int]$AppProcessId
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression

function Assert-PlainPath([string]$Path) {
    # Never traverse a junction or symlink when staging, applying or undoing.
    while ($Path) {
        try {
            if ([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) {
                throw 'Linked paths are not supported.'
            }
        } catch [IO.FileNotFoundException] {
        } catch [IO.DirectoryNotFoundException] {
        }
        $Path = [IO.Path]::GetDirectoryName($Path)
    }
}

function Get-ArchiveMember([IO.Compression.ZipArchiveEntry]$Entry) {
    $prefix = 'Turkcord-Portable/'
    if (!$Entry.FullName.StartsWith($prefix, [StringComparison]::Ordinal)) { throw 'Unexpected ZIP root.' }
    $name = $Entry.FullName.Substring($prefix.Length)
    # Reject drive names, streams, DOS aliases, ambiguous separators and device
    # paths. The distributor emits regular files, never directory entries.
    foreach ($segment in $name.Split('/')) {
        if (!$segment -or $segment -match '[\x00-\x1f<>:"\\|?*~]|[. ]$|^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)') {
            throw 'Invalid ZIP member.'
        }
    }
    if ($name -match '^data([./]|$)' -or $name -notmatch '^(resources/app/.+|locales/[^/]+\.pak|Turkcord\.exe|Backup-LocalData\.ps1|LICENSE|version|[^/]+\.(dll|pak|bin|dat|html|json))$') {
        throw 'Unexpected package file.'
    }
    $kind = ($Entry.ExternalAttributes -shr 16) -band 0xf000
    if ($kind -notin @(0,0x8000) -or ($Entry.ExternalAttributes -band 0x400)) { throw 'Invalid ZIP file type.' }
    return $name
}

function Expand-VerifiedPackage {
    # Read and unpack the same open stream, denying writes between the checks.
    $stream = [IO.File]::Open($Archive, 'Open', 'Read', 'Read')
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','')
        if ($digest -ne $ExpectedHash) { throw 'Checksum mismatch.' }
        $stream.Position = 0
        $bundle = [IO.Compression.ZipArchive]::new($stream, 'Read', $true)
        try {
            $seen = @{}
            $bytes = 0L
            if ($bundle.Entries.Count -gt 5000) { throw 'Too many ZIP members.' }
            foreach ($entry in $bundle.Entries) {
                $name = Get-ArchiveMember $entry
                $bytes += $entry.Length
                if ($seen.ContainsKey($name) -or $entry.Length -gt 512MB -or $bytes -gt 1GB) {
                    throw 'Invalid ZIP size or duplicate name.'
                }
                $target = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $name))
                if (!$target.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid destination.' }
                Assert-PlainPath $target
                if ([IO.Directory]::Exists($target)) { throw 'A directory conflicts with this update.' }

                # Flat numbered files keep staging paths short on older Windows.
                $slot = [IO.Path]::Combine($stage, [string]$files.Count)
                $seen[$name] = $slot + '.new'
                $files.Add([pscustomobject]@{Name=$name; Target=$target; New=$slot+'.new'; Old=$slot+'.old'; Applied=$false})
                $output = [IO.File]::Open($seen[$name], 'CreateNew', 'Write', 'None')
                try {
                    $inputStream = $entry.Open()
                    try { $inputStream.CopyTo($output) } finally { $inputStream.Dispose() }
                    if ($output.Length -ne $entry.Length) { throw 'Incomplete ZIP member.' }
                } finally { $output.Dispose() }
            }
            foreach ($required in 'Turkcord.exe','resources/app/package.json','resources/app/main.cjs','resources/app/Install-Update.ps1') {
                if (!$seen.ContainsKey($required)) { throw 'Missing required application file.' }
            }
            $metadata = [IO.File]::ReadAllText($seen['resources/app/package.json']) | ConvertFrom-Json
            $binary = [Diagnostics.FileVersionInfo]::GetVersionInfo($seen['Turkcord.exe'])
            if ($metadata.name -cne 'turkcord' -or $metadata.main -cne 'main.cjs' -or $metadata.version -cne $ExpectedVersion -or
                $binary.ProductName -ne 'Turkcord' -or $binary.ProductVersion -notin @($ExpectedVersion, "$ExpectedVersion.0")) {
                throw 'Wrong product or version.'
            }
        } finally { $bundle.Dispose() }
    } finally { $hash.Dispose(); $stream.Dispose() }
}

function Open-Reservation {
    # All normal launches and the backup tool already honor this reservation.
    # Windows releases it even when the installer is terminated unexpectedly.
    return [IO.FileStream]::new((Join-Path $root 'data.backup.lock'), [IO.FileMode]::CreateNew,
        [IO.FileAccess]::Write, [IO.FileShare]::Read, 4096, [IO.FileOptions]::DeleteOnClose)
}

function Wait-ForExit {
    # Chromium workers may outlive their parent briefly.
    $until = [DateTime]::UtcNow.AddSeconds(12)
    while (Get-Process -Name Turkcord -ErrorAction SilentlyContinue | Where-Object Path -EQ $exe) {
        if ([DateTime]::UtcNow -gt $until) { throw 'Another instance is still running.' }
        Start-Sleep -Milliseconds 200
    }
}

function Restore-PreviousVersion {
    for ($i = $files.Count - 1; $i -ge 0; $i--) {
        $item = $files[$i]
        if (!$item.Applied -and ![IO.File]::Exists($item.Old)) { continue }
        Assert-PlainPath $item.Target
        if ($item.Applied) { [IO.File]::Move($item.Target, $item.New) }
        if ([IO.File]::Exists($item.Old)) { [IO.File]::Move($item.Old, $item.Target) }
    }
}

$root = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
$exe = Join-Path $root 'Turkcord.exe'
$job = [IO.Path]::GetFullPath($PSScriptRoot)
$base = [IO.Path]::GetFileName($job)
$tempRoot = if ($env:TEMP) { $env:TEMP } else { [IO.Path]::GetTempPath() }
$expectedJob = [IO.Path]::GetFullPath([IO.Path]::Combine($tempRoot, $base))
if ($base -notmatch '^Turkcord-Update-([0-9a-f-]{36})$' -or $expectedJob -ne $job -or
    $Archive -ne [IO.Path]::Combine($job, 'update.zip') -or
    $root -notmatch '^[A-Za-z]:\\.' -or $root -ne $InstallDir.TrimEnd('\')) { throw 'Invalid installer location.' }
$id = [Guid]::ParseExact($base.Substring('Turkcord-Update-'.Length), 'D').ToString('D')
$ready = Join-Path $job 'ready'
$started = Join-Path $job 'started'
$cancel = Join-Path $job 'cancel'
$stage = Join-Path $root ('.tc-update-' + $id)
$owner = Get-Process -Id $AppProcessId
if ($owner.Path -ne $exe -or [IO.Directory]::Exists($stage) -or [IO.File]::Exists($ready) -or [IO.File]::Exists($started)) {
    throw 'Unexpected application or stale update request.'
}
Assert-PlainPath $Archive
Assert-PlainPath $exe
Assert-PlainPath $stage
$installed = Join-Path $root 'resources\app\package.json'
Assert-PlainPath $installed
$current = [IO.File]::ReadAllText($installed) | ConvertFrom-Json
if ($current.name -cne 'turkcord' -or [version]$ExpectedVersion -le [version]$current.version) { throw 'Not an upgrade.' }

$files = [Collections.Generic.List[object]]::new()
$gate = $null
$offline = $false
$keepStage = $false
$exitCode = 1
try {
    [void][IO.Directory]::CreateDirectory($stage)
    Expand-VerifiedPackage
    [IO.File]::WriteAllLines((Join-Path $stage 'members.txt'), [string[]]$files.Name)
    $gate = Open-Reservation
    # A call may have started while validating a large download. The old
    # process can still cancel safely until ownership has been handed off.
    if ([IO.File]::Exists($cancel)) { throw 'Update canceled.' }
    [IO.File]::WriteAllText($ready, 'ready')
    $until = [DateTime]::UtcNow.AddSeconds(45)
    while (!$owner.WaitForExit(250)) {
        if ([IO.File]::Exists($cancel)) { throw 'Update canceled.' }
        if ([DateTime]::UtcNow -gt $until) { throw 'Timed out waiting for Turkcord to close.' }
    }
    if ([IO.File]::Exists($cancel)) { throw 'Update canceled.' }
    Wait-ForExit
    $offline = $true

    # Only replace files listed in this release. Profiles and unrelated user
    # files remain in place. Old files stay on the same volume until startup.
    foreach ($item in $files) {
        Assert-PlainPath $item.Target
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($item.Target))
        if ([IO.File]::Exists($item.Target)) { [IO.File]::Move($item.Target, $item.Old) }
        [IO.File]::Move($item.New, $item.Target)
        $item.Applied = $true
    }
    $gate.Dispose(); $gate = $null
    $child = Start-Process -FilePath $exe -WorkingDirectory $root -ArgumentList '--updated',"--update-job=$id" -PassThru
    $until = [DateTime]::UtcNow.AddSeconds(45)
    while (![IO.File]::Exists($started)) {
        if ($child.HasExited) { throw 'The updated application exited before startup.' }
        if ([DateTime]::UtcNow -gt $until) {
            # Never roll files back beneath a live process. Retain the old
            # copies and the ordered filename list for manual recovery.
            $keepStage = $true
            $offline = $false
            throw 'Startup has not been confirmed.'
        }
        Start-Sleep -Milliseconds 150
    }
    $exitCode = 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    if ($offline) {
        $keepStage = $true
        if (!$gate) { $gate = Open-Reservation }
        Wait-ForExit
        Restore-PreviousVersion
        $keepStage = $false
        $gate.Dispose(); $gate = $null
        Start-Process -FilePath $exe -WorkingDirectory $root -ArgumentList '--update-failed'
    }
} finally {
    if ($gate) { $gate.Dispose() }
    if (!$keepStage) {
        # Only remove files made by this job, and remove directories if empty.
        foreach ($item in $files) {
            try { [IO.File]::Delete($item.New); [IO.File]::Delete($item.Old) } catch {}
        }
        try { [IO.File]::Delete((Join-Path $stage 'members.txt')); [IO.Directory]::Delete($stage) } catch {}
    }
    # The detached process starts in the job directory. Release the Windows
    # working-directory handle before trying to remove the empty folder.
    Set-Location -LiteralPath $tempRoot
    [Environment]::CurrentDirectory = $tempRoot
    foreach ($path in $ready,$started,$cancel,$Archive,$PSCommandPath) {
        try { [IO.File]::Delete($path) } catch {}
    }
    try { [IO.Directory]::Delete($job) } catch {}
}
exit $exitCode
