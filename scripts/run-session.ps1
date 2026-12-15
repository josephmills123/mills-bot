$ErrorActionPreference = "Stop"
Set-Location $env:GITHUB_WORKSPACE
if (!$env:VEX_DATA_DIR) { $env:VEX_DATA_DIR = Join-Path $env:GITHUB_WORKSPACE "botdata" }
if (!$env:MILLS_ROLE) { $env:MILLS_ROLE = "controller" }
New-Item -ItemType Directory -Force -Path $env:VEX_DATA_DIR | Out-Null
node scripts/patch-upgrade.js
if ($LASTEXITCODE -ne 0) { throw "Mills source patch failed" }
if ($env:MILLS_ROLE -eq "controller") {
  bash scripts/restore.sh
  if ($LASTEXITCODE -ne 0) { throw "Mills state restore failed" }
}
$backupPass = $env:BACKUP_PASSPHRASE
$githubToken = $env:GITHUB_TOKEN
Remove-Item Env:BACKUP_PASSPHRASE -ErrorAction SilentlyContinue
Remove-Item Env:GITHUB_TOKEN -ErrorAction SilentlyContinue
try {
  Write-Host "Starting Mills runtime role=$env:MILLS_ROLE"
  node start.js
  if ($LASTEXITCODE -ne 0) { throw "Mills runtime exited with code $LASTEXITCODE" }
}
finally {
  if ($env:MILLS_ROLE -eq "controller") {
    if ($backupPass) { $env:BACKUP_PASSPHRASE = $backupPass }
    if ($githubToken) { $env:GITHUB_TOKEN = $githubToken }
    bash scripts/backup.sh
  }
}
