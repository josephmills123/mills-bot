# Hosted MCP endpoint handoff

Cloudflare resources already created:

- Worker: `mills-favour-mcp`
- D1 database: `mills-favour-mcp`
- D1 database ID: `4a3b1d95-e616-467e-a942-223e10783d4c`
- Custom hostname: `mcp.eunknowntech.com`
- MCP endpoint: `https://mcp.eunknowntech.com/mcp`

The Worker and D1 task table are deployed. The `MCP_TOKEN` secret still needs to be set by the account owner:

```bash
cd cloudflare-mcp
npx wrangler secret put MCP_TOKEN --name mills-favour-mcp
```

Paste the token supplied in the handoff. Then add the same value to GitHub repository Settings → Secrets and variables → Actions → New repository secret named `MCP_TOKEN`. Add `MCP_URL` with value `https://mcp.eunknowntech.com`.

MCP tools:

- `submit_task({ task })` queues a task for the active GitHub runner.
- `get_task({ id })` returns queued/running/completed/failed status and the result.

The runner must be active for queued tasks to execute. The Cloudflare endpoint itself remains hosted independently of the runner.
