"use strict";

// Polls the authenticated Cloudflare MCP task queue from the current GitHub runner.
// No local server is exposed: Cloudflare hosts the public MCP endpoint.

const config = require("./config");
const { Agent } = require("./agent");

class McpQueue {
  constructor() {
    this.running = false;
    this.busy = false;
    this.timer = null;
    this.client = null;
  }
  get enabled() { return Boolean(config.env("MCP_URL") && config.env("MCP_TOKEN")); }
  async request(path, options = {}) {
    const base = config.env("MCP_URL").replace(/\/+$/, "");
    const response = await fetch(`${base}${path}`, {
      ...options,
      headers: { authorization: `Bearer ${config.env("MCP_TOKEN")}`, "content-type": "application/json", ...(options.headers || {}) },
      signal: AbortSignal.timeout(25000)
    });
    if (!response.ok) throw new Error(`MCP queue HTTP ${response.status}`);
    return response.json();
  }
  start(client) {
    if (!this.enabled || this.running) return false;
    this.client = client;
    this.running = true;
    this.tick();
    this.timer = setInterval(() => this.tick(), 10000);
    if (this.timer.unref) this.timer.unref();
    console.log("[mcp] connected to hosted MCP task queue");
    return true;
  }
  async tick() {
    if (!this.running || this.busy) return;
    this.busy = true;
    let task = null;
    try {
      const next = await this.request("/runner/next");
      task = next.task;
      if (!task) return;
      const operator = config.env("ADMIN_ID") || "operator";
      const userId = `mcp:${operator}`;
      const agent = new Agent(this.client, userId);
      const result = await agent.turn(task.task);
      await this.request("/runner/complete", { method: "POST", body: JSON.stringify({ id: task.id, result: result.text || "Task finished." }) });
    } catch (error) {
      if (task?.id) {
        try { await this.request("/runner/complete", { method: "POST", body: JSON.stringify({ id: task.id, error: error.message }) }); } catch {}
      }
      console.error("[mcp] queue error:", error.message);
    } finally { this.busy = false; }
  }
  stop() { this.running = false; if (this.timer) clearInterval(this.timer); this.timer = null; }
}

module.exports = { McpQueue };
