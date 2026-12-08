#!/usr/bin/env bash
# Run the bot for RUN_SECS, saving a backup every 10 minutes.
# Secrets used for backups are NOT passed to the bot process (it has a shell tool).
set -uo pipefail
: "${RUN_SECS:=20700}"
cd "$GITHUB_WORKSPACE/app"
mkdir -p "$VEX_DATA_DIR"

( while true; do
    sleep 600
    bash "$GITHUB_WORKSPACE/scripts/backup.sh" || echo "periodic backup failed"
  done ) &
LOOP=$!
trap 'kill $LOOP 2>/dev/null || true' EXIT

echo "Starting bot for up to $((RUN_SECS/60)) minutes."
env -u BACKUP_PASSPHRASE -u GITHUB_TOKEN \
  timeout --signal=TERM --kill-after=30 "$RUN_SECS" node start.js 2>&1 | tee "$RUNNER_TEMP/bot.log"
echo "Bot stopped."
