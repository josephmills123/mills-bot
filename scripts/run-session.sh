#!/usr/bin/env bash
set -euo pipefail
ROLE="${MILLS_ROLE:-controller}"
: "${VEX_DATA_DIR:=$GITHUB_WORKSPACE/botdata}"
mkdir -p "$VEX_DATA_DIR"
if [ "$ROLE" = "controller" ]; then
  bash "$GITHUB_WORKSPACE/scripts/restore.sh"
  ( while true; do sleep 600; bash "$GITHUB_WORKSPACE/scripts/backup.sh" || echo "[backup] periodic backup failed"; done ) &
  BACKUP_LOOP=$!
  trap 'kill "$BACKUP_LOOP" 2>/dev/null || true; bash "$GITHUB_WORKSPACE/scripts/backup.sh" || true' EXIT
  echo "Starting single Mills controller (Telegram + WhatsApp)."
  set +e
  env -u BACKUP_PASSPHRASE -u GITHUB_TOKEN timeout --signal=TERM --kill-after=30 340m node start.js
  STATUS=$?
  set -e
  if [ "$STATUS" -ne 0 ] && [ "$STATUS" -ne 124 ] && [ "$STATUS" -ne 143 ]; then exit "$STATUS"; fi
  exit 0
fi
echo "Starting Mills device worker role=$ROLE (MCP queue only)."
exec node start.js
