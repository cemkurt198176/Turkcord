# Publish one reviewed update. A retry can finish an interrupted release, but
# never moves an existing tag or rewrites an existing release.
[CmdletBinding()]
param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Push-Location -LiteralPath $root
try {
    function Invoke-ProjectGit {
        $result = & git @args
        if ($LASTEXITCODE) { throw "Git failed during $($args[0])." }
        return $result
    }

    $version = [version](Get-Content -Raw package.json | ConvertFrom-Json).version
    $lock = Get-Content -Raw package-lock.json | ConvertFrom-Json -AsHashtable
    if ($lock.version -ne $version.ToString() -or $lock.packages[''].version -ne $lock.version) {
        throw 'Synchronize package.json and package-lock.json before publishing.'
    }
    $tag = "v$($version.Major).$($version.Minor)"
    if ($version.Build -gt 0) {
        $tag = if ($version.Minor -eq 0) { 'v{0}.{1:D2}' -f $version.Major,$version.Build } else { "$tag.$($version.Build)" }
    }
    $changes = Get-Content -Raw -LiteralPath 'CHANGELOG.md'
    $entry = [regex]::Match($changes, '(?ms)^## ' + [regex]::Escape($tag) + ' — \d{4}-\d{2}-\d{2}\r?\n(.+?)(?=^## |\z)')
    if (!$entry.Success -or !$entry.Groups[1].Value.Trim()) { throw "Missing release notes for $tag." }
    $notes = $entry.Groups[1].Value.Trim()
    if ((Invoke-ProjectGit branch --show-current) -ne 'main') { throw 'Publish from main.' }
    if (Invoke-ProjectGit status --porcelain) { throw 'Review and commit all changes first.' }
    $excluded = '(^|/)(data|release|node_modules|\.wrangler|\.env[^/]*|\.dev\.vars|__pycache__)(/|$)|\.(exe|dll|node|pem|key|sqlite.*|log|zip|webm|mp3|pftrace)$'
    if (Invoke-ProjectGit ls-files | Where-Object { $_ -match $excluded }) {
        throw 'A local runtime, profile, secret or generated file is tracked.'
    }
    $head = Invoke-ProjectGit rev-parse HEAD
    $existing = Invoke-ProjectGit tag --list $tag
    if ($existing -and (Invoke-ProjectGit rev-list -n 1 $tag) -ne $head) {
        throw "$tag belongs to an earlier commit. Bump the version first."
    }
    & npm.cmd test
    if ($LASTEXITCODE) { throw 'Tests failed.' }
    if (Invoke-ProjectGit status --porcelain) { throw 'Tests changed the working tree.' }
    $config = Get-Content -Raw update-config.json | ConvertFrom-Json
    $manifest = Get-Content -Raw release/manifest.json | ConvertFrom-Json
    if ($manifest.version -ne $version.ToString()) { throw 'Build and archive the current version first.' }
    & (Join-Path $PSScriptRoot 'New-UpdateRecord.ps1')
    & node -e "require('./updates.cjs').verifyUpdate(require('./release/update.json'),require('./update-config.json'))"
    if ($LASTEXITCODE) { throw 'Signed release record failed validation.' }
    if ($CheckOnly) { Write-Output "Validated $tag at $head"; return }

    $remote = Invoke-ProjectGit remote get-url --push origin
    if ($remote -notmatch '^https://github\.com/([a-zA-Z0-9-]+/Turkcord)(?:\.git)?$') {
        throw 'Expected a Turkcord origin on github.com over HTTPS.'
    }
    $repo = $Matches[1]
    $owner = $repo.Split('/')[0]
    if ($repo -cne $config.repository) { throw 'The origin and update repository must match.' }
    # Ask the configured Git credential helper in memory. Do not write a token
    # to the repository, the remote URL or command-line arguments.
    $credentials = @('protocol=https','host=github.com',"username=$owner",'') | git credential fill | ConvertFrom-StringData
    if (!$credentials.password) { throw 'Sign in to GitHub with Git Credential Manager.' }
    $headers = @{ Authorization = 'Bearer ' + $credentials.password; Accept = 'application/vnd.github+json' }
    $api = "https://api.github.com/repos/$repo"
    $info = Invoke-RestMethod $api -Headers $headers
    $account = Invoke-RestMethod 'https://api.github.com/user' -Headers $headers
    if ($account.login -cne $owner -or $account.id -ne $info.owner.id -or $info.full_name -cne $repo -or
        $info.private -or $info.archived -or !$info.permissions.admin) {
        throw 'Publish from the public repository owner account.'
    }
    # An interrupted publication may be retried. Never make an older
    # checkout the latest release after someone else has already published.
    $latest = Invoke-RestMethod "$api/releases/latest" -Headers $headers -SkipHttpErrorCheck -StatusCodeVariable code
    if ($code -eq 200 -and $latest.tag_name -cne $tag) {
        $currentRecord = Invoke-RestMethod "https://github.com/$repo/releases/latest/download/update.json"
        if ($latest.tag_name -cne $currentRecord.label -or [version]$currentRecord.version -ge $version) {
            throw 'The public feed is newer than this build or still changing.'
        }
    } elseif ($code -notin @(200,404)) { throw "Latest release lookup failed with HTTP $code." }
    if (!$existing) { Invoke-ProjectGit tag -a $tag -m "Turkcord $tag" -m $notes }
    Invoke-ProjectGit push --atomic -u origin main "refs/tags/$tag"
    & (Join-Path $PSScriptRoot 'Publish-Downloads.ps1') -Headers $headers -Repository $repo -Tag $tag -Notes $notes
} finally {
    Remove-Variable -Name credentials,headers -ErrorAction SilentlyContinue
    Pop-Location
}
