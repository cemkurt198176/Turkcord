param([string]$RuntimeZip,[string]$OutputFolder)
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$releaseDir=Join-Path $root 'release'
New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null
$tool=Join-Path $PSScriptRoot 'vendor/rcedit/rcedit-x64.exe'
foreach($required in @($tool,"$root/native/UpdateHost.exe","$root/native/whiteboard/FilteredDisplay.exe","$root/native/whiteboard/WindowAnchor.exe",
    "$root/native/share-audio/ShareAudio.exe","$root/native/WolfJamTimeline.exe",
    "$root/native/storage/node_modules/better-sqlite3-multiple-ciphers/prebuilds/win32-x64.node",
    "$root/native/storage/node_modules/classic-level/prebuilds/win32-x64/classic-level.node",
    "$root/native/signal/node_modules/@signalapp/libsignal-client-win32/prebuilds/win32-x64/@signalapp+libsignal-client.node",
    "$root/native/transport/runtime/vcruntime140.dll","$root/native/transport/node_modules/@number0/iroh-win32-x64-msvc/iroh.win32-x64-msvc.node")){
  if(!(Test-Path -LiteralPath $required -PathType Leaf)){throw 'Missing Windows build prerequisites. Run npm run prepare:windows first.'}
}
if((Get-FileHash -LiteralPath $tool).Hash -ne '3E7801DB1A5EDBEC91B49A24A094AAD776CB4515488EA5A4CA2289C400EADE2A'){
  throw 'Resource tool checksum mismatch.'
}
if($OutputFolder){
  $folder=[IO.Path]::GetFullPath($OutputFolder)
}else{
  $folder=$null
  $manifestPath=Join-Path $releaseDir 'manifest.json'
  if(Test-Path -LiteralPath $manifestPath){
    $previous=(Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json).portableFolder
    if($previous -match '^Turkcord-Portable(?:-[0-9]+(?:\.[0-9]+){1,2})?$'){
      $candidate=Join-Path $releaseDir $previous
      if(Test-Path -LiteralPath (Join-Path $candidate 'Turkcord.exe') -PathType Leaf){$folder=$candidate}
    }
  }
  if(!$folder){
    $existing=@(Get-ChildItem -LiteralPath $releaseDir -Directory -ErrorAction SilentlyContinue | Where-Object {
      $_.Name -match '^Turkcord-Portable(?:-[0-9]+(?:\.[0-9]+){1,2})?$' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'Turkcord.exe') -PathType Leaf)
    })
    if($existing.Count -gt 1){throw 'Multiple existing portable folders found. Specify the current folder using -OutputFolder.'}
    $folder=if($existing.Count -eq 1){$existing[0].FullName}else{Join-Path $releaseDir 'Turkcord-Portable'}
  }
}
$targetExe=Join-Path $folder 'Turkcord.exe'
if(Get-Process -Name Turkcord -ErrorAction SilentlyContinue | Where-Object Path -EQ $targetExe){
  throw 'Exit this Turkcord instance completely before updating the existing portable folder.'
}
$version='45.8.2'
$productVersion=(Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json).version
$zipName="electron-v$version-win32-x64.zip"
$expected='995589212D0DACEB6E37E828DCC565765C343ABA9BF2B7ACBC4F912C8B1BE3B3'
if(!$RuntimeZip){
  $cached=Get-ChildItem (Join-Path $env:LOCALAPPDATA 'electron/Cache') -Filter $zipName -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 1
  if($cached){$RuntimeZip=$cached.FullName}
  else{$RuntimeZip=Join-Path ([IO.Path]::GetTempPath()) $zipName
    if(!(Test-Path -LiteralPath $RuntimeZip)){Invoke-WebRequest -Uri "https://github.com/electron/electron/releases/download/v$version/$zipName" -OutFile $RuntimeZip}}
}
if((Get-FileHash -LiteralPath $RuntimeZip).Hash -ne $expected){throw 'Windows runtime checksum mismatch'}
New-Item -ItemType Directory -Force $folder | Out-Null
if(!(Test-Path -LiteralPath (Join-Path $folder 'Turkcord.exe'))){
  [IO.Compression.ZipFile]::ExtractToDirectory($RuntimeZip,$folder,$true)
  Rename-Item -LiteralPath (Join-Path $folder 'electron.exe') -NewName 'Turkcord.exe'
}
$defaultApp=Join-Path $folder 'resources/default_app.asar'
if(Test-Path -LiteralPath $defaultApp){Remove-Item -LiteralPath $defaultApp}
$exe=Join-Path $folder 'Turkcord.exe'
$metadata=[Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
if($metadata.ProductName -ne 'Turkcord' -or $metadata.ProductVersion -notin @($productVersion, "$productVersion.0")){
  $staged=Join-Path $folder 'Turkcord.branding.tmp'
  Copy-Item -LiteralPath $exe -Destination $staged -Force
  try{
    & $tool $staged --set-icon (Join-Path $root 'app/assets/brand/mark.ico') --set-version-string ProductName Turkcord --set-version-string FileDescription Turkcord --set-version-string OriginalFilename Turkcord.exe --set-version-string CompanyName Turkcord --set-file-version $productVersion --set-product-version $productVersion
    if($LASTEXITCODE -ne 0){throw 'Windows resource edit failed'}
    [IO.File]::Move($staged,$exe,$true)
  }finally{if(Test-Path -LiteralPath $staged){Remove-Item -LiteralPath $staged}}
}
$resources=Join-Path $folder 'resources/app'
New-Item -ItemType Directory -Force $resources | Out-Null
$appFiles=@('main.cjs','profile-compat.cjs','profile-transfer.cjs','updates.cjs','update-config.json','desktop-safety.cjs','accounts.cjs','portable-profiles.cjs','sync-store.cjs','sync-ipc.cjs','preload.cjs','peer-contract.cjs','peer-referral.cjs','peer-ledger.cjs','peer-network.cjs','peer-vault.cjs','peer-profile.cjs','peer-rooms.cjs','peer-space-governance.cjs','peer-room-invite.cjs','peer-room-proofs.cjs','peer-mail.cjs','peer-mail-runtime.cjs','transport-process.cjs','package.json')
$bundled=[Collections.Generic.List[string]]::new()
$appFiles += 'wolfjam.cjs','wolfjam-monitor.cjs','LICENSE'
foreach($file in $appFiles){
 $bundled.Add($file)
 Copy-Item -LiteralPath (Join-Path $root $file) -Destination (Join-Path $resources $file) -Force
}
foreach ($dir in @('app','native','vendor')) {
  $sourceDir=Join-Path $root $dir
  foreach ($item in Get-ChildItem -LiteralPath $sourceDir -File -Recurse -Force) {
    $relative=[IO.Path]::GetRelativePath($root,$item.FullName)
    $portablePath=$relative.Replace('\','/')
    if($portablePath -like 'native/storage/node_modules/better-sqlite3-multiple-ciphers/*' -and
       $portablePath -notmatch '^native/storage/node_modules/better-sqlite3-multiple-ciphers/(?:lib/.+\.js|package\.json|LICENSE|prebuilds/win32-x64\.node)$'){continue}
    if($portablePath -like 'native/storage/node_modules/*' -and $portablePath -notlike 'native/storage/node_modules/better-sqlite3-multiple-ciphers/*'){
      if($portablePath -match '/(?:\.bin|tests?|benchmark|node-addon-api|napi-macros|examples?)/|/\.package-lock\.json$'){continue}
      if($portablePath -match '/prebuilds/' -and $portablePath -notmatch '/prebuilds/win32-x64/classic-level\.node$'){continue}
      if($item.Name -notmatch '(?i)license|copying|notice' -and $item.Extension -notin @('.js','.cjs','.mjs','.json','.node')){continue}
    }
    if($portablePath -like 'native/signal/node_modules/*'){
      if($portablePath -match '/(?:\.bin|testing|tests?|__tests__|fixtures|win32-arm64)/|/\.package-lock\.json$'){continue}
      if($item.Name -notmatch '(?i)license|copying|acknowledgments|notice' -and
         $item.Extension -notin @('.js','.mjs','.cjs','.json','.node')){continue}
    }
    if($relative.Replace('\','/') -in @('native/WolfJamTab.exe','native/WolfJamTransport.exe')){continue}
    if($item.Extension -in @('.cs','.cpp','.map')){continue}
    # The worker imports the native binding directly. Omit the cross-platform
    # development package, its test fixtures and npm's temporary files.
    if($relative.Replace('\','/') -match '^native/transport/node_modules/(@number0/iroh/|\.bin/|\.package-lock\.json$)'){continue}
    # Keep dependency licenses, but leave test cases, CI files, TypeScript
    # declarations and command-line examples out of the desktop distribution.
    if($relative.Replace('\','/') -match '^native/transport/node_modules/.+/(?:test|example|cli)\.js$|^native/transport/node_modules/.+\.(?:ts|yml)$'){continue}
    if($relative -match '(^|[\\/])(\.wrangler|\.git|__pycache__|\.env[^\\/]*|\.dev\.vars|data)([\\/]|$)|\.(pem|key|log|sqlite|bak|tmp|pyc)$'){
      throw "Unexpected private or generated file in application inputs: $relative"
    }
    $bundled.Add($relative.Replace('\','/'))
    $target=Join-Path $resources $relative
    if ((Test-Path -LiteralPath $target -PathType Leaf) -and (Get-FileHash -LiteralPath $target).Hash -eq (Get-FileHash -LiteralPath $item.FullName).Hash) { continue }
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
    Copy-Item -LiteralPath $item.FullName -Destination $target -Force
  }
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Install-Update.ps1') -Destination $resources -Force
$bundled | ConvertTo-Json | Set-Content -Encoding utf8 -LiteralPath (Join-Path $releaseDir 'app-files.json')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Backup-LocalData.ps1') -Destination $folder -Force
$runtime=[IO.Compression.ZipFile]::OpenRead($RuntimeZip)
try{
 $members=@(foreach($entry in $runtime.Entries){
  if(!$entry.Name -or $entry.FullName -eq 'resources/default_app.asar'){continue}
  if($entry.FullName -eq 'electron.exe'){'Turkcord.exe'}else{$entry.FullName}
 })
 $members | ConvertTo-Json | Set-Content -Encoding utf8 -LiteralPath (Join-Path $root 'release/runtime-files.json')
}finally{$runtime.Dispose()}
Write-Output (Join-Path $folder 'Turkcord.exe')
