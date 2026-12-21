const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "content-type,authorization,mcp-session-id" };

function authorized(request, env) {
  const header = request.headers.get("authorization") || "";
  return Boolean(env.MCP_TOKEN && header === `Bearer ${env.MCP_TOKEN}`);
}
function rpc(id, result) { return json({ jsonrpc: "2.0", id, result }, 200, { ...cors, "mcp-protocol-version": "2025-03-26" }); }
function err(id, code, message) { return json({ jsonrpc: "2.0", id, error: { code, message } }, 200, cors); }

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    if (url.pathname === "/health") return json({ ok: true, service: "mills-favour-mcp", version: "1.0.0" }, 200, cors);
    if (!authorized(request, env)) return json({ error: "unauthorized" }, 401, cors);

    if (url.pathname === "/runner/next" && request.method === "GET") {
      const task = await env.DB.prepare("SELECT id, task FROM tasks WHERE status='queued' ORDER BY created_at ASC LIMIT 1").first();
      if (!task) return json({ task: null }, 200, cors);
      const update = await env.DB.prepare("UPDATE tasks SET status='running', updated_at=? WHERE id=? AND status='queued'").bind(Date.now(), task.id).run();
      if (!update.meta?.changes) return json({ task: null }, 200, cors);
      return json({ task }, 200, cors);
    }
    if (url.pathname === "/runner/complete" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      if (!body.id) return json({ error: "id required" }, 400, cors);
      const status = body.error ? "failed" : "completed";
      await env.DB.prepare("UPDATE tasks SET status=?, result=?, error=?, updated_at=? WHERE id=?")
        .bind(status, String(body.result || "").slice(0, 50000), String(body.error || "").slice(0, 4000), Date.now(), body.id).run();
      return json({ ok: true }, 200, cors);
    }
    if (url.pathname !== "/mcp" || request.method !== "POST") return json({ error: "not found" }, 404, cors);

    const body = await request.json().catch(() => null);
    if (!body || body.jsonrpc !== "2.0" || !body.method) return err(body?.id ?? null, -32600, "Invalid JSON-RPC request");
    const id = body.id ?? null;
    if (body.method === "notifications/initialized" || body.method.startsWith("notifications/")) return new Response(null, { status: 202, headers: cors });
    if (body.method === "initialize") return rpc(id, {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "mills-favour-mcp", version: "1.0.0" }
    });
    if (body.method === "ping") return rpc(id, {});
    if (body.method === "tools/list") return rpc(id, { tools: [
      { name: "submit_task", description: "Queue a task for Mills/Favour on the connected GitHub runner. Returns a task ID to check later.", inputSchema: { type: "object", properties: { task: { type: "string", minLength: 1, maxLength: 12000 } }, required: ["task"], additionalProperties: false } },
      { name: "get_task", description: "Get the status and result of a queued Mills/Favour task.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false } }
    ] });
    if (body.method === "tools/call") {
      const name = body.params?.name;
      const args = body.params?.arguments || {};
      if (name === "submit_task") {
        const task = String(args.task || "").trim();
        if (!task || task.length > 12000) return err(id, -32602, "task must be 1–12000 characters");
        const taskId = crypto.randomUUID();
        const now = Date.now();
        await env.DB.prepare("INSERT INTO tasks (id, task, status, created_at, updated_at) VALUES (?, ?, 'queued', ?, ?)").bind(taskId, task, now, now).run();
        return rpc(id, { content: [{ type: "text", text: JSON.stringify({ id: taskId, status: "queued" }) }] });
      }
      if (name === "get_task") {
        const row = await env.DB.prepare("SELECT id, status, result, error, created_at, updated_at FROM tasks WHERE id=?").bind(String(args.id || "")).first();
        if (!row) return rpc(id, { isError: true, content: [{ type: "text", text: "task not found" }] });
        return rpc(id, { content: [{ type: "text", text: JSON.stringify(row) }] });
      }
      return err(id, -32602, `unknown tool: ${name}`);
    }
    return err(id, -32601, `method not found: ${body.method}`);
  }
};
