# Mills bot (on-demand session)

Runs the Telegram bot on a GitHub runner for up to 5.75 hours when you start it, then saves its data.

## One-time setup
1. Upload `mills-bot.tar.gz` to the root of this repo (Add file > Upload files).
2. Settings > Secrets and variables > Actions > New repository secret. Add:
   - `DEEPSEEK_API_KEY` - from platform.deepseek.com (needs a topped-up balance)
   - `TELEGRAM_BOT_TOKEN` - from @BotFather
   - `ADMIN_ID` - your numeric Telegram ID (message @userinfobot)
   - `BACKUP_PASSPHRASE` - a long random passphrase you invent. Keep a copy: without it the backup cannot be restored.

## Each time
Actions > "Mills Bot Session" > Run workflow. Wait for the "Run bot" step, then message your bot on Telegram.

## Data
Chats and memory are encrypted and saved to the `bot-data` branch every 10 minutes and when the session ends. They are restored on the next start.


Source inspection workflow is available under Actions as “Mills Source Inspection”.
