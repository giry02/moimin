[CmdletBinding()]
param(
    [switch]$WithoutAi,
    [switch]$WithoutDirections,
    [string]$KakaoSecretFile = $env:SPOTLOG_KAKAO_REST_DPAPI_FILE
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node.exe).Source
$sitePort = 5217
$planningPort = 8791
$directionsPort = 8792
$localAddress = '127.0.0.1'
$origin = "http://${localAddress}:$sitePort"
$catalog = Join-Path $project '.local/public-planning-catalog.json'
$defaultModelUrl = 'http://127.0.0.1:11435/v1/chat/completions'
$serverSecrets = @('SPOTLOG_PLANNING_AI_MODEL_KEY', 'SPOTLOG_KAKAO_REST_API_KEY')

function Test-LocalPort([int]$Port, [string]$Address = $localAddress) {
    $socket = [System.Net.Sockets.TcpClient]::new()
    try {
        return $socket.ConnectAsync($Address, $Port).Wait(250) -and $socket.Connected
    } catch {
        return $false
    } finally {
        $socket.Dispose()
    }
}

function Save-ProcessEnvironment([hashtable]$Values) {
    $previous = @{}
    foreach ($name in $Values.Keys) {
        $previous[$name] = [System.Environment]::GetEnvironmentVariable($name, 'Process')
        [System.Environment]::SetEnvironmentVariable($name, $Values[$name], 'Process')
    }
    return $previous
}

function Restore-ProcessEnvironment([hashtable]$Values) {
    foreach ($name in $Values.Keys) {
        [System.Environment]::SetEnvironmentVariable($name, $Values[$name], 'Process')
    }
}

function Start-LocalGateway([string]$Entry, [int]$Port, [hashtable]$Settings, [string]$LogName) {
    if (Test-LocalPort $Port) { throw "Port $Port is already in use." }
    foreach ($secret in $serverSecrets) {
        if (!$Settings.ContainsKey($secret)) { $Settings[$secret] = $null }
    }
    $previous = Save-ProcessEnvironment $Settings
    $errorLog = Join-Path $project ".local/$LogName.stderr.log"
    try {
        $processOptions = @{
            FilePath = $node; ArgumentList = $Entry; WorkingDirectory = $project; PassThru = $true
            WindowStyle = 'Hidden'; RedirectStandardOutput = (Join-Path $project ".local/$LogName.log")
            RedirectStandardError = $errorLog
        }
        $gateway = Start-Process @processOptions
    } finally {
        Restore-ProcessEnvironment $previous
    }
    try {
        for ($attempt = 0; $attempt -lt 40 -and !$gateway.HasExited; $attempt++) {
            if (Test-LocalPort $Port) { return $gateway }
            Start-Sleep -Milliseconds 100
        }
        throw "The $LogName service did not start. Check $errorLog"
    } catch {
        Stop-Process -InputObject $gateway -ErrorAction SilentlyContinue
        throw
    }
}

$gateways = @()
$exitCode = 0
$previousVite = $null
$viteSettings = @{
    VITE_ACCOUNT_REVIEW_MODE = '1'
    VITE_PLANNING_AI_ENDPOINT = $null
    VITE_CHAT_AI_ENDPOINT = $null
    VITE_PLACE_DIRECTIONS_ENDPOINT = $null
    SPOTLOG_PLANNING_AI_DEV_TARGET = $null
    SPOTLOG_PLACE_DIRECTIONS_DEV_TARGET = $null
    SPOTLOG_PLANNING_AI_MODEL_KEY = $null
    SPOTLOG_KAKAO_REST_API_KEY = $null
}
Push-Location -LiteralPath $project
try {
    if (!(Test-Path -LiteralPath 'node_modules/vite/bin/vite.js' -PathType Leaf)) { throw 'Run npm run setup first.' }
    if (Test-LocalPort $sitePort) { throw "Port $sitePort is already in use." }
    $null = New-Item -ItemType Directory -Path (Join-Path $project '.local') -Force

    if (!$WithoutAi) {
        $modelUrl = $env:SPOTLOG_PLANNING_AI_MODEL_URL
        if (!$modelUrl) { $modelUrl = $defaultModelUrl }
        $modelEndpoint = [System.Uri]::new($modelUrl, [System.UriKind]::Absolute)
        if ($modelEndpoint.IsLoopback -and !(Test-LocalPort $modelEndpoint.Port $modelEndpoint.DnsSafeHost)) {
            Write-Host "AI service is unavailable at $($modelEndpoint.Host):$($modelEndpoint.Port). The site will still start."
        } else {
            if (!(Test-Path -LiteralPath $catalog -PathType Leaf)) { throw 'Run npm run setup to generate the public place catalog.' }
            $modelKey = $env:SPOTLOG_PLANNING_AI_MODEL_KEY
            if (!$modelKey) {
                $modelKeyFile = $env:SPOTLOG_PLANNING_AI_MODEL_KEY_FILE
                if (!$modelKeyFile -and $modelEndpoint.AbsoluteUri -ceq $defaultModelUrl -and $env:LOCALAPPDATA) {
                    $localModelKeyFile = Join-Path $env:LOCALAPPDATA 'SpotlogAI/llama-api.key'
                    if (Test-Path -LiteralPath $localModelKeyFile -PathType Leaf) { $modelKeyFile = $localModelKeyFile }
                }
                if ($modelKeyFile) { $modelKey = (Get-Content -LiteralPath $modelKeyFile -Raw).Trim() }
            }
            $gateways += Start-LocalGateway 'web/server/startPlanningAi.mjs' $planningPort @{
                SPOTLOG_PLANNING_AI_PORT = [string]$planningPort
                SPOTLOG_PLANNING_AI_ORIGIN = $origin
                SPOTLOG_PLANNING_AI_CATALOG = $catalog
                SPOTLOG_PLANNING_AI_MODEL_URL = $modelUrl
                SPOTLOG_PLANNING_AI_MODEL_KEY = $modelKey
                SPOTLOG_LOCAL_CHAT_AI = '1'
            } 'planning'
            $viteSettings.VITE_PLANNING_AI_ENDPOINT = '/api/planning-ai'
            $viteSettings.VITE_CHAT_AI_ENDPOINT = '/api/chat-ai'
            $viteSettings.SPOTLOG_PLANNING_AI_DEV_TARGET = "http://${localAddress}:$planningPort"
        }
    }

    if (!$WithoutDirections) {
        $kakaoKey = $env:SPOTLOG_KAKAO_REST_API_KEY
        if (!$kakaoKey -and $KakaoSecretFile) {
            $encrypted = Get-Content -LiteralPath $KakaoSecretFile -Raw | ConvertTo-SecureString
            $kakaoKey = [System.Net.NetworkCredential]::new('', $encrypted).Password
            $encrypted.Dispose()
        }
        if ($kakaoKey) {
            $kakaoKey = $kakaoKey.Trim()
            if ($kakaoKey -notmatch '^[a-fA-F0-9]{32}$') { throw 'The configured Kakao REST API key has an unexpected format.' }
            $gateways += Start-LocalGateway 'web/server/startPlaceDirections.mjs' $directionsPort @{
                SPOTLOG_DIRECTIONS_PORT = [string]$directionsPort
                SPOTLOG_DIRECTIONS_HOST = $localAddress
                SPOTLOG_DIRECTIONS_ALLOWED_ORIGINS = $origin
                SPOTLOG_KAKAO_REST_API_KEY = $kakaoKey
            } 'directions'
            $viteSettings.VITE_PLACE_DIRECTIONS_ENDPOINT = '/api/place-directions'
            $viteSettings.SPOTLOG_PLACE_DIRECTIONS_DEV_TARGET = "http://${localAddress}:$directionsPort"
        }
    }

    $previousVite = Save-ProcessEnvironment $viteSettings
    & $node 'node_modules/vite/bin/vite.js' --config web/vite.groups.config.ts --host $localAddress --port $sitePort --strictPort
    $exitCode = $LASTEXITCODE
} finally {
    if ($null -ne $previousVite) { Restore-ProcessEnvironment $previousVite }
    foreach ($gateway in $gateways) {
        Stop-Process -InputObject $gateway -ErrorAction SilentlyContinue
        $gateway.Dispose()
    }
    Pop-Location
}
exit $exitCode
