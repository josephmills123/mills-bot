"use strict";
(async () => {
  const base = String(process.env.MCP_URL || "").replace(/\/+$/, "");
  const token = String(process.env.MCP_TOKEN || "");
  if (!base || !token) throw new Error("MCP_URL or MCP_TOKEN secret is missing");
  console.log("Testing MCP host:", new URL(base).host);

  const health = await fetch(base + "/health", { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15000) });
  if (!health.ok) throw new Error("MCP health returned HTTP " + health.status + ": " + (await health.text()).slice(0, 500));
  const healthBody = await health.json();
  if (!healthBody.ok || healthBody.service !== "mills-favour-mcp" || healthBody.storage !== "connected") {
    throw new Error("MCP health/storage check failed: " + JSON.stringify(healthBody));
  }
  console.log("MCP HEALTH + D1 STORAGE OK");

  const headers = {
    authorization: "Bearer " + token,
    "content-type": "application/json",
    accept: "application/json, text/event-stream"
  };
  async function rpc(method, params = {}) {
    const response = await fetch(base + "/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
      signal: AbortSignal.timeout(20000)
    });
    const text = await response.text();
    if (!response.ok) throw new Error(method + " returned HTTP " + response.status + ": " + text.slice(0, 500));
    let body;
    try { body = JSON.parse(text); } catch { throw new Error(method + " returned non-JSON: " + text.slice(0, 500)); }
    if (body.error) throw new Error(method + " JSON-RPC error: " + JSON.stringify(body.error));
    return body.result;
  }

  const initialized = await rpc("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "mills-device-validation", version: "2.0.0" }
  });
  if (initialized?.serverInfo?.name !== "mills-favour-mcp") throw new Error("MCP initialize returned an unexpected server identity");
  console.log("MCP AUTHENTICATION + INITIALIZATION OK");

  const listed = await rpc("tools/list");
  const names = new Set((listed?.tools || []).map(tool => tool.name));
  const required = ["submit_task", "get_task", "task_status", "team_send", "team_read", "task_checkpoint", "task_events", "cancel_task"];
  const missing = required.filter(name => !names.has(name));
  if (missing.length) throw new Error("MCP tools missing: " + missing.join(", "));
  console.log("MCP SHARED COLLABORATION TOOLS OK:", required.join(", "));

  const submitted = await rpc("tools/call", { name: "submit_task", arguments: { task: "MCP self-test: verify durable task queue and shared memory tools.", agent: "mills" } });
  const payload = JSON.parse(submitted?.content?.[0]?.text || "{}");
  if (!payload.id || payload.status !== "queued") throw new Error("Could not submit a durable test task: " + JSON.stringify(submitted));
  const status = await rpc("tools/call", { name: "task_status", arguments: { task_id: payload.id } });
  const state = JSON.parse(status?.content?.[0]?.text || "{}");
  if (state.id !== payload.id || state.status !== "queued") throw new Error("Durable task read-back failed: " + JSON.stringify(state));

  const sent = await rpc("tools/call", { name: "team_send", arguments: { task_id: payload.id, to: "favour", message: "MCP self-test: Favour inbox delivery verified.", agent: "mills" } });
  if (sent?.isError) throw new Error("Could not write shared team message: " + JSON.stringify(sent));
  const inbox = await rpc("tools/call", { name: "team_read", arguments: { task_id: payload.id, agent: "favour" } });
  const messages = JSON.parse(inbox?.content?.[0]?.text || "{}").messages || [];
  if (!messages.some(message => message.from_agent === "mills" && message.message.includes("inbox delivery verified"))) {
    throw new Error("Shared team message could not be read by Favour");
  }

  const cp = await rpc("tools/call", { name: "task_checkpoint", arguments: { task_id: payload.id, checkpoint: "MCP self-test checkpoint persisted.", agent: "mills" } });
  if (cp?.isError) throw new Error("Checkpoint persistence failed: " + JSON.stringify(cp));
  const checked = await rpc("tools/call", { name: "get_task", arguments: { id: payload.id } });
  const checkedTask = JSON.parse(checked?.content?.[0]?.text || "{}");
  if (checkedTask.checkpoint !== "MCP self-test checkpoint persisted.") throw new Error("Checkpoint read-back failed");

  await rpc("tools/call", { name: "team_send", arguments: { task_id: payload.id, to: "both", message: "Self-test complete; safe to archive this test task.", agent: "mills" } });
  const cancelled = await rpc("tools/call", { name: "cancel_task", arguments: { task_id: payload.id, agent: "mills" } });
  if (cancelled?.isError) throw new Error("Could not clean up MCP self-test task: " + JSON.stringify(cancelled));
  console.log("MCP DURABLE TASK + CROSS-AGENT MESSAGE + CHECKPOINT + CLEANUP ROUND-TRIP OK");
})().catch(error => { console.error(error); process.exitCode = 1; });
