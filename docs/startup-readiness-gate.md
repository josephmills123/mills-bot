# Mills + Favour Startup Readiness Gate

Status: required for the next runtime upgrade. This is an implementation contract, not a claim that the current deployment already has the gate.

## Goal

Never accept a user task while a required agent, model, machine, device bridge, or shared service is still installing, booting, downloading, reconnecting, or failing health checks. The Telegram bots may send startup progress/status messages, but must not send task acknowledgements such as "started" or begin model work until the readiness gate passes.

## Startup state machine

Each controller deployment owns a startup generation ID. Every worker registers against that generation and sends a heartbeat every 15 seconds. A worker is ready only after its own installation and functional smoke tests pass.

States:
- `INSTALLING`: dependencies, browser runtime, model files, Android emulator, or Windows tools are being prepared.
- `BOOTING`: processes and device bridges are starting.
- `CHECKING`: functional tests and remote service checks are running.
- `DEGRADED`: at least one required check failed or a worker heartbeat expired.
- `READY`: all required components have passed and have fresh heartbeats.
- `STOPPED`: startup timed out or the controller was intentionally stopped.

Never infer readiness from a process existing, a workflow starting, a token being configured, or a download command returning. Require a successful functional check.

## Required readiness checks

### Controller
- Node runtime and application dependencies installed; syntax checks and project tests pass.
- Mills and Favour Telegram tokens each pass Telegram `getMe`; identities must be distinct and recorded without exposing tokens.
- Shared MCP endpoint responds over HTTPS and authenticated initialization succeeds.
- At least one configured model provider per agent completes a real short inference. Verify the configured local model separately when local mode is enabled.
- Browser/tool registry loads and a harmless read-only tool smoke test passes.
- Persistent workspace is writable and state restore completes.

### Android worker
- Emulator/device is booted and ADB reports `device`, not `offline` or `unauthorized`.
- Required APKs/tools are installed and package inventory confirms them.
- A harmless app launch and screenshot capture both succeed.
- ADB bridge remains responsive for at least two consecutive health checks.

### Windows worker
- Worker process and desktop session are available.
- Required tools/apps are installed and verified in the app inventory.
- Harmless app launch, process verification, and screenshot capture succeed.
- Desktop automation permissions and the command bridge pass a small input/action test.

### Shared worker coordination
- Android and Windows workers register with the same startup generation through the shared coordinator.
- Worker heartbeat age must be <= 45 seconds.
- Worker registration must include worker type, unique worker ID, startup generation, version/commit, readiness state, completed checks, and last error.
- A stale worker is immediately removed from READY and the system returns to DEGRADED.
- The controller must verify the actual assigned workers are online; workflow job status alone is not sufficient.

## Countdown and user-visible messages

Use a real elapsed-time counter from startup start time. Do not invent a fixed countdown or pretend to know when a download will finish. Show a rolling ETA only when a measured download/install estimate exists; otherwise show elapsed time and current blocker.

Send compact updates to the operator's Telegram chat:
- `⏳ SYSTEM BOOT: Android emulator — installing platform image (elapsed 00:42).`
- `⏳ SYSTEM BOOT: Favour model — downloading model (62%, ETA 03:10).`
- `🧪 SYSTEM CHECK: Mills provider — testing inference.`
- `⚠️ SYSTEM DEGRADED: Windows worker heartbeat expired; waiting for reconnect.`
- `✅ ALL SYSTEMS ACTIVE — Mills, Favour, Android, Windows, models, Telegram and MCP passed.`

Send an update only when a state, percentage band, ETA band, or blocker changes, plus a periodic heartbeat update (no more than once every 30 seconds). Never flood the chat.

## Task intake gate

- Telegram polling/webhook may run so status commands and startup progress can be delivered.
- Before READY, task messages are held in a bounded FIFO queue (maximum 20 messages per chat, maximum age 30 minutes). Do not acknowledge them as started and do not invoke an LLM or device tool.
- The only allowed pre-READY responses are startup status/progress, an explicit `status` response, and a clear failure report.
- On READY, send exactly one `ALL SYSTEMS ACTIVE` notice, then process queued messages in order and acknowledge each as it actually starts.
- If the queue is full or a message expires, report that clearly; never silently discard it.
- If startup enters DEGRADED after READY, stop dispatching new tasks, retain queued tasks, and notify the operator which component went unhealthy. Do not interrupt an already-running task unless the device or service is no longer safe to use.

## Timeouts and recovery

- Each installation/download step has its own explicit timeout and retry budget.
- A timeout moves the affected component to DEGRADED with the exact failing command, exit code, and last useful log lines.
- Retry transient network failures with bounded exponential backoff. Do not treat DNS/TCP port 53 access as proof that HTTPS on port 443 works.
- Do not use an unverified proxy or tunnel as an automatic workaround.
- A failed optional integration must be labelled OPTIONAL and must not block READY. A required dependency must block READY.
- A worker restart changes its worker generation and must pass health checks again before READY.

## Countdown/status commands

Support:
- `status`: current phase, elapsed time, active downloads/installs, passed/failed checks, worker heartbeat ages, blockers, and next retry.
- `retry`: retry only failed startup checks using their bounded retry budget.
- `cancel startup`: stop boot attempts cleanly and report what was not ready.

## Tests required before rollout

1. Slow Android image download: bot reports progress, does not accept task; after checks pass, it reports READY and drains queue.
2. Windows app install failure: system remains DEGRADED and reports exact package/install error.
3. Favour model download failure: Favour remains unavailable; Mills can only be READY if configuration explicitly marks Favour optional. For the normal Both mode, both agents are required.
4. Telegram token invalid: that agent is not READY and Both mode does not start.
5. MCP/worker heartbeat expires: system leaves READY and blocks new device tasks.
6. Provider quota failure: fallback provider is tested; readiness passes only when a real inference succeeds.
7. Restart during download: generation changes; stale worker registrations cannot satisfy readiness.
8. Queue order: tasks submitted before READY execute once, in order, after READY.
9. No false positives: workflow job started, process exists, partial download, or a model tag alone must never mark a component READY.
10. Telegram progress: no duplicate progress messages and no "task started" before READY.

## Rollout rule

Do not deploy this as a cosmetic Telegram message. The coordinator, worker registration/heartbeats, startup checks, task-intake gate, queue persistence, and regression tests must ship together. Until then, the current deployment must be described as not having a complete startup readiness gate.
