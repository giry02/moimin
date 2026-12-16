# PowerShell 7, Node 22+, JDK 21 and the Android SDK. The default build uses Android Views.
param(
  [string]$ToolsRoot=$(if($env:ANDROID_HOME){$env:ANDROID_HOME}elseif($env:ANDROID_SDK_ROOT){$env:ANDROID_SDK_ROOT}else{'D:/Moimin-Android-QA/moimin-apk/tools'}),
  [string]$Output,
  [switch]$WebPreview,
  [switch]$QaPackage,
  [ValidateRange(0,65535)][int]$LocalApiQaPort=0,
  [ValidateRange(0,65535)][int]$LocalAccountPort=0,
  [switch]$AccountOnly,
  [switch]$CompileOnly
)
$ErrorActionPreference='Stop'
function Invoke-NativeBuild([string]$exe, [string[]]$params) {
  & $exe @params
  if ($LASTEXITCODE -ne 0) { throw "$exe exited $LASTEXITCODE" }
}
$nativeApp=!($WebPreview -or $QaPackage)
$selectedModes=@($LocalApiQaPort,$LocalAccountPort,$AccountOnly) | Where-Object { $_ }
if (@($selectedModes).Count -gt 1 -or (!$nativeApp -and $selectedModes)) { throw 'Select one native account or QA build mode.' }
if ($AccountOnly -and [string]::IsNullOrWhiteSpace($env:MOIMIN_ANDROID_API_ORIGIN)) { throw '-AccountOnly requires an HTTPS MOIMIN_ANDROID_API_ORIGIN.' }
$jdk=Get-ChildItem -LiteralPath $ToolsRoot -Directory -Filter 'jdk-*' | Where-Object { Test-Path (Join-Path $_.FullName 'bin/javac.exe') } | Select-Object -First 1 -ExpandProperty FullName
if (!$jdk) { $jdk=$env:JAVA_HOME }
if (!$jdk -or !(Test-Path (Join-Path $jdk 'bin/javac.exe'))) { throw 'Set JAVA_HOME to an installed JDK 21.' }
$env:JAVA_HOME=$jdk
$bt=Join-Path $ToolsRoot 'build-tools-36/android-16'
$jar=Join-Path $ToolsRoot 'platform/android-36/android.jar'
if (!(Test-Path $bt)) { $bt=Join-Path $ToolsRoot 'build-tools/36.0.0' }
if (!(Test-Path $jar)) { $jar=Join-Path $ToolsRoot 'platforms/android-36/android.jar' }
if (!(Test-Path $jar)) { $jar=Join-Path $PSScriptRoot 'build/sdk/android-36/android.jar' }
if (!(Test-Path $jar)) { throw 'Install Android SDK Platform 36 under the selected SDK root.' }
$loopbackPort=if($LocalAccountPort){$LocalAccountPort}else{$LocalApiQaPort}
$mode=if($LocalAccountPort){'local-account'}elseif($AccountOnly){'account'}elseif($LocalApiQaPort){'local-qa'}else{'default'}
$appRoot=if($nativeApp){$PSScriptRoot}else{Join-Path $PSScriptRoot 'parity'}
$base=Join-Path $appRoot 'build'
$manifest=Join-Path $appRoot 'AndroidManifest.xml'
$assetName=switch($mode) {
  'local-account' {'local-account-assets'}
  'account' {'account-assets'}
  'local-qa' {'qa-assets'}
  default {if($nativeApp){'assets'}else{'web'}}
}
$assets=Join-Path $base $assetName
if(!$Output) {
  $file=switch($mode) {
    'local-account' {'moimin-native-local-account-1.1.4.apk'}
    'account' {'moimin-native-account-1.1.4.apk'}
    'local-qa' {'moimin-native-local-qa.apk'}
    default {if($nativeApp){'스팟인모임-네이티브-1.1.3.apk'}elseif($QaPackage){'moimin-qa.apk'}else{'스팟인모임-1.0.5.apk'}}
  }
  $Output=Join-Path $base $file
}
if (!$nativeApp -and !$CompileOnly) {
  Invoke-NativeBuild 'node' @("$appRoot/prepare.mjs")
}
if ($nativeApp -and !$CompileOnly) {
  if (Test-Path -LiteralPath $assets) {
    $resolved=(Resolve-Path -LiteralPath $assets).ProviderPath
    if ($resolved -ne [IO.Path]::GetFullPath($assets) -or (Split-Path -Leaf $resolved) -ne $assetName -or ((Get-Item -LiteralPath $assets).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected assets directory.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
  New-Item -ItemType Directory -Force -Path $assets | Out-Null
  $exportArgs=@("$PSScriptRoot/export.mjs",$assets,$mode)
  if ($loopbackPort) { $exportArgs += [string]$loopbackPort }
  Invoke-NativeBuild 'node' $exportArgs
}
$stage=Join-Path $base ('stage-'+[guid]::NewGuid().ToString('N'))
$classes=Join-Path $stage 'classes'
$dex=Join-Path $stage 'dex'
New-Item -ItemType Directory -Force -Path $classes,$dex | Out-Null
try {
  if($QaPackage) {
    $qa=(Get-Content -Raw -LiteralPath $manifest).Replace('kr.moimin.android.preview','kr.moimin.android.parityqa').Replace('android:debuggable="false"','android:debuggable="true"')
    $manifest=Join-Path $stage 'AndroidManifest.xml'
    [IO.File]::WriteAllText($manifest,$qa)
  }
  if ($nativeApp -and $mode -ne 'default') {
    $package=if($LocalAccountPort){'kr.moimin.android.localaccount'}elseif($AccountOnly){'kr.moimin.android.account'}else{'kr.moimin.android.localqa'}
    $variant=(Get-Content -Raw -Encoding UTF8 -LiteralPath $manifest).Replace('kr.moimin.android.nativeapp',$package)
    if ($LocalAccountPort -or $AccountOnly) {
      $variant=$variant.Replace('android:versionCode="4" android:versionName="1.1.3"','android:versionCode="5" android:versionName="1.1.4"')
    }
    if ($LocalAccountPort) { $variant=$variant.Replace('android:label="스팟인모임"','android:label="스팟인모임 로컬"') }
    if ($loopbackPort) {
      $variant=$variant.Replace('android:usesCleartextTraffic="false"','android:networkSecurityConfig="@xml/loopback"')
    }
    $manifest=Join-Path $stage 'AndroidManifest.xml'
    [IO.File]::WriteAllText($manifest,$variant)
  }
  $sourcePath="$appRoot/src"
  $sources=@(Get-ChildItem -LiteralPath $sourcePath -Filter '*.java' -File | Select-Object -ExpandProperty FullName)
  $sources+=Join-Path $PSScriptRoot 'common/SafeInsets.java'
  Invoke-NativeBuild "$jdk/bin/javac.exe" (@('--release','8','-encoding','UTF-8','-classpath',$jar,'-d',$classes)+$sources)
  if ($CompileOnly) { return }
  if ($nativeApp) { Invoke-NativeBuild 'node' @("$PSScriptRoot/resources.mjs","$stage/res",$assets) }
  $required=if($nativeApp){@('seed.json','public-config.json','semantic-search/kor-static-embedding-64.safetensors')}else{@('index.html','group-notifications-sw.js','model-license/LICENSE.txt')}
  foreach ($name in $required) {
    if (!(Test-Path -LiteralPath "$assets/$name")) { throw "Missing asset $name" }
  }
  Invoke-NativeBuild "$jdk/bin/jar.exe" @('--create','--file',"$stage/app.jar",'-C',$classes,'.')
  Invoke-NativeBuild "$bt/d8.bat" @('--release','--min-api','26','--lib',$jar,'--output',$dex,"$stage/app.jar")
  Invoke-NativeBuild "$bt/aapt2.exe" @('compile','--dir',"$PSScriptRoot/res",'-o',"$stage/app.zip")
  $resourceZips=@("$stage/app.zip")
  if($loopbackPort) {
    Invoke-NativeBuild "$bt/aapt2.exe" @('compile','--dir',"$PSScriptRoot/qa-res",'-o',"$stage/qa-res.zip")
    $resourceZips+="$stage/qa-res.zip"
  }
  if($nativeApp){
    Invoke-NativeBuild "$bt/aapt2.exe" @('compile','--dir',"$stage/res",'-o',"$stage/icons.zip")
    $resourceZips+="$stage/icons.zip"
  }
  $linked=Join-Path $stage 'linked.apk'
  Invoke-NativeBuild "$bt/aapt2.exe" (@('link','-o',$linked,'--manifest',$manifest,'-I',$jar)+$resourceZips)
  $zip=[IO.Compression.ZipFile]::Open($linked,[IO.Compression.ZipArchiveMode]::Update)
  try {
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,"$dex/classes.dex",'classes.dex')
    foreach ($file in Get-ChildItem -LiteralPath $assets -File -Recurse) {
      $entry='assets/'+[IO.Path]::GetRelativePath($assets,$file.FullName).Replace('\','/')
      $pattern=if($nativeApp){'\.(jpg|jpeg|png|webp|json|safetensors|md|txt)$'}else{'\.(jpg|jpeg|png|webp|json|safetensors|md|txt|html|js|css|gz|woff2?|svg|wasm)$'}
      if ($entry -notmatch $pattern) { throw "Unexpected asset $entry" }
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$file.FullName,$entry,[IO.Compression.CompressionLevel]::Optimal)
    }
  }
  finally { $zip.Dispose() }
  Invoke-NativeBuild "$bt/zipalign.exe" @('-f','4',$linked,"$stage/aligned.apk")
  # Keep the signing key outside the repository and protect its password with Windows DPAPI.
  $keys=Join-Path $env:LOCALAPPDATA 'Moimin/AndroidPreview'
  New-Item -Force -ItemType Directory -Path $keys | Out-Null
  $key=Join-Path $keys 'android-preview.p12'
  $secret=Join-Path $keys 'android-preview.dpapi'
  if (!(Test-Path $secret)) {
    if (Test-Path $key) { throw 'Unlock the existing preview key before building an update.' }
    $bytes=[byte[]]::new(32)
    [Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
    ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $secret
  }
  $env:MOIMIN_SIGN_PASS=[Net.NetworkCredential]::new('',(ConvertTo-SecureString (Get-Content $secret -Raw).Trim())).Password
  try {
    if (!(Test-Path $key)) {
      Invoke-NativeBuild "$jdk/bin/keytool.exe" @('-genkeypair','-storetype','PKCS12','-keystore',$key,'-storepass:env','MOIMIN_SIGN_PASS','-keypass:env','MOIMIN_SIGN_PASS','-alias','preview','-keyalg','RSA','-keysize','3072','-validity','10000','-dname','CN=Moimin Android Preview')
    }
    Invoke-NativeBuild "$bt/apksigner.bat" @('sign','--ks',$key,'--ks-key-alias','preview','--ks-pass','env:MOIMIN_SIGN_PASS','--key-pass','env:MOIMIN_SIGN_PASS','--v4-signing-enabled','false','--out',$Output,"$stage/aligned.apk")
  } finally { Remove-Item Env:MOIMIN_SIGN_PASS -ErrorAction SilentlyContinue }
  Invoke-NativeBuild "$bt/apksigner.bat" @('verify','--verbose',$Output)
  Invoke-NativeBuild "$bt/zipalign.exe" @('-c','4',$Output)
  Get-FileHash -LiteralPath $Output -Algorithm SHA256 | Format-List
} finally {
  $resolved=(Resolve-Path -LiteralPath $stage).ProviderPath
  if ((Split-Path -Parent $resolved) -eq [IO.Path]::GetFullPath($base) -and (Split-Path -Leaf $resolved) -match '^stage-[0-9a-f]{32}$') {
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
}
