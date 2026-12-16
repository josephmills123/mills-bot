# Mills/Favour remote device task queue

The deployed Cloudflare Worker is `mills-favour-mcp`. Its task table supports worker affinity:

- `assigned_worker = android` — only the Android emulator runner may claim the task.
- `assigned_worker = windows` — only the Windows PC runner may claim the task.
- `assigned_worker = both` — either runner may claim it.

The D1 migration in `migrations/0002_worker_routing.sql` has already been applied to the connected database. The live Worker source is kept in `worker.js`.

Runner requests identify themselves with `?worker=android` or `?worker=windows`. Heartbeat, checkpoint and completion requests must carry the same worker identity; the Worker rejects completion from a runner that does not own the lease.

Device screenshot tasks use the `DEVICE_TASK_JSON:` envelope. The matching runner executes the device tool directly, uploads the PNG to Telegram using the correct bot token, and then completes the task. The controller never expects a worker-local file path to exist on its own machine.

Deploy changes to this Worker only after applying any new D1 migration. Keep `MCP_TOKEN` as a Cloudflare secret; never commit it.
