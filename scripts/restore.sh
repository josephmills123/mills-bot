#!/usr/bin/env bash
# Restore the encrypted bot data (chats, memory, settings) from the bot-data branch.
set -euo pipefail
: "${VEX_DATA_DIR:?}" "${BACKUP_PASSPHRASE:?}" "${GITHUB_TOKEN:?}" "${GITHUB_REPOSITORY:?}"
REMOTE="https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git"

if ! git ls-remote --exit-code --heads "$REMOTE" bot-data >/dev/null 2>&1; then
  echo "No backup yet (first run). Starting with empty data."
  mkdir -p "$VEX_DATA_DIR"
  exit 0
fi

tmp="$(mktemp -d)"
git clone -q --depth 1 --branch bot-data "$REMOTE" "$tmp/repo"
mkdir -p "$VEX_DATA_DIR"
# If this fails the passphrase is wrong: stop, so an empty folder can never overwrite the backup.
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE \
  -in "$tmp/repo/data.tgz.enc" -out "$tmp/data.tgz" \
  || { echo "::error::Could not decrypt backup. Is BACKUP_PASSPHRASE the same one used before? Aborting."; exit 1; }
tar -xzf "$tmp/data.tgz" -C "$VEX_DATA_DIR"
echo "Restored data from backup ($(du -sh "$VEX_DATA_DIR" | cut -f1))."
