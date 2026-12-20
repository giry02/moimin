[CmdletBinding()]
param(
    [string]$ModelRoot = 'D:/Moimin-AI',
    [ValidateRange(1024,65535)][int]$Port = 11435,
    [ValidateRange(2048,32768)][int]$ContextSize = 8192,
    [ValidatePattern('^Vulkan[0-9]+$')][string]$GpuDevice = 'Vulkan0',
    [switch]$Cpu
)

$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($ModelRoot)
$exe = Join-Path $root 'llama-b13526-vulkan/llama-server.exe'
$model = Join-Path $root 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf'
if (-not (Test-Path -LiteralPath $exe -PathType Leaf) -or -not (Test-Path -LiteralPath $model -PathType Leaf)) {
    throw 'Run scripts/setup-local-ai.ps1 first.'
}
if ((Get-Item -LiteralPath $model).Length -ne 2497281120) { throw 'Model size is invalid. Rerun setup and verify the artifact.' }
if (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) {
    try { $available = Invoke-RestMethod "http://127.0.0.1:$Port/v1/models" -TimeoutSec 2 } catch { $available = $null }
    if ($available.data.id -contains 'moimin-local-qwen3') {
        Write-Host "Local model already running at http://127.0.0.1:$Port"
        return
    }
    throw "Port $Port is already in use. Choose -Port or stop the existing listener."
}

$temp = Join-Path $root 'tmp'
New-Item -ItemType Directory -Path $temp -Force | Out-Null
$oldTemp = $env:TEMP
$oldTmp = $env:TMP
try {
    $env:TEMP = $temp
    $env:TMP = $temp
    $deviceArgs = if ($Cpu) { @('--device','none','--gpu-layers','0') } else { @('--device',$GpuDevice,'--gpu-layers','99') }
    Write-Host "Starting local model at http://127.0.0.1:$Port (Ctrl+C to stop)."
    Write-Host 'Run node scripts/verify-local-model.mjs from another terminal after startup.'
    # API only, bound to localhost. Disable request logging, public UI, slot inspection and prompt caching.
    & $exe --model $model --alias moimin-local-qwen3 --host 127.0.0.1 --port $Port --ctx-size $ContextSize --parallel 1 @deviceArgs --no-webui --no-slots --no-cache-prompt --log-disable
    if ($LASTEXITCODE -ne 0) { throw "llama-server exited with code $LASTEXITCODE. Check GPU memory or use -Cpu." }
} finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
}
