$ErrorActionPreference = 'Stop'
if (-not $env:DEEPSEEK_API_KEY -or -not $env:TELEGRAM_BOT_TOKEN -or -not $env:ADMIN_ID) {
  throw 'Missing one of DEEPSEEK_API_KEY, TELEGRAM_BOT_TOKEN, ADMIN_ID'
}
if (-not $env:BACKUP_PASSPHRASE) { throw 'BACKUP_PASSPHRASE secret is required' }
$envFile = @(
  "DEEPSEEK_API_KEY=$env:DEEPSEEK_API_KEY",
  "TELEGRAM_BOT_TOKEN=$env:TELEGRAM_BOT_TOKEN",
  "FAVOUR_TELEGRAM_BOT_TOKEN=$env:FAVOUR_TELEGRAM_BOT_TOKEN",
  "ADMIN_ID=$env:ADMIN_ID",
  "MCP_URL=$env:MCP_URL",
  "MCP_TOKEN=$env:MCP_TOKEN"
)
[System.IO.File]::WriteAllLines((Join-Path $PWD ".env"), $envFile, [System.Text.UTF8Encoding]::new($false))
$stateDir = Join-Path $env:RUNNER_TEMP 'mills-state'
New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
try {
  git clone --depth 1 --branch bot-data "https://x-access-token:$env:GITHUB_TOKEN@github.com/$env:GITHUB_REPOSITORY.git" $stateDir
} catch { throw "Could not restore bot-data branch: $($_.Exception.Message)" }
$enc = Join-Path $stateDir 'state.enc'
if (Test-Path $enc) {
  $archive = Join-Path $env:RUNNER_TEMP 'mills-state.tar.gz'
  & openssl enc -d -aes-256-cbc -pbkdf2 -in $enc -out $archive -pass "env:BACKUP_PASSPHRASE"
  if ($LASTEXITCODE -ne 0) { throw 'Could not decrypt saved state' }
  tar -xzf $archive
}
New-Item -ItemType Directory -Force -Path data,auth | Out-Null
try {
  node start.js
} finally {
  tar -czf (Join-Path $env:RUNNER_TEMP 'mills-state.tar.gz') data auth
  & openssl enc -aes-256-cbc -salt -pbkdf2 -in (Join-Path $env:RUNNER_TEMP 'mills-state.tar.gz') -out $enc -pass "env:BACKUP_PASSPHRASE"
  if ($LASTEXITCODE -ne 0) { Write-Warning 'Encrypted state backup failed' }
  Push-Location $stateDir
  git config user.name 'github-actions[bot]'
  git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
  git add state.enc
  git commit -m 'Save encrypted Mills session state' 2>$null
  if ($LASTEXITCODE -eq 0) { git push }
  Pop-Location
  Remove-Item .env -Force -ErrorAction SilentlyContinue
}
