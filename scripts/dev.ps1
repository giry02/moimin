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
$apiPort = 8793
$localAddress = '127.0.0.1'
$origin = "http://${localAddress}:$sitePort"
$catalog = Join-Path $project '.local/public-planning-catalog.json'
$defaultModelUrl = 'http://127.0.0.1:11435/v1/chat/completions'
$serverSecrets = @('SPOTLOG_PLANNING_AI_MODEL_KEY', 'MOIMIN_AI_MODEL_KEY', 'SPOTLOG_KAKAO_REST_API_KEY')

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
    VITE_ACCOUNT_REVIEW_MODE = '0'
    VITE_MOIMIN_BACKEND = 'local'
    SPOTLOG_DEV_API_TARGET = "http://${localAddress}:$apiPort"
    VITE_PLANNING_AI_ENDPOINT = $null
    VITE_CHAT_AI_ENDPOINT = $null
    VITE_PLACE_DIRECTIONS_ENDPOINT = $null
    SPOTLOG_PLANNING_AI_DEV_TARGET = $null
    SPOTLOG_PLACE_DIRECTIONS_DEV_TARGET = $null
    SPOTLOG_PLANNING_AI_MODEL_KEY = $null
    MOIMIN_AI_MODEL_KEY = $null
    SPOTLOG_KAKAO_REST_API_KEY = $null
}
$apiSettings = @{
    MOIMIN_PORT = [string]$apiPort
    MOIMIN_ORIGIN = $origin
    MOIMIN_PUBLIC_CATALOG_FILE = $catalog
    MOIMIN_RAG_SEMANTIC_ENABLED = if ($WithoutAi) { '0' } else { '1' }
    MOIMIN_AI_MODEL_URL = $null
    MOIMIN_AI_MODEL = $null
    MOIMIN_AI_MODEL_KEY = $null
    MOIMIN_ROOM_AI_ENABLED = '0'
    MOIMIN_CHAT_AI_ENABLED = '0'
}
Push-Location -LiteralPath $project
try {
    if (!(Test-Path -LiteralPath 'node_modules/vite/bin/vite.js' -PathType Leaf)) { throw 'Run npm run setup first.' }
    if (Test-LocalPort $sitePort) { throw "Port $sitePort is already in use." }
    $null = New-Item -ItemType Directory -Path (Join-Path $project '.local') -Force
    & $node web/server/exportPlanningCatalog.mjs $catalog
    if ($LASTEXITCODE -ne 0) { throw 'Public place catalog export failed. Run npm run setup first.' }

    if (!$WithoutAi) {
        $modelUrl = $env:MOIMIN_AI_MODEL_URL
        if (!$modelUrl) { $modelUrl = $env:SPOTLOG_PLANNING_AI_MODEL_URL }
        if (!$modelUrl) { $modelUrl = $defaultModelUrl }
        $modelEndpoint = [System.Uri]::new($modelUrl, [System.UriKind]::Absolute)
        if ($modelEndpoint.IsLoopback -and !(Test-LocalPort $modelEndpoint.Port $modelEndpoint.DnsSafeHost)) {
            Write-Host "AI service is unavailable at $($modelEndpoint.Host):$($modelEndpoint.Port). The site will still start."
        } else {
            $modelKey = $env:MOIMIN_AI_MODEL_KEY
            if (!$modelKey) { $modelKey = $env:SPOTLOG_PLANNING_AI_MODEL_KEY }
            if (!$modelKey) {
                $modelKeyFile = $env:SPOTLOG_PLANNING_AI_MODEL_KEY_FILE
                if (!$modelKeyFile -and $modelEndpoint.AbsoluteUri -ceq $defaultModelUrl -and $env:LOCALAPPDATA) {
                    $localModelKeyFile = Join-Path $env:LOCALAPPDATA 'SpotlogAI/llama-api.key'
                    if (Test-Path -LiteralPath $localModelKeyFile -PathType Leaf) { $modelKeyFile = $localModelKeyFile }
                }
                if ($modelKeyFile) { $modelKey = (Get-Content -LiteralPath $modelKeyFile -Raw).Trim() }
            }
            $modelName = $env:MOIMIN_AI_MODEL
            if (!$modelName) { $modelName = $env:SPOTLOG_PLANNING_AI_MODEL }
            if (!$modelName) { $modelName = if ($modelEndpoint.AbsoluteUri -ceq $defaultModelUrl) { 'moimin-local-qwen3' } else { 'spotlog-local' } }
            $apiSettings.MOIMIN_AI_MODEL_URL = $modelUrl
            $apiSettings.MOIMIN_AI_MODEL = $modelName
            $apiSettings.MOIMIN_AI_MODEL_KEY = $modelKey
            $apiSettings.MOIMIN_ROOM_AI_ENABLED = '1'
            $apiSettings.MOIMIN_CHAT_AI_ENABLED = '1'
            $viteSettings.VITE_PLANNING_AI_ENDPOINT = '/api/planning-ai'
            $viteSettings.VITE_CHAT_AI_ENDPOINT = '/api/chat-ai'
        }
    }

    $kakaoKey = $null
    if (!$WithoutDirections) {
        $kakaoKey = $env:SPOTLOG_KAKAO_REST_API_KEY
        if (!$kakaoKey -and !$KakaoSecretFile -and $env:LOCALAPPDATA) {
            $savedKeyFile = Join-Path $env:LOCALAPPDATA 'Spotlog/kakao-rest.dpapi'
            if (Test-Path -LiteralPath $savedKeyFile -PathType Leaf) { $KakaoSecretFile = $savedKeyFile }
        }
        if (!$kakaoKey -and $KakaoSecretFile) {
            Import-Module Microsoft.PowerShell.Security -ErrorAction Stop
            $encrypted = (Get-Content -LiteralPath $KakaoSecretFile -Raw).Trim() | ConvertTo-SecureString
            $kakaoKey = [System.Net.NetworkCredential]::new('', $encrypted).Password
            $encrypted.Dispose()
        }
        if ($kakaoKey) {
            $kakaoKey = $kakaoKey.Trim()
            if ($kakaoKey -notmatch '^[a-fA-F0-9]{32}$') { throw 'The configured Kakao REST API key has an unexpected format.' }

        }
    }

    $apiSettings.SPOTLOG_KAKAO_REST_API_KEY = $kakaoKey
    $gateways += Start-LocalGateway 'web/server/local/server.mjs' $apiPort $apiSettings 'moimin-api'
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
