[CmdletBinding()]
param([string]$ModelRoot = 'D:/Moimin-AI')

$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($ModelRoot)
New-Item -ItemType Directory -Path $root -Force | Out-Null

$temp = Join-Path $root 'tmp'
New-Item -ItemType Directory -Path $temp -Force | Out-Null
$previousTemp = $env:TEMP
$previousTmp = $env:TMP
try {
    $env:TEMP = $temp
    $env:TMP = $temp
    # Pinned upstream files. Verify the published SHA-256 before extraction/use.
    $release = 'b13526'
    $runtimeName = "llama-$release-bin-win-vulkan-x64.zip"
    $runtimeHash = 'c33bd0cfc352f926aed876feee6648c48e95ca96c06e4bf4a2d8024ff1ceeb61'
    $modelName = 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf'
    $modelRevision = 'a06e946bb6b655725eafa393f4a9745d460374c9'
    $modelHash = '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597'

    function Get-VerifiedArtifact([string]$Url, [string]$File, [string]$Sha256, [long]$Size) {
        if (Test-Path -LiteralPath $File) {
            if ((Get-Item -LiteralPath $File).Length -ne $Size -or (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ne $Sha256) {
                throw "Existing artifact failed verification: $File. Check this file before retrying."
            }
            return
        }
        $partial = "$File.partial"
        if ((Test-Path -LiteralPath $partial) -and (Get-Item -LiteralPath $partial).Length -eq $Size) {
            if ((Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ne $Sha256) {
                throw "Completed download failed verification: $partial"
            }
        } else {
            Write-Host "Downloading $([IO.Path]::GetFileName($File)) to $root"
            & curl.exe --fail --location --retry 2 --continue-at - --output $partial $Url
            if ($LASTEXITCODE -ne 0) { throw 'Download interrupted. Rerun setup to resume the partial file.' }
            if ((Get-Item -LiteralPath $partial).Length -ne $Size -or (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ne $Sha256) {
                throw "Download failed verification: $partial"
            }
        }
        Move-Item -LiteralPath $partial -Destination $File
    }

    $archive = Join-Path $root $runtimeName
    Get-VerifiedArtifact "https://github.com/ggml-org/llama.cpp/releases/download/$release/$runtimeName" $archive $runtimeHash 31107162
    $runtime = Join-Path $root "llama-$release-vulkan"
    if (-not (Test-Path -LiteralPath (Join-Path $runtime 'llama-server.exe') -PathType Leaf)) {
        Expand-Archive -LiteralPath $archive -DestinationPath $runtime -Force
    }
    $model = Join-Path $root $modelName
    Get-VerifiedArtifact "https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/$modelRevision/$modelName" $model $modelHash 2497281120
    if (-not (Test-Path -LiteralPath (Join-Path $runtime 'llama-server.exe') -PathType Leaf)) { throw 'llama-server.exe was not extracted.' }
    Write-Host "Verified local model and runtime: $root"
    Write-Host 'Next: .\scripts\start-local-ai.ps1'
} finally {
    $env:TEMP = $previousTemp
    $env:TMP = $previousTmp
}
