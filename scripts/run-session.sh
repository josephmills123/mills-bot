#!/usr/bin/env bash
set -euo pipefail
cd "$GITHUB_WORKSPACE"
export VEX_DATA_DIR="${VEX_DATA_DIR:-$GITHUB_WORKSPACE/botdata}"
export MILLS_ROLE="${MILLS_ROLE:-controller}"
mkdir -p "$VEX_DATA_DIR"
node scripts/patch-upgrade.js
if [ "$MILLS_ROLE" = "controller" ]; then
  bash scripts/restore.sh
  ( while true; do sleep 600; bash scripts/backup.sh || echo "::warning::Periodic encrypted backup failed"; done ) &
  BACKUP_PID=$!
  trap 'kill "$BACKUP_PID" 2>/dev/null || true; bash scripts/backup.sh || true' EXIT
fi
echo "Starting Mills runtime role=$MILLS_ROLE"
env -u BACKUP_PASSPHRASE -u GITHUB_TOKEN node start.js
