"use strict";

(async () => {
  const tools = require("../src/tools");
  const required = ["browser", "scrape", "http"];
  const handlers = tools.HANDLERS || {};
  const missing = required.filter(name => typeof handlers[name] !== "function");
  if (missing.length) {
    throw new Error("Execution layer is missing required research handlers: " + missing.join(", "));
  }
  if (typeof tools.run !== "function") {
    throw new Error("Tool dispatcher does not export run(userId, {name, arguments})");
  }
  console.log("RESEARCH TOOL REGISTRY OK:", required.join(", "));

  const userId = "capability-smoke-" + process.pid;
  const url = process.env.CAPABILITY_SMOKE_URL || "https://example.com/";
  const checks = [
    ["http", { method: "GET", url }],
    ["scrape", { mode: "text", url }],
    ["browser", { action: "goto", url }]
  ];
  for (const [name, args] of checks) {
    const result = await tools.run(userId, { name, arguments: args });
    const output = String(result ?? "").trim();
    if (!output) throw new Error(name + " returned an empty result");
    if (/^(?:error|failed|tool execution error)\s*:/i.test(output) ||
        /(?:browser unavailable|playwright.*not installed|no browser executable|network is disabled|egress.*blocked|ENOTFOUND|EAI_AGAIN|ECONNREFUSED)/i.test(output)) {
      throw new Error(name + " execution failed: " + output.slice(0, 1200));
    }
    if (/example domain|example\.com/i.test(url) && !/example\.com|example domain/i.test(output)) {
      throw new Error(name + " returned content that does not identify the requested test page: " + output.slice(0, 800));
    }
    console.log(name.toUpperCase() + " EXECUTION OK:", output.slice(0, 220).replace(/\s+/g, " "));
  }
  console.log("AGENT BROWSER / HTTP / SCRAPE CAPABILITY SMOKE PASSED");
})().catch(error => {
  console.error("AGENT CAPABILITY SMOKE FAILED:", error && error.stack || error);
  process.exitCode = 1;
});
