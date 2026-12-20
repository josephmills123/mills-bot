# Combined Mills upgrade: integration boundary

This branch is the staging area for both supplied upgrade packages.

## Package A — advanced Telegram operator and control plane

The larger archive is a separate Node Telegram bot plus a Next.js/Postgres control plane. It contains a durable task engine, companion gateway, local PC/Android companion, task and device APIs, preview hosting, audit pages, and a download/package endpoint.

Do not start its `bot/start.js` beside the existing Mills Telegram poller: that would create a competing poller for the same token. Do not point its webhook at production until its database schema, routes, secrets, and hosting are reviewed. Its companion is the part that can eventually bridge the current controller to real user devices; GitHub-hosted runners/emulators are not the user's physical devices.

## Package B — Mills Studio v2 overlay

The smaller archive is an overlay for the current `mills-bot` repository. It adds explicit Windows/Android routing, Android visible-control inspection, checkpoints/history, follow-without-resubmit, improved cancellation, and a long-job playbook.

Installer issue found during review: `upgrade/install.py` applies the `submit_task` replacement to the `upgrade-runtime.py` string even though the anchor exists in `runtime-overrides/device_tools.js`. As supplied, the installer stops with an unexpected-upstream-version error. The replacement must target the device runtime source before the patch can be considered installable.

## Integration sequence

1. Apply and test the corrected Studio v2 overlay in this branch.
2. Port the advanced package's task journal and companion protocol behind the existing Mills controller, preserving the current Telegram identity, model/provider configuration, skills, memory, and session workflow.
3. Keep the Next.js/Postgres control plane as an optional separately deployed service; do not replace the current bot runtime or production web app.
4. Run source validation, existing regression tests, both worker smoke checks, and Telegram staging tests before any production rollout.

## Package A offline smoke-test result

The supplied `bot/` package passed its local Node syntax checks and `node tests/smoke.js`: registry/parser agreement, simulated CapCut task, approval-gated client-site flow, companion round-trip, and learned playbooks. The doctor output showed no Telegram token and no admin allowlist, so it did not establish a live Telegram session or real-device pairing. The Next.js/Postgres control plane has not yet been built or deployed.

Before enabling the standalone bot, set a restrictive `ADMIN_ID`, configure its Telegram token, use one poller per token, and put any remotely reachable gateway behind TLS with a strong gateway token.

## Current status

- Studio v2 device routing, controls inspection, checkpoints/history, follow-without-resubmit, and cooperative Telegram task controls are integrated through the existing runtime patch chain.
- Package A's durable task engine is integrated into the existing Mills Telegram turn lifecycle. Telegram requests are journaled, progress callbacks renew leases and save checkpoints, stop cancels the journal entry, completion is recorded, and expired leases are recovered at startup.
- An authenticated companion gateway supports task submission/listing, worker-type routing, leases, heartbeats, checkpoints, completion and retry/failure reporting. A local companion worker process consumes tasks through an explicit user-supplied adapter module.
- A separate Next.js control-plane dashboard has been scaffolded. It is read-only, protected by HTTP Basic Auth, reads tasks through the gateway, and optionally mirrors snapshots to PostgreSQL. Its Next.js production build passed in GitHub Actions.
- The real archived Mills application package has been extracted and the durable integration patch applied successfully in CI. The full patch-validation job is still running through syntax and application regression tests; the dedicated durable-engine end-to-end test is also being rerun after fixing the gateway's empty HTTP 204 response.
- The dashboard is not deployed, PostgreSQL is not provisioned, and no private gateway tunnel or physical-device companion has been paired. The file-backed task journal survives process restarts only while its configured storage path persists; GitHub-hosted runners do not share local disk between separate jobs.
- No live Telegram session has been started. The session workflow requires manual dispatch and configured secrets. No production deployment or physical-device verification is claimed.
