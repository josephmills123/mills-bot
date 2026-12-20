# Mills durable tasks and local companion

## What is integrated

The existing Mills Telegram runtime now receives a durable task journal through `scripts/upgrade-runtime-durable-engine.py`. Each Telegram turn is recorded with its owner, agent, original request, status, worker lease and checkpoints. Agent progress renews the lease and appends a checkpoint. Telegram Stop cancels the journal entry; completion records the final state. Expired worker leases are recovered when the runtime initializes the engine.

The companion gateway is optional. It starts when `MILLS_COMPANION_TOKEN` is configured, and listens on `127.0.0.1:8787` by default. It supports authenticated task creation, worker-type routing, leases, heartbeats, checkpoints, completion and retry/failure reporting. It refuses to start without a token.

## Configure the gateway

Set a long random `MILLS_COMPANION_TOKEN` in the runtime environment. Keep the gateway private. The default listener is loopback-only. If a companion runs on another computer, expose the gateway only through a private VPN or authenticated TLS reverse proxy; set `MILLS_COMPANION_URL` to that private HTTPS endpoint. Do not expose port 8787 directly to the public internet.

Set `MILLS_TASK_STORE` to a writable persistent path. The JSON journal survives process restarts only while that storage path remains available. GitHub-hosted runners are ephemeral, so a new Actions job does not share the previous runner's local disk. Cross-job durability requires a persistent volume or a shared database adapter; that is not enabled by this file-backed implementation.

## Run a local companion

Install Node.js 20 or later. Create a local adapter module that exports an async `execute(task, context)` function. The adapter owns the machine-specific actions; the generic companion deliberately does not execute arbitrary shell commands.

Example adapter:

```js
module.exports.execute = async function execute(task, context) {
  context.setProgress(10, "Adapter accepted task");
  await context.checkpoint("accepted", { task_id: task.id });
  // Implement only the local operations you intentionally allow here.
  const result = { accepted: true, task_id: task.id };
  context.setProgress(100, "Adapter finished");
  return result;
};
```

Start the companion with:

```bash
MILLS_COMPANION_URL=https://YOUR-PRIVATE-GATEWAY \
MILLS_COMPANION_TOKEN=YOUR_TOKEN \
MILLS_COMPANION_ADAPTER=/absolute/path/to/adapter.js \
MILLS_COMPANION_WORKER_TYPE=windows \
node companion/companion.js
```

For an Android worker, set `MILLS_COMPANION_WORKER_TYPE=android`. The adapter determines which local device operations are actually available.

## Submit a test task

```bash
curl -X POST "$MILLS_COMPANION_URL/v1/tasks" \
  -H "Authorization: Bearer $MILLS_COMPANION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"owner":"operator-test","title":"Companion smoke task","worker_type":"windows","payload":{"instruction":"adapter test"}}'
```

The matching worker claims it from `GET /v1/tasks/next?worker=NAME&worker_type=windows`. The gateway validates the lease token for every heartbeat, checkpoint, completion and failure update.

## Validation

Run `node scripts/durable-engine-smoke.js` to test persistence across engine restart, worker lease enforcement, heartbeat, checkpoint persistence, approval state transitions, retry behavior, authenticated gateway access, task submission and worker-type isolation.

## Not included yet

The separate Next.js/Postgres control-plane dashboard from the original larger archive is not connected to this runtime. This branch integrates the existing Telegram controller with the task engine and companion protocol; it does not deploy a dashboard or claim cross-Action-job database persistence. Those require a provisioned Postgres service and a shared persistence adapter.
