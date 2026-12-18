# Native Kakao Maps Android SDK build. Gradle 8.13, JDK 21, Android SDK 36.
param(
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Output,
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$BuildDirectory,
    [string]$KakaoKeyFile,
    [string]$Gradle = 'gradle.bat',
    [string]$AndroidSdk = $env:ANDROID_HOME,
    [string]$GradleUserHome,
    [ValidateRange(0,65535)][int]$LocalAccountPort=0,
    [switch]$AccountOnly,
    [switch]$Unsigned
)
$ErrorActionPreference='Stop'

function Invoke-BuildTool([string]$Executable, [string[]]$Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable exited $LASTEXITCODE." }
}

if ($LocalAccountPort -and $AccountOnly) { throw 'Select one account build mode.' }
if ($AccountOnly -and [string]::IsNullOrWhiteSpace($env:MOIMIN_ANDROID_API_ORIGIN)) {
    throw 'An HTTPS MOIMIN_ANDROID_API_ORIGIN is required for the account APK.'
}
if (!$AndroidSdk) { $AndroidSdk=$env:ANDROID_SDK_ROOT }
if (!$AndroidSdk -or !(Test-Path (Join-Path $AndroidSdk 'platforms/android-36/android.jar'))) {
    throw 'Set AndroidSdk to an Android SDK with Platform 36 installed.'
}
$env:ANDROID_HOME=(Resolve-Path -LiteralPath $AndroidSdk).Path
$env:ANDROID_SDK_ROOT=$env:ANDROID_HOME
if (!$env:JAVA_HOME -or !(Test-Path (Join-Path $env:JAVA_HOME 'bin/java.exe'))) {
    throw 'Set JAVA_HOME to the installed JDK before running this build.'
}
$nativeKey=if($KakaoKeyFile){(Get-Content -Raw -Encoding UTF8 -LiteralPath $KakaoKeyFile).Trim()}else{([string]$env:MOIMIN_KAKAO_NATIVE_APP_KEY).Trim()}
if ($nativeKey -notmatch '^[0-9a-f]{32}$') {
    throw 'Set the Kakao native application key using KakaoKeyFile or MOIMIN_KAKAO_NATIVE_APP_KEY.'
}

$applicationId=if($LocalAccountPort){'kr.moimin.android.localaccount'}elseif($AccountOnly){'kr.moimin.android.account'}else{'kr.moimin.android.nativeapp'}
$mode=if($LocalAccountPort){'local-account'}elseif($AccountOnly){'account'}else{'default'}
$base=[IO.Path]::GetFullPath($BuildDirectory)
$Output=[IO.Path]::GetFullPath($Output)
if (!$GradleUserHome) { $GradleUserHome=Join-Path $base 'gradle' }
$prepared=Join-Path $base ('kakao-' + [guid]::NewGuid().ToString('N'))
$assets=Join-Path $prepared 'assets'
$res=Join-Path $prepared 'configuration'
$values=Join-Path $res 'values'
New-Item -ItemType Directory -Path $values,$assets -Force | Out-Null
New-Item -ItemType Directory -Path (Split-Path -Parent $Output) -Force | Out-Null

try {
    # The installed client requires its platform-bound native application key.
    # Generate this resource outside the repository. REST and administrator keys are never used here.
    [IO.File]::WriteAllText((Join-Path $values 'kakao.xml'), "<resources><string name=`"moimin_kakao_native_app_key`" translatable=`"false`">$nativeKey</string></resources>")
    Remove-Variable nativeKey

    $manifest=[xml](Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'AndroidManifest.xml'))
    $android='http://schemas.android.com/apk/res/android'
    $versionCode=$manifest.DocumentElement.GetAttribute('versionCode',$android)
    $versionName=$manifest.DocumentElement.GetAttribute('versionName',$android)
    $manifest.DocumentElement.RemoveAttribute('package')
    $manifest.DocumentElement.RemoveAttribute('versionCode',$android)
    $manifest.DocumentElement.RemoveAttribute('versionName',$android)
    function Set-AndroidAttribute([Xml.XmlElement]$Node,[string]$Name,[string]$Value) {
        $attr=$manifest.CreateAttribute('android',$Name,$android)
        $attr.Value=$Value
        [void]$Node.Attributes.SetNamedItem($attr)
    }
    $application=$manifest.DocumentElement.application
    $application.RemoveAttribute('debuggable',$android)
    if ($LocalAccountPort) {
        $application.RemoveAttribute('usesCleartextTraffic',$android)
        Set-AndroidAttribute $application 'networkSecurityConfig' '@xml/loopback'
        Set-AndroidAttribute $application 'label' '스팟인모임 로컬'
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'qa-res/xml') -Destination $res -Recurse
    }
    $metadata=$manifest.CreateElement('meta-data')
    Set-AndroidAttribute $metadata 'name' 'kr.moimin.android.KAKAO_NATIVE_APP_KEY'
    Set-AndroidAttribute $metadata 'value' '@string/moimin_kakao_native_app_key'
    [void]$application.AppendChild($metadata)
    $manifest.Save((Join-Path $prepared 'AndroidManifest.xml'))

    $exportArgs=@((Join-Path $PSScriptRoot 'export.mjs'),$assets,$mode)
    if($LocalAccountPort){$exportArgs += [string]$LocalAccountPort}
    Invoke-BuildTool 'node' $exportArgs
    Invoke-BuildTool 'node' @((Join-Path $PSScriptRoot 'resources.mjs'),(Join-Path $prepared 'icons'),$assets)
    Invoke-BuildTool $Gradle @('--project-dir',(Join-Path $PSScriptRoot 'kakao'),'--gradle-user-home',$GradleUserHome,
        '--project-cache-dir',(Join-Path $prepared 'project-cache'),'--no-daemon','--console=plain','assembleRelease',
        "-Pprepared=$prepared","-PmoiminApplicationId=$applicationId","-PmoiminVersionCode=$versionCode","-PmoiminVersionName=$versionName")
    $unsignedApk=Join-Path $prepared 'build/outputs/apk/release/moimin-android-kakao-release-unsigned.apk'
    if (!(Test-Path -LiteralPath $unsignedApk)) { throw 'Gradle did not create the expected Android APK.' }
    if ($Unsigned) {
        Copy-Item -LiteralPath $unsignedApk -Destination $Output -Force
    } else {
        $signer=Join-Path $env:ANDROID_HOME 'build-tools/36.0.0/apksigner.bat'
        $keys=Join-Path $env:LOCALAPPDATA 'Moimin/AndroidPreview'
        $privateKey=Join-Path $keys 'android-preview.p12'
        $encryptedSecret=Join-Path $keys 'android-preview.dpapi'
        if (!(Test-Path -LiteralPath $privateKey) -or !(Test-Path -LiteralPath $encryptedSecret)) {
            throw 'The existing Moimin signing key is required to sign an update.'
        }
        $env:MOIMIN_SIGN_PASS=[Net.NetworkCredential]::new('',(ConvertTo-SecureString (Get-Content $encryptedSecret -Raw).Trim())).Password
        try {
            Invoke-BuildTool $signer @('sign','--ks',$privateKey,'--ks-key-alias','preview','--ks-pass','env:MOIMIN_SIGN_PASS',
                '--key-pass','env:MOIMIN_SIGN_PASS','--v4-signing-enabled','false','--out',$Output,$unsignedApk)
            Invoke-BuildTool $signer @('verify','--verbose',$Output)
        } finally { Remove-Item Env:MOIMIN_SIGN_PASS -ErrorAction SilentlyContinue }
    }
    Get-FileHash -LiteralPath $Output -Algorithm SHA256
} finally {
    # Remove generated client resources and all build intermediates from the temporary staging tree.
    if (Test-Path -LiteralPath $prepared) {
        $resolved=(Resolve-Path -LiteralPath $prepared).ProviderPath
        if ((Split-Path -Parent $resolved) -eq $base -and (Split-Path -Leaf $resolved) -match '^kakao-[0-9a-f]{32}$') {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
