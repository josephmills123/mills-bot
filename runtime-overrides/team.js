"use strict";

const fs = require("fs");
const path = require("path");
const config = require("./config");

function identity(userId) {
  return String(userId || "").replace(/:tg:(?:mills|favour)(?::chat:.*)?$/i, "");
}
function safeId(value) {
  const id = String(value || "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100);
  if (!id) throw new Error("team collaboration needs a task id");
  return id;
}
function localLocation(userId, collabId) {
  const base = identity(userId);
  if (!base) throw new Error("team collaboration needs an operator identity");
  const dir = path.join(config.userDir(base), "team", safeId(collabId));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function self(userId) {
  return /:tg:favour(?::chat:.*)?$/i.test(String(userId)) ? "favour" : "mills";
}
function setting(name) {
  return process.env[name] || (typeof config.env === "function" ? config.env(name, "") : "");
}
async function remoteCall(agent, name, args) {
  const base = String(setting("MCP_URL") || "").replace(/\/+$/, "");
  const token = String(setting("MCP_TOKEN") || "");
  if (!base || !token) return null;
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(base + "/mcp", {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
          accept: "application/json"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Date.now() + "-" + attempt,
          method: "tools/call",
          params: { name, arguments: { ...args, agent } }
        }),
        signal: AbortSignal.timeout(15000)
      });
      const body = await response.json();
      if (!response.ok) throw new Error("shared team service returned HTTP " + response.status);
      if (body.error) throw new Error(body.error.message || "shared team RPC failed");
      const result = body.result || {};
      if (result.isError) throw new Error(result.content?.[0]?.text || "shared team operation failed");
      const raw = result.content?.[0]?.text;
      if (typeof raw !== "string") throw new Error("shared team service returned an invalid response");
      return JSON.parse(raw);
    } catch (error) {
      lastError = error;
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 350));
    }
  }
  throw new Error("Shared Mills/Favour mailbox is temporarily unavailable: " + String(lastError?.message || lastError));
}

async function run(userId, args = {}) {
  const action = String(args.action || "read").toLowerCase();
  const collabId = safeId(args.collab_id || args.task_id);
  const me = self(userId);
  const remote = await remoteCall(me, action === "send" ? "team_send" : "team_read", {
    task_id: collabId,
    to: String(args.to || "both").toLowerCase(),
    message: String(args.message || args.text || "").trim()
  });
  if (remote) {
    if (action === "send") return "Message delivered to the shared Mills/Favour mailbox: " + JSON.stringify(remote);
    if (action === "read" || action === "inbox") {
      const messages = Array.isArray(remote.messages) ? remote.messages : [];
      return messages.length ? JSON.stringify(messages, null, 2) : "No teammate messages yet.";
    }
    if (action === "status") return JSON.stringify({ task_id: collabId, shared: true, incoming_messages: remote.messages?.length || 0, role: me });
    return "error: use team actions send, read, or status";
  }

  // Local compatibility mode is retained for offline development only.
  const dir = localLocation(userId, collabId);
  const file = path.join(dir, "messages.jsonl");
  if (action === "send") {
    const message = String(args.message || args.text || "").trim();
    if (!message) return "error: provide a message for your teammate";
    const to = String(args.to || "both").toLowerCase();
    if (!["mills", "favour", "both"].includes(to)) return "error: recipient must be mills, favour, or both";
    const record = { id: Date.now() + "-" + require("crypto").randomBytes(4).toString("hex"), from: me, to, message: message.slice(0, 6000), created_at: new Date().toISOString() };
    fs.appendFileSync(file, JSON.stringify(record) + "\n", "utf8");
    return "Saved a local-only collaboration note. Configure MCP_URL and MCP_TOKEN for cross-runner delivery.";
  }
  if (action === "read" || action === "inbox") {
    if (!fs.existsSync(file)) return "No teammate messages yet.";
    const records = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).slice(-80).map(line => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
    const incoming = records.filter(item => item.from !== me && (item.to === me || item.to === "both"));
    return incoming.length ? JSON.stringify(incoming.slice(-30), null, 2) : "No teammate messages yet.";
  }
  if (action === "status") {
    const count = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).length : 0;
    return JSON.stringify({ task_id: collabId, messages: count, role: me, shared: false });
  }
  return "error: use team actions send, read, or status";
}

module.exports = { run };
