[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $project
try {
    & npm.cmd ci --no-fund --no-audit
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
    & node.exe web/server/exportPlanningCatalog.mjs .local/public-planning-catalog.json
    if ($LASTEXITCODE -ne 0) { throw 'Public place catalog export failed.' }
} finally {
    Pop-Location
}
