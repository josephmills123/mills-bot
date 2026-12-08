#!/usr/bin/env bash
# Encrypt the bot data and force-push it as a single commit on the bot-data branch.
set -euo pipefail
: "${VEX_DATA_DIR:?}" "${BACKUP_PASSPHRASE:?}" "${GITHUB_TOKEN:?}" "${GITHUB_REPOSITORY:?}"
if [ ! -d "$VEX_DATA_DIR" ] || [ -z "$(ls -A "$VEX_DATA_DIR" 2>/dev/null)" ]; then
  echo "No data to back up yet."
  exit 0
fi
tmp="$(mktemp -d)"
tar -czf "$tmp/data.tgz" -C "$VEX_DATA_DIR" .
openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE \
  -in "$tmp/data.tgz" -out "$tmp/data.tgz.enc"
size=$(stat -c%s "$tmp/data.tgz.enc")
if [ "$size" -gt 90000000 ]; then
  echo "::warning::Backup is $((size/1000000)) MB, over the 90 MB limit. Skipped; the previous backup is kept. Clear big files from the bot workspace."
  exit 0
fi
cd "$tmp"
git init -q repo && cd repo
git checkout -q -b bot-data
cp "$tmp/data.tgz.enc" .
git config user.name "mills-backup"
git config user.email "mills-backup@users.noreply.github.com"
git add data.tgz.enc
git commit -q -m "backup $(date -u +%FT%TZ)"
git push -q --force "https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git" bot-data
echo "Backup saved ($((size/1024)) KB, encrypted)."
