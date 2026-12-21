# Mills + Favour upgrade

This package contains the updated bot source, a GitHub Actions runner workflow, and a Cloudflare-hosted MCP queue service.

## What changed

- Two independent Telegram bot identities: Mills uses `TELEGRAM_BOT_TOKEN`; Favour uses `FAVOUR_TELEGRAM_BOT_TOKEN`.
- Both bots can be added to one Telegram group. Use `Mills: ...`, `Favour: ...`, or `Both: ...`; `Both` is processed once by Mills to prevent duplicate replies.
- Persistent persona switching: `.switch Mills`, `.switch Favour`, `.switch Both`.
- Common invocation words: `@Mills`, `Mills:`, `@Favour`, `Favour:`, `@Both`, `Both:` in WhatsApp/Telegram messages.
- `Both` gives one coordinated, bounded answer; it does not create an unbounded bot-to-bot reply loop.
- MCP task queue client: the runner polls a hosted Cloudflare Worker; no localhost tunnel is exposed.
- Proactive capability discovery instructions: check existing tools/connectors and search providers before asking the operator to find publicly discoverable resources. Paid services and credentials are never silently acquired.
- `npm test` now runs a smoke test for persona switching, comma-separated admin IDs, and isolated MCP operator permissions.
- GitHub Actions workflow with selectable, temporary browser, Android emulator, or Windows desktop environments.
- A new allow-listed `device` tool for Android ADB and Windows desktop controls, including screenshots, taps/clicks, typing, keys, and app launching.
- Encrypted state backup to the `bot-data` branch every 10 minutes on Linux/Android and at shutdown on Windows.

## GitHub runner setup

1. Upload the contents of this package to the root of `josephmills123/mills-bot` and commit them to `main` (or merge the upgrade branch if one is created separately).
2. Ensure the repository has a `bot-data` branch. The workflow stores only the encrypted `state.enc` file there.
3. In Settings → Secrets and variables → Actions, configure these repository secrets (this is the only GitHub setup you need after the code update):
   - `DEEPSEEK_API_KEY`
   - `TELEGRAM_BOT_TOKEN` (Mills)
   - `FAVOUR_TELEGRAM_BOT_TOKEN` (Favour; create the second bot with @BotFather)
   - `ADMIN_ID` (comma-separated Telegram numeric user IDs, e.g. `12345,67890,45678`; edit this secret whenever the allow-list changes)
   - `BACKUP_PASSPHRASE` (long random value; keep a secure copy)
   - `MCP_URL` (Cloudflare Worker base URL, without `/mcp`)
   - `MCP_TOKEN` (same secret configured on the Worker)
4. Run Actions → Mills Bot Session → Run workflow and choose `browser`, `android`, or `windows`. GitHub-hosted runners are temporary and the workflow is capped at 5h45m; start another run after it ends. The selected environment exists only for that run.

To create Favour's Telegram token, open Telegram's verified `@BotFather`, send `/newbot`, choose a display name and unique username, then copy the token into the `FAVOUR_TELEGRAM_BOT_TOKEN` GitHub secret. I cannot mint a Telegram bot token without BotFather creating the bot under your Telegram account.

## Cloudflare MCP deployment

The Worker has already been deployed to the connected Cloudflare account, the D1 database and task table have been created, and the custom hostname `mcp.eunknowntech.com` has been attached. The public MCP endpoint is `https://mcp.eunknowntech.com/mcp`.

The Worker, D1 database, task table, custom hostname, and bearer-token secret have been configured in Cloudflare. Add the same bearer token supplied in the handoff as the GitHub Actions repository secret `MCP_TOKEN`; set `MCP_URL` to `https://mcp.eunknowntech.com` (without `/mcp`). The database UUID is already populated in `wrangler.toml`.

MCP clients connect to `https://mcp.eunknowntech.com/mcp` using Streamable HTTP and the bearer token. The public MCP URL is not anonymous: the bearer token is required. Redeploy with `npx wrangler deploy` only if you change the Worker source.

## Group setup

Add both bot usernames to the same Telegram group. In @BotFather, use `/setprivacy` and turn group privacy off for both bots if you want plain-text call words such as `Mills:` and `Favour:` to work without explicitly mentioning the bot username. Keep `ADMIN_ID` as a comma-separated list of the human Telegram user IDs allowed to operate them. Mills handles `/` control commands and `Both:` requests; Favour handles its own addressed requests.

## Video and apps

The runner installs FFmpeg and yt-dlp. `video` action `watch` downloads public video URLs or processes local files, extracts up to 16 timestamped frames, reads English captions when available, and falls back to the existing speech transcription path for audio. Frames are attached to the model's next turn for visual inspection. The existing Playwright browser tool can operate web apps in the runner's headless browser. It does not give the runner access to a physical phone or a user's native desktop apps; those require an installed and paired device companion, which is not provided by GitHub secrets alone.

## Important operating limits

- Mills and Favour are separate persistent personas sharing the existing DeepSeek client and tool runtime. `Both` is a single bounded coordinated turn, not two independently billed model processes. Separate model providers can be configured later when credentials are available.
- The hosted MCP endpoint is independent of the GitHub runner, but task execution only happens while the runner workflow is active.
- Voice-note reception/transcription remains in the existing bot. Outgoing generated voice is not added in this package.
