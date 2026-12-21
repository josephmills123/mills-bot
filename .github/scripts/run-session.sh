#!/usr/bin/env bash
set -euo pipefail
if [[ -z "${DEEPSEEK_API_KEY:-}" || -z "${TELEGRAM_BOT_TOKEN:-}" || -z "${ADMIN_ID:-}" ]]; then
  echo "Missing one of DEEPSEEK_API_KEY, TELEGRAM_BOT_TOKEN, ADMIN_ID"; exit 1
fi
printf 'DEEPSEEK_API_KEY=%s\nTELEGRAM_BOT_TOKEN=%s\nFAVOUR_TELEGRAM_BOT_TOKEN=%s\nADMIN_ID=%s\nMCP_URL=%s\nMCP_TOKEN=%s\n' \
  "$DEEPSEEK_API_KEY" "$TELEGRAM_BOT_TOKEN" "${FAVOUR_TELEGRAM_BOT_TOKEN:-}" "$ADMIN_ID" "${MCP_URL:-}" "${MCP_TOKEN:-}" > .env
chmod 600 .env
STATE_DIR="$RUNNER_TEMP/mills-state"
backup_state() {
  tar -czf - data auth | openssl enc -aes-256-cbc -salt -pbkdf2 -pass env:BACKUP_PASSPHRASE -out "$STATE_DIR/state.enc"
  cd "$STATE_DIR"
  git config user.name "github-actions[bot]"
  git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
  git add state.enc
  if ! git diff --cached --quiet; then git commit -m "Save encrypted Mills session state"; git push; fi
  cd "$GITHUB_WORKSPACE"
}
(while true; do sleep 600; backup_state || echo "State backup failed; next interval will retry"; done) &
BACKUP_PID=$!
cleanup() { kill "$BACKUP_PID" 2>/dev/null || true; backup_state || true; rm -f .env; }
trap cleanup EXIT
# Supervisor: exit 42 means "restart me" (self-update, /restart). Any other
# exit is a real stop, so the session still ends when the bot is done.
while true; do
  node start.js
  code=$?
  if [[ "$code" -eq 42 ]]; then
    echo "restart requested; starting again"
    sleep 2
    continue
  fi
  exit "$code"
done
