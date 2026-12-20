"use strict";
const http = require("http");
const crypto = require("crypto");
const { URL } = require("url");

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
function createCompanionGateway(options = {}) {
  const engine = options.engine;
  const token = String(options.token || process.env.MILLS_COMPANION_TOKEN || "");
  const port = Number(options.port || process.env.MILLS_COMPANION_PORT || 8787);
  const host = String(options.host || process.env.MILLS_COMPANION_HOST || "127.0.0.1");
  const maxBody = Math.max(4096, Number(options.maxBody || 1024 * 1024));
  if (!engine) throw new Error("Companion gateway requires a durable task engine");
  if (!token) throw new Error("MILLS_COMPANION_TOKEN is required; refusing unauthenticated startup");
  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      if (status === 204 || status === 304) return res.end();
      res.end(JSON.stringify(body));
    };\n    };
    if (!safeEqual(req.headers.authorization?.replace(/^Bearer\s+/i, ""), token)) return send(401, { error: "unauthorized" });
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") return send(200, { ok: true, service: "mills-companion-gateway", at: new Date().toISOString() });
    let body = "";
    try {
      for await (const chunk of req) {
        body += chunk;
        if (Buffer.byteLength(body) > maxBody) return send(413, { error: "request_too_large" });
      }
      const data = body ? JSON.parse(body) : {};
      if (req.method === "GET" && url.pathname === "/v1/tasks") {
        const tasks = engine.list(url.searchParams.get("owner") || undefined, url.searchParams.get("limit") || 100);
        return send(200, { tasks });
      }
      if (req.method === "POST" && url.pathname === "/v1/tasks") {
        const task = engine.create({
          owner: String(data.owner || "companion-api"),
          agent: String(data.agent || "mills"),
          title: String(data.title || data.task || "Companion task"),
          payload: data.payload ?? null,
          max_attempts: data.max_attempts,
          metadata: { ...(data.metadata || {}), worker_type: String(data.worker_type || "any") }
        });
        return send(201, task);
      }
      if (req.method === "GET" && url.pathname === "/v1/tasks/next") {
        const workerType = url.searchParams.get("worker_type") || "any";
        const task = engine.list(null, 100).find(item => item.status === "queued" && ["any", workerType].includes(String(item.metadata?.worker_type || "any")));
        if (!task) return send(204, {});
        const claim = engine.claim(task.id, url.searchParams.get("worker") || "companion");
        return send(claim ? 200 : 409, claim || { error: "claim_conflict" });
      }
      const match = url.pathname.match(/^\/v1\/tasks\/([^/]+)\/(heartbeat|checkpoint|complete|fail)$/);
      if (!match || req.method !== "POST") return send(404, { error: "not_found" });
      const id = decodeURIComponent(match[1]);
      const worker = String(data.worker || "companion");
      const tokenValue = String(data.lease_token || "");
      if (match[2] === "heartbeat") return send(engine.heartbeat(id, worker, tokenValue, data.progress, data.note) ? 200 : 409, { ok: true });
      if (match[2] === "checkpoint") {
        const task = engine.get(id);
        const leaseValid = task && engine.validLease(
          engine.state.tasks[id], worker, tokenValue
        );
        const checkpoint = leaseValid && engine.checkpoint(id, task.owner, data.label, data.data || {});
        return send(checkpoint ? 200 : 409, checkpoint || { error: "checkpoint_rejected" });
      }
      if (match[2] === "complete") return send(engine.complete(id, worker, tokenValue, data.result) ? 200 : 409, { ok: true });
      if (match[2] === "fail") return send(engine.fail(id, worker, tokenValue, data.error) ? 200 : 409, { ok: true });
    } catch (error) { return send(400, { error: "bad_request", message: String(error.message || error).slice(0,300) }); }
  });
  return {
    server,
    listen: () => new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, () => resolve({ host, port })); }),
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}
module.exports = { createCompanionGateway };