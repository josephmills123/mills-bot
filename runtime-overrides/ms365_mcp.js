"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const config = require("./config");

class Ms365Mcp {
  constructor() {
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = "";
    this.initialized = false;
    this.initializing = null;
    this.cachedTools = null;
    this.lastError = null;
    process.once("exit", () => {
      if (this.child && !this.child.killed) this.child.kill();
    });
  }

  start() {
    if (this.child && !this.child.killed && this.child.exitCode === null) return;
    const cacheDir = path.join(config.DATA_DIR, "ms365");
    fs.mkdirSync(cacheDir, { recursive: true });
    const env = {
      ...process.env,
      MS365_MCP_TOKEN_CACHE_PATH: path.join(cacheDir, "token-cache.json"),
      MS365_MCP_SELECTED_ACCOUNT_PATH: path.join(cacheDir, "selected-account.json"),
      SILENT: "true",
    };
    const command = process.platform === "win32" ? "npx.cmd" : "npx";
    const args = ["-y", "@softeria/ms-365-mcp-server@0.206.0"];
    if (String(env.MS365_MCP_ORG_MODE || "true").toLowerCase() !== "false") args.push("--org-mode");
    args.push("--preset", "outlook");
    this.child = spawn(command, args, {
      cwd: config.ROOT,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    this.buffer = "";
    this.initialized = false;
    this.cachedTools = null;
    this.lastError = null;
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.onStdout(chunk));
    this.child.stderr.on("data", (chunk) => {
      const line = String(chunk).trim();
      if (line) console.log("[ms365]", line.slice(0, 500));
    });
    this.child.on("error", (error) => this.failAll(new Error("could not start Microsoft 365 MCP: " + error.message)));
    this.child.on("exit", (code, signal) => {
      const error = new Error("Microsoft 365 MCP stopped (code " + code + ", signal " + signal + ")");
      this.failAll(error);
      this.child = null;
      this.initialized = false;
      this.initializing = null;
    });
  }

  onStdout(chunk) {
    this.buffer += String(chunk);
    let index;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.id === undefined || message.id === null) continue;
      const pending = this.pending.get(message.id);
      if (!pending) continue;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        pending.reject(new Error(message.error.message || "Microsoft 365 MCP request failed"));
      } else {
        pending.resolve(message.result || {});
      }
    }
  }

  failAll(error) {
    this.lastError = error.message;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  rpc(method, params = {}, timeoutMs = 90000) {
    if (!this.child || this.child.killed || this.child.exitCode !== null) {
      throw new Error("Microsoft 365 MCP is not running");
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Microsoft 365 MCP timed out during " + method));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
      this.child.stdin.write(payload, (error) => {
        if (!error) return;
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  notify(method, params = {}) {
    if (!this.child || this.child.killed || this.child.exitCode !== null) return;
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  async ensureReady() {
    this.start();
    if (this.initialized) return;
    if (this.initializing) return this.initializing;
    this.initializing = (async () => {
      await this.rpc("initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "mills-bot", version: "1.0.0" },
      });
      this.notify("notifications/initialized");
      this.initialized = true;
      this.initializing = null;
    })().catch((error) => {
      this.initializing = null;
      throw error;
    });
    return this.initializing;
  }

  async listTools(query = "") {
    await this.ensureReady();
    const result = await this.rpc("tools/list", {});
    const tools = Array.isArray(result.tools) ? result.tools : [];
    this.cachedTools = tools;
    const needle = String(query || "").trim().toLowerCase();
    const selected = needle
      ? tools.filter((tool) => (tool.name + " " + (tool.description || "")).toLowerCase().includes(needle))
      : tools;
    return selected;
  }

  async callTool(name, args = {}) {
    await this.ensureReady();
    let tools = this.cachedTools;
    if (!tools) tools = await this.listTools();
    const tool = tools.find((item) => item.name === String(name));
    if (!tool) {
      const available = tools.map((item) => item.name).slice(0, 80).join(", ");
      throw new Error("Unknown Outlook MCP tool '" + name + "'. Available tools: " + available);
    }
    const result = await this.rpc("tools/call", {
      name: tool.name,
      arguments: args && typeof args === "object" ? args : {},
    }, 120000);
    const text = Array.isArray(result.content)
      ? result.content.map((item) => item.text || (item.type === "image" ? "[image result]" : JSON.stringify(item))).join("\n")
      : JSON.stringify(result);
    return result.isError ? "Microsoft 365 tool error: " + text : text;
  }

  async authTool(pattern) {
    const tools = await this.listTools();
    const tool = tools.find((item) => pattern.test(item.name));
    if (!tool) {
      return "Authentication tool was not exposed by the Outlook preset. Available auth-related tools: " +
        tools.filter((item) => /login|auth|verify|account/i.test(item.name)).map((item) => item.name).join(", ");
    }
    return this.callTool(tool.name, {});
  }

  async status() {
    try {
      const tools = await this.listTools();
      return JSON.stringify({
        server: "running",
        preset: "outlook",
        tool_count: tools.length,
        authenticated: "not yet verified",
        auth_tools: tools.filter((item) => /login|auth|verify|account/i.test(item.name)).map((item) => item.name),
        token_cache: path.join(config.DATA_DIR, "ms365", "token-cache.json"),
      }, null, 2);
    } catch (error) {
      return JSON.stringify({ server: this.child ? "error" : "stopped", error: error.message }, null, 2);
    }
  }

  async run(userId, args = {}) {
    const action = String(args.action || "list").trim().toLowerCase();
    if (action === "status") return this.status();
    if (action === "list" || action === "discover") {
      const tools = await this.listTools(args.query || "");
      return JSON.stringify(tools, null, 2).slice(0, 24000);
    }
    if (action === "login" || action === "connect") {
      return this.authTool(/^(login|login-with-device-code|authenticate)$/i);
    }
    if (action === "verify" || action === "verify-login") {
      return this.authTool(/^(verify-login|verify_login|verify-authentication)$/i);
    }
    if (action === "call" || action === "execute") {
      if (!args.tool) return "error: provide the exact Outlook MCP tool name. Use action 'list' first.";
      return this.callTool(args.tool, args.arguments || {});
    }
    return "unknown ms365 action. Use status, login, verify, list, or call.";
  }

  stop() {
    if (this.child && !this.child.killed) this.child.kill();
    this.child = null;
    this.initialized = false;
    this.initializing = null;
    this.failAll(new Error("Microsoft 365 MCP stopped"));
  }
}

module.exports = new Ms365Mcp();
