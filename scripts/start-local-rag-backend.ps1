[CmdletBinding()]
param(
    [string]$DataDirectory = 'D:/Moimin-AI/app-data',
    [string]$MediaDirectory = '',
    [string]$PublicCatalogFile = 'D:/Moimin-AI/public-planning-catalog.json',
    [ValidateRange(1024,65535)][int]$ApiPort = 8793,
    [ValidateRange(1024,65535)][int]$ModelPort = 11435,
    [ValidateRange(1024,65535)][int]$WebPort = 5217,
    [switch]$RetrievalOnly,
    [switch]$RefreshCatalog
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$data = [IO.Path]::GetFullPath($DataDirectory)
$media = if ($MediaDirectory) { [IO.Path]::GetFullPath($MediaDirectory) } else { Join-Path $data 'objects' }
$catalog = [IO.Path]::GetFullPath($PublicCatalogFile)
if ($ApiPort -eq $WebPort -or (-not $RetrievalOnly -and ($ApiPort -eq $ModelPort -or $ModelPort -eq $WebPort))) { throw 'Select separate model, API and web ports.' }
if (Get-NetTCPConnection -State Listen -LocalPort $ApiPort -ErrorAction SilentlyContinue) { throw "API port $ApiPort is already in use." }
$modelOrigin = "http://127.0.0.1:$ModelPort"
$modelAlias = 'moimin-local-qwen3'
if (-not $RetrievalOnly) {
    try {
        $health = Invoke-RestMethod "$modelOrigin/health" -TimeoutSec 4
        $available = Invoke-RestMethod "$modelOrigin/v1/models" -TimeoutSec 4
    } catch { throw 'Local model is unavailable. Run scripts/start-local-ai.ps1 and scripts/verify-local-model.mjs first, or use -RetrievalOnly.' }
    if ($health.status -ne 'ok' -or $available.data.id -notcontains $modelAlias) { throw 'Unexpected local model status or alias.' }
}
# The default is a separate development database. Existing databases are used in
# place only when the developer supplies their directory (or reruns this setup).
New-Item -ItemType Directory -Path $data,$media,(Split-Path -Parent $catalog) -Force | Out-Null
$temp = Join-Path $data 'tmp'
New-Item -ItemType Directory -Path $temp -Force | Out-Null
if (Test-Path -LiteralPath (Join-Path $data 'moimin.sqlite')) {
    Write-Host "Opening existing database (server startup checks its schema): $data"
} else {
    Write-Host "Using a new development database: $data"
}
Write-Host "Media directory: $media"
$settings = @{
    TEMP = $temp
    TMP = $temp
    MOIMIN_PORT = [string]$ApiPort
    MOIMIN_ORIGIN = "http://127.0.0.1:$WebPort"
    MOIMIN_DATA_DIR = $data
    MOIMIN_MEDIA_DIR = $media
    MOIMIN_PUBLIC_CATALOG_FILE = $catalog
    MOIMIN_RAG_SEMANTIC_ENABLED = '1'
    MOIMIN_ROOM_AI_ENABLED = if ($RetrievalOnly) { '0' } else { '1' }
    MOIMIN_CHAT_AI_ENABLED = if ($RetrievalOnly) { '0' } else { '1' }
    MOIMIN_AI_PROVIDER = 'openai-compatible'
    MOIMIN_AI_MODEL_URL = if ($RetrievalOnly) { $null } else { "$modelOrigin/v1/chat/completions" }
    MOIMIN_AI_MODEL = if ($RetrievalOnly) { $null } else { $modelAlias }
    MOIMIN_AI_MODEL_KEY = $null
}
$previous = @{}
foreach ($name in $settings.Keys) {
    $previous[$name] = [Environment]::GetEnvironmentVariable($name,'Process')
    [Environment]::SetEnvironmentVariable($name,$settings[$name],'Process')
}
Push-Location -LiteralPath $project
try {
    if ($RefreshCatalog -or -not $PSBoundParameters.ContainsKey('PublicCatalogFile') -or -not (Test-Path -LiteralPath $catalog -PathType Leaf)) {
        & node.exe web/server/exportPlanningCatalog.mjs $catalog
        if ($LASTEXITCODE -ne 0) { throw 'Public place catalog export failed. Run npm ci first.' }
    }
    if ($RetrievalOnly) {
        Write-Host "Starting local RAG index and retrieval at http://127.0.0.1:$ApiPort. Ctrl+C to stop."
    } else {
        Write-Host "Starting RAG API at http://127.0.0.1:$ApiPort with model $modelAlias. Ctrl+C to stop."
    }
    Write-Host 'For Vite, set VITE_MOIMIN_BACKEND=local, VITE_ACCOUNT_REVIEW_MODE=0 and'
    if (-not $RetrievalOnly) { Write-Host 'VITE_PLANNING_AI_ENDPOINT=/api/planning-ai, VITE_CHAT_AI_ENDPOINT=/api/chat-ai and' }
    Write-Host "SPOTLOG_DEV_API_TARGET=http://127.0.0.1:$ApiPort; use --host 127.0.0.1 --port $WebPort."
    & node.exe web/server/local/server.mjs
    if ($LASTEXITCODE -ne 0) { throw "Local API exited with code $LASTEXITCODE." }
} finally {
    Pop-Location
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name,$previous[$name],'Process')
    }
}
