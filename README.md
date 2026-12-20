# Mills bot (on-demand session)

Runs the Telegram bot on a GitHub runner for up to 5.75 hours when you start it, then saves its data.

## One-time setup
1. Upload `mills-bot.tar.gz` to the root of this repo (Add file > Upload files).
2. Settings > Secrets and variables > Actions > New repository secret. Add:
   - `DEEPSEEK_API_KEY` - from platform.deepseek.com (needs a topped-up balance)
   - `TELEGRAM_BOT_TOKEN` - from @BotFather
   - `ADMIN_ID` - your numeric Telegram ID (message @userinfobot)
   - `BACKUP_PASSPHRASE` - a long random passphrase you invent. Keep a copy: without it the backup cannot be restored.

Optional integrations for the everyday tools:
- `GOOGLE_MAPS_API_KEY` - Google Maps Places Text Search. Requests are billing-gated inside Mills; public map/web search still works without this key.
- `APOLLO_API_KEY` - Apollo company and decision-maker search/enrichment. Credit-consuming search/enrichment is gated by operator approval inside Mills.

Add these under **Repository → Settings → Secrets and variables → Actions → New repository secret**:
- `GOOGLE_MAPS_API_KEY`: create a Google Cloud project, enable Places API (New), create an API key, and restrict it to Places API. Google requires a response field mask for Text Search; billing is controlled by the fields requested. Mills will ask before making a billable Places search.
- `APOLLO_API_KEY`: create an API key in Apollo's API settings. Mills uses company search and optional work-email enrichment; it will ask before credit-consuming calls.

## Each time
Actions > "Mills Bot Session" > Run workflow. Wait for the "Run bot" step, then message your bot on Telegram.

## Data
Chats and memory are encrypted and saved to the `bot-data` branch every 10 minutes and when the session ends. They are restored on the next start.


Source inspection workflow is available under Actions as “Mills Source Inspection”.

## Dynamic agent skills

Mills and Favour can create reusable, versioned skills from natural-language requests such as “create a Forex analysis skill.” The skill workflow researches the subject, maps required capabilities to the actual registered tools, identifies missing integrations, writes a reusable `SKILL.md`, records references and validation cases, and indexes the skill for later use.

Each skill is stored in the agent's persistent workspace under `skills/<skill-slug>/`, with a workspace-level `skills/INDEX.md`. Tool requirements are labelled as available, discovered-but-not-connected, requiring operator approval, or not found. An integration is never reported as connected until it passes a real check. Skill updates preserve versions and rerun relevant checks.

To create one, message either agent with: **Create a [subject] skill.** To use an existing one, say: **Use my [subject] skill.**
