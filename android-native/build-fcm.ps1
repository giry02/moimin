# Build the optional native Firebase Messaging APK using Gradle 8.13 and Android SDK 36.
param(
    [string]$FirebaseConfig,
    [switch]$RuntimeFirebaseConfig,
    [string]$KakaoKeyFile,
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Output,
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$BuildDirectory,
    [string]$Gradle = 'gradle.bat',
    [string]$AndroidSdk = $env:ANDROID_HOME,
    [string]$GradleUserHome,
    [ValidateRange(0,65535)][int]$LocalAccountPort=0,
    [switch]$Unsigned
)
$ErrorActionPreference='Stop'

function Invoke-BuildTool([string]$Executable, [string[]]$Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable exited $LASTEXITCODE." }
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
if (!$LocalAccountPort -and [string]::IsNullOrWhiteSpace($env:MOIMIN_ANDROID_API_ORIGIN)) {
    throw 'An HTTPS MOIMIN_ANDROID_API_ORIGIN is required for the account APK.'
}

$applicationId=if($LocalAccountPort){'kr.moimin.android.localaccount'}else{'kr.moimin.android.account'}
if ([bool]$FirebaseConfig -eq [bool]$RuntimeFirebaseConfig) { throw 'Choose FirebaseConfig or RuntimeFirebaseConfig.' }
if ($FirebaseConfig) {
$firebase=Get-Content -Raw -Encoding UTF8 -LiteralPath $FirebaseConfig | ConvertFrom-Json
$clients=@($firebase.client | Where-Object {$_.client_info.android_client_info.package_name -eq $applicationId})
if($firebase.private_key -or $clients.Count -ne 1) { throw "Firebase Android client config must match $applicationId." }
$sender=[string]$firebase.project_info.project_number
$project=[string]$firebase.project_info.project_id
$appId=[string]$clients[0].client_info.mobilesdk_app_id
$key=[string]$clients[0].api_key[0].current_key
$appIdPattern='^1:{0}:android:[0-9a-f]{{10,64}}$' -f $sender
if($sender -notmatch '^[0-9]{6,20}$' -or $project -cnotmatch '^[a-z][a-z0-9-]{4,28}[a-z0-9]$' -or
    $appId -cnotmatch $appIdPattern -or $key -cnotmatch '^AIza[a-zA-Z0-9_-]{30,80}$') {
    throw 'Firebase client configuration is invalid.'
}
}

$kakaoNativeKey=if($KakaoKeyFile){(Get-Content -Raw -Encoding UTF8 -LiteralPath $KakaoKeyFile).Trim()}else{([string]$env:MOIMIN_KAKAO_NATIVE_APP_KEY).Trim()}
if ($KakaoKeyFile -or $kakaoNativeKey) {
    if ($kakaoNativeKey -cnotmatch '^[0-9a-f]{32}$') { throw 'The Kakao native app client key is invalid.' }
}
$includeKakao= -not [string]::IsNullOrEmpty($kakaoNativeKey)

$base=[IO.Path]::GetFullPath($BuildDirectory)
$Output=[IO.Path]::GetFullPath($Output)
if (!$GradleUserHome) { $GradleUserHome=Join-Path $base 'gradle' }
$prepared=Join-Path $base ('fcm-' + [guid]::NewGuid().ToString('N'))
$assets=Join-Path $prepared 'assets'
$res=Join-Path $prepared 'configuration'
$values=Join-Path $res 'values'
New-Item -ItemType Directory -Path $values,$assets -Force | Out-Null
New-Item -ItemType Directory -Path (Split-Path -Parent $Output) -Force | Out-Null
try {
    if ($includeKakao) {
        [IO.File]::WriteAllText((Join-Path $values 'kakao.xml'), "<resources><string name=`"moimin_kakao_native_app_key`" translatable=`"false`">$kakaoNativeKey</string></resources>")
    }
    Remove-Variable kakaoNativeKey

    if ($FirebaseConfig) {
    [IO.File]::WriteAllText((Join-Path $values 'firebase.xml'),@"
<resources>
    <string name="google_app_id" translatable="false">$appId</string>
    <string name="google_api_key" translatable="false">$key</string>
    <string name="project_id" translatable="false">$project</string>
    <string name="gcm_defaultSenderId" translatable="false">$sender</string>
</resources>
"@)
    }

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
    if ($RuntimeFirebaseConfig) { Set-AndroidAttribute $application 'name' 'kr.moimin.android.MoiminFirebaseApplication' }
    if ($LocalAccountPort) {
        $application.RemoveAttribute('usesCleartextTraffic',$android)
        Set-AndroidAttribute $application 'networkSecurityConfig' '@xml/loopback'
        Set-AndroidAttribute $application 'label' '스팟인모임 로컬'
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'qa-res/xml') -Destination $res -Recurse
    }
    if (-not @($manifest.DocumentElement.'uses-permission' | Where-Object { $_.GetAttribute('name',$android) -eq 'android.permission.POST_NOTIFICATIONS' }).Count) {
        $permission=$manifest.CreateElement('uses-permission')
        Set-AndroidAttribute $permission 'name' 'android.permission.POST_NOTIFICATIONS'
        [void]$manifest.DocumentElement.InsertBefore($permission,$application)
    }
    $metadata=$manifest.CreateElement('meta-data')
    Set-AndroidAttribute $metadata 'name' 'firebase_messaging_auto_init_enabled'
    Set-AndroidAttribute $metadata 'value' 'false'
    [void]$application.AppendChild($metadata)
    if ($includeKakao) {
        $metadata=$manifest.CreateElement('meta-data')
        Set-AndroidAttribute $metadata 'name' 'kr.moimin.android.KAKAO_NATIVE_APP_KEY'
        Set-AndroidAttribute $metadata 'value' '@string/moimin_kakao_native_app_key'
        [void]$application.AppendChild($metadata)
    }
    $service=$manifest.CreateElement('service')
    Set-AndroidAttribute $service 'name' 'kr.moimin.android.MoiminFirebaseMessagingService'
    Set-AndroidAttribute $service 'exported' 'false'
    $intentFilter=$manifest.CreateElement('intent-filter')
    $action=$manifest.CreateElement('action')
    Set-AndroidAttribute $action 'name' 'com.google.firebase.MESSAGING_EVENT'
    [void]$intentFilter.AppendChild($action)
    [void]$service.AppendChild($intentFilter)
    [void]$application.AppendChild($service)
    $manifest.Save((Join-Path $prepared 'AndroidManifest.xml'))

    $mode=if($LocalAccountPort){'local-account'}else{'account'}
    $exportArgs=@((Join-Path $PSScriptRoot 'export.mjs'),$assets,$mode)
    if($LocalAccountPort){$exportArgs += [string]$LocalAccountPort}
    Invoke-BuildTool 'node' $exportArgs
    Invoke-BuildTool 'node' @((Join-Path $PSScriptRoot 'resources.mjs'),(Join-Path $prepared 'icons'),$assets)
    Invoke-BuildTool $Gradle @('--project-dir',(Join-Path $PSScriptRoot 'push'),'--gradle-user-home',$GradleUserHome,
        '--project-cache-dir',(Join-Path $prepared 'project-cache'),'--no-daemon','--console=plain','assembleRelease',
        "-Pprepared=$prepared","-PmoiminApplicationId=$applicationId","-PmoiminVersionCode=$versionCode","-PmoiminVersionName=$versionName",
        "-PincludeKakao=$($includeKakao.ToString().ToLowerInvariant())")

    $unsignedApk=Join-Path $prepared 'build/outputs/apk/release/moimin-android-push-release-unsigned.apk'
    if (!(Test-Path -LiteralPath $unsignedApk)) { throw 'Gradle did not create the expected Android APK.' }
    if ($Unsigned) {
        Copy-Item -LiteralPath $unsignedApk -Destination $Output
    } else {
        $signer=Join-Path $env:ANDROID_HOME 'build-tools/36.0.0/apksigner.bat'
        $keys=Join-Path $env:LOCALAPPDATA 'Moimin/AndroidPreview'
        $privateKey=Join-Path $keys 'android-preview.p12'
        $encryptedSecret=Join-Path $keys 'android-preview.dpapi'
        if (!(Test-Path -LiteralPath $privateKey) -or !(Test-Path -LiteralPath $encryptedSecret)) {
            throw 'The existing Moimin Android signing key is required to sign an update.'
        }
        $env:MOIMIN_FCM_SIGN_PASS=[Net.NetworkCredential]::new('',(ConvertTo-SecureString (Get-Content $encryptedSecret -Raw).Trim())).Password
        try {
            Invoke-BuildTool $signer @('sign','--ks',$privateKey,'--ks-key-alias','preview','--ks-pass','env:MOIMIN_FCM_SIGN_PASS',
                '--key-pass','env:MOIMIN_FCM_SIGN_PASS','--v4-signing-enabled','false','--out',$Output,$unsignedApk)
            Invoke-BuildTool $signer @('verify','--verbose',$Output)
        } finally { Remove-Item Env:MOIMIN_FCM_SIGN_PASS -ErrorAction SilentlyContinue }
    }
    Get-FileHash -LiteralPath $Output -Algorithm SHA256
} finally {
    if (Test-Path -LiteralPath $prepared) {
        $resolved=(Resolve-Path -LiteralPath $prepared).ProviderPath
        if ((Split-Path -Parent $resolved) -eq $base -and (Split-Path -Leaf $resolved) -match '^fcm-[0-9a-f]{32}$') {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
