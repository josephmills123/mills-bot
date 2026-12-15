$ErrorActionPreference = "Stop"
$role = if ($env:MILLS_ROLE) { $env:MILLS_ROLE } else { "worker" }
if (!$env:VEX_DATA_DIR) { $env:VEX_DATA_DIR = Join-Path $env:RUNNER_TEMP "mills-worker-data" }
New-Item -ItemType Directory -Force -Path $env:VEX_DATA_DIR | Out-Null
Write-Host "Starting Mills device worker role=$role (MCP queue only)."
node start.js
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
