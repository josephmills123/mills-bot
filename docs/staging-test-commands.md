# Mills staging test commands

Use the Mills bot connected to the staging session after manually starting the
`Mills Bot - All Device Environments` workflow on branch
`feat/combined-mills-upgrade`.

## Basic provider checks

Send these in a private chat with Mills, one at a time:

- `/provider status` — show the selected provider.
- `/provider free-ai` — select the keyless APIsFreeLLM provider.
- `/provider status` — confirm the selection.
- `/provider default` — return to automatic provider order.
- `/provider inferway` — select Inferway (requires the repository secret
  `INFERWAY_API_KEY`).
- `/provider status` — confirm the selection.

Mills and Favour keep independent provider selections. Test Favour only in
Favour's own Telegram chat.

## Task-control checks

1. Send a normal task, for example: `Summarize the latest technology news.`
2. While it is running, send `/pause`.
3. Send `/continue` to resume.
4. Start another harmless task and send `/stop` while it is running.

The reply-keyboard controls **⏸ Pause**, **▶ Continue**, and **🛑 Stop** should
also be available during an active task. The inline task controls are another
way to exercise the same actions.

## Durable task and companion checks

The GitHub preflight runs `node scripts/durable-engine-smoke.js` before the
controller starts. It tests local persistence, worker leases, checkpoints,
approval gates, retries, gateway authentication, and worker-type routing.

The companion gateway is not a public endpoint. Do not try to call it from the
internet unless it has first been placed behind a private VPN or authenticated
TLS reverse proxy. A physical Windows/Android companion also needs a local
adapter; the generic companion does not control devices by itself.

## Expected boundaries

- Use the staging branch for these tests. The workflow concurrency group is
  isolated by Git ref so a staging test will not cancel the `main` controller.
- Do not test destructive actions, purchases, messages to other people, or
  real device changes until the corresponding adapter/action is intentionally
  configured.
- A green workflow preflight proves automated tests passed; it does not by
  itself prove the live Telegram bot or a physical device is connected.
