"use strict";

// Independent lease renewer: keeps long tasks alive even when the main agent
// event loop is busy inside a synchronous browser or computer-control call.
const id = String(process.argv[2] || "");
const worker = String(process.argv[3] || "");
const workerId = String(process.argv[4] || ("legacy:" + worker));
const parentPid = Number(process.argv[5] || 0);
const base = String(process.env.MCP_URL || "").replace(/\/+$/, "");
const token = String(process.env.MCP_TOKEN || "");

if (!id || !worker || !base || !token) {
  process.stderr.write("[task-heartbeat] missing task, worker, MCP_URL or MCP_TOKEN\n");
  process.exit(2);
}

let stopping = false;
let timer = null;

async function beat() {
  if (stopping) return;
  if (parentPid) { try { process.kill(parentPid, 0); } catch { stop(); return; } }
  try {
    const response = await fetch(base + "/runner/heartbeat", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json"
      },
      body: JSON.stringify({ id, worker, worker_id: workerId }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      process.stderr.write("[task-heartbeat] lease renewal returned HTTP " + response.status + "\\n");
      if (response.status === 409 || response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404) { stop(); return; }
    }
  } catch (error) {
    process.stderr.write("[task-heartbeat] " + String(error && error.message || error) + "\\n");
  }
  if (!stopping) timer = setTimeout(beat, 15000);
}

function stop() {
  stopping = true;
  if (timer) clearTimeout(timer);
  process.exit(0);
}

process.on("SIGTERM", stop);
process.on("SIGINT", stop);
beat();
