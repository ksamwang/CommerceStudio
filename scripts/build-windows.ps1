param(
    [switch]$Unpacked
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Build this package on Windows x64.' }
$taskRoot = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $taskRoot
try {
    foreach ($tool in @('node', 'pnpm', 'cargo')) {
        if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Missing build tool: $tool" }
    }
    $taskArgs = @('scripts/package-windows.mjs')
    if ($Unpacked) { $taskArgs += '--dir' }
    & node @taskArgs
    if ($LASTEXITCODE -ne 0) { throw "Packaging failed (exit $LASTEXITCODE)." }
} finally {
    Pop-Location
}
