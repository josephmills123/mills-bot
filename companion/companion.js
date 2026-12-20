"use strict";
/*
 * Mills local companion worker.
 * Loads a user-owned adapter module; no shell execution is provided by default.
 * Adapter contract: async execute(task, { checkpoint, heartbeat, signal }) => result
 */
const path = require("path");
const fs = require("fs");

const base = String(process.env.MILLS_COMPANION_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const token = String(process.env.MILLS_COMPANION_TOKEN || "");
const worker = String(process.env.MILLS_COMPANION_WORKER_ID || (process.platform + "-" + process.pid));
const workerType = String(process.env.MILLS_COMPANION_WORKER_TYPE || "any");
const adapterPath = String(process.env.MILLS_COMPANION_ADAPTER || "");
const pollMs = Math.max(1000, Number(process.env.MILLS_COMPANION_POLL_MS || 2500));
if (!token) throw new Error("MILLS_COMPANION_TOKEN is required");
if (!adapterPath) throw new Error("MILLS_COMPANION_ADAPTER must point to a local adapter module");
const resolved = path.resolve(adapterPath);
if (!fs.existsSync(resolved)) throw new Error("Companion adapter not found: " + resolved);
const adapter = require(resolved);
if (!adapter || typeof adapter.execute !== "function") throw new Error("Adapter must export async execute(task, context)");

async function request(route, options = {}) {
  const response = await fetch(base + route, {
    ...options,
    headers: { authorization: "Bearer " + token, "content-type": "application/json", ...(options.headers || {}) }
  });
  if (response.status === 204) return null;
  const text = await response.text();
  let body = {};
  try { body = text ? JSON.parse(text) : {}; } catch { throw new Error("Gateway returned non-JSON response (" + response.status + ")"); }
  if (!response.ok) throw new Error("Gateway " + response.status + ": " + String(body.error || body.message || text).slice(0, 300));
  return body;
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let stopping = false;
process.on("SIGINT", () => { stopping = true; });
process.on("SIGTERM", () => { stopping = true; });

async function runTask(claim) {
  const task = claim.task;
  const leaseToken = claim.lease_token;
  const controller = new AbortController();
  let progress = 0;
  let note = "Companion started";
  let inFlight = false;
  const heartbeat = async (message) => {
    if (message) note = String(message).slice(0, 280);
    await request("/v1/tasks/" + encodeURIComponent(task.id) + "/heartbeat", {
      method: "POST", body: JSON.stringify({ worker, lease_token: leaseToken, progress, note })
    });
  };
  const checkpoint = async (label, data = {}) => {
    await request("/v1/tasks/" + encodeURIComponent(task.id) + "/checkpoint", {
      method: "POST", body: JSON.stringify({ worker, lease_token: leaseToken, label, data })
    });
  };
  const timer = setInterval(() => { if (!inFlight) heartbeat().catch(error => console.error("[companion] heartbeat:", error.message)); }, 20000);
  try {
    inFlight = true;
    await checkpoint("worker-started", { worker, worker_type: workerType });
    const result = await adapter.execute(task, { checkpoint, heartbeat, signal: controller.signal, setProgress(value, message) {
      progress = Math.max(progress, Math.min(99, Number(value) || 0));
      if (message) note = String(message).slice(0, 280);
    }});
    await request("/v1/tasks/" + encodeURIComponent(task.id) + "/complete", {
      method: "POST", body: JSON.stringify({ worker, lease_token: leaseToken, result: result ?? null })
    });
    console.log("[companion] completed", task.id);
  } catch (error) {
    await request("/v1/tasks/" + encodeURIComponent(task.id) + "/fail", {
      method: "POST", body: JSON.stringify({ worker, lease_token: leaseToken, error: String(error.message || error).slice(0, 900) })
    }).catch(report => console.error("[companion] could not report failure:", report.message));
    console.error("[companion] task failed", task.id, error.message);
  } finally {
    clearInterval(timer);
  }
}
async function main() {
  console.log("[companion] connected", { base, worker, workerType });
  while (!stopping) {
    try {
      const claim = await request("/v1/tasks/next?worker=" + encodeURIComponent(worker) + "&worker_type=" + encodeURIComponent(workerType));
      if (claim && claim.task) await runTask(claim);
      else await sleep(pollMs);
    } catch (error) {
      console.error("[companion] gateway error:", error.message);
      await sleep(Math.max(pollMs, 5000));
    }
  }
  console.log("[companion] stopped");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
