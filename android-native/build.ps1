# PowerShell 7, Node 22+, JDK 21 and the Android SDK. The default app uses the deployed Moimin release.
param(
  [string]$ToolsRoot='D:/Moimin-Android-QA/moimin-apk/tools',
  [string]$Output,
  [switch]$LegacyPreview,
  [switch]$QaPackage,
  [switch]$LiveReference,
  [switch]$ReuseAssets,
  [switch]$CompileOnly
)
$ErrorActionPreference='Stop'
function Invoke-NativeBuild([string]$exe, [string[]]$params) {
  & $exe @params
  if ($LASTEXITCODE -ne 0) { throw "$exe exited $LASTEXITCODE" }
}
$jdk=Get-ChildItem -LiteralPath $ToolsRoot -Directory -Filter 'jdk-*' | Where-Object { Test-Path (Join-Path $_.FullName 'bin/javac.exe') } | Select-Object -First 1 -ExpandProperty FullName
if (!$jdk) { $jdk=$env:JAVA_HOME }
$env:JAVA_HOME=$jdk
$bt=Join-Path $ToolsRoot 'build-tools-36/android-16'
$jar=Join-Path $ToolsRoot 'platform/android-34/android.jar'
if (!(Test-Path $bt)) { $bt=Join-Path $ToolsRoot 'build-tools/36.0.0' }
if (!(Test-Path $jar)) { $jar=Join-Path $ToolsRoot 'platforms/android-34/android.jar' }
if ($LiveReference -and (!$QaPackage -or $LegacyPreview)) { throw 'Live reference is only allowed for the isolated QA package.' }
$appRoot=if($LegacyPreview){$PSScriptRoot}else{Join-Path $PSScriptRoot 'parity'}
$base=Join-Path $appRoot 'build'
$manifest=Join-Path $appRoot 'AndroidManifest.xml'
$assets=if($LegacyPreview){Join-Path $base 'assets'}else{Join-Path $base 'web'}
if(!$Output) {
  $file=if($LiveReference){'live-website-test.apk'}elseif($LegacyPreview){'moimin-native-preview.apk'}elseif($QaPackage){'moimin-qa.apk'}else{'스팟인모임-1.0.5.apk'}
  $Output=Join-Path $base $file
}
if (!$LegacyPreview -and !$LiveReference -and !$ReuseAssets -and !$CompileOnly) {
  Invoke-NativeBuild 'node' @("$appRoot/prepare.mjs")
}
if ($LegacyPreview -and !$ReuseAssets -and !$CompileOnly) {
  if (Test-Path -LiteralPath $assets) {
    $resolved=(Resolve-Path -LiteralPath $assets).ProviderPath
    if ($resolved -ne [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'build/assets'))) { throw 'Unexpected assets directory.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
  New-Item -ItemType Directory -Force -Path $assets | Out-Null
  Invoke-NativeBuild 'node' @("$PSScriptRoot/export.mjs",$assets)
  Invoke-NativeBuild 'node' @("$PSScriptRoot/resources.mjs","$base/res",$assets)
}
$stage=Join-Path $base ('stage-'+[guid]::NewGuid().ToString('N'))
$classes=Join-Path $stage 'classes'
$dex=Join-Path $stage 'dex'
New-Item -ItemType Directory -Force -Path $classes,$dex | Out-Null
try {
  if($QaPackage) {
    if($LegacyPreview){throw 'QA package is for the current app only.'}
    $qa=(Get-Content -Raw -LiteralPath $manifest).Replace('kr.moimin.android.preview','kr.moimin.android.parityqa').Replace('android:debuggable="false"','android:debuggable="true"')
    if($LiveReference) {
      $qa=$qa.Replace('kr.moimin.android.parityqa','kr.moimin.android.webref') -replace '<provider [^>]+/>',''
      $assets=Join-Path $stage 'empty'
      New-Item -ItemType Directory -Path $assets | Out-Null
    }
    $manifest=Join-Path $stage 'AndroidManifest.xml'
    [IO.File]::WriteAllText($manifest,$qa)
  }
  $sourcePath=if($LiveReference){"$appRoot/reference"}else{"$appRoot/src"}
  $sources=@(Get-ChildItem -LiteralPath $sourcePath -Filter '*.java' -File | Select-Object -ExpandProperty FullName)
  Invoke-NativeBuild "$jdk/bin/javac.exe" (@('--release','8','-encoding','UTF-8','-classpath',$jar,'-d',$classes)+$sources)
  if ($CompileOnly) { return }
  $required=if($LiveReference){@()}elseif($LegacyPreview){@('seed.json','review.json','public-config.json','semantic-search/kor-static-embedding-64.safetensors')}else{@('index.html','group-notifications-sw.js','model-license/LICENSE.txt')}
  foreach ($name in $required) {
    if (!(Test-Path -LiteralPath "$assets/$name")) { throw "Missing asset $name" }
  }
  Invoke-NativeBuild "$jdk/bin/jar.exe" @('--create','--file',"$stage/app.jar",'-C',$classes,'.')
  Invoke-NativeBuild "$bt/d8.bat" @('--release','--min-api','26','--lib',$jar,'--output',$dex,"$stage/app.jar")
  Invoke-NativeBuild "$bt/aapt2.exe" @('compile','--dir',"$PSScriptRoot/res",'-o',"$stage/app.zip")
  $resourceZips=@("$stage/app.zip")
  if($LegacyPreview){
    Invoke-NativeBuild "$bt/aapt2.exe" @('compile','--dir',"$base/res",'-o',"$stage/icons.zip")
    $resourceZips+="$stage/icons.zip"
  }
  $linked=Join-Path $stage 'linked.apk'
  Invoke-NativeBuild "$bt/aapt2.exe" (@('link','-o',$linked,'--manifest',$manifest,'-I',$jar)+$resourceZips)
  $zip=[IO.Compression.ZipFile]::Open($linked,[IO.Compression.ZipArchiveMode]::Update)
  try {
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,"$dex/classes.dex",'classes.dex')
    foreach ($file in Get-ChildItem -LiteralPath $assets -File -Recurse) {
      $entry='assets/'+[IO.Path]::GetRelativePath($assets,$file.FullName).Replace('\','/')
      if ($entry -notmatch '\.(jpg|jpeg|png|webp|json|safetensors|md|txt|html|js|css|gz|woff2?|svg|wasm)$') { throw "Unexpected asset $entry" }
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
