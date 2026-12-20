"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mills-agent-multistep-"));
  process.env.VEX_DATA_DIR = dataDir;
  process.env.ADMIN_ID = "agent-multistep-smoke";
  const tools = require("../src/tools");
  const { Agent } = require("../src/agent");
  const originalRun = tools.run;
  const calls = [];
  const progress = [];
  const fence = String.fromCharCode(96).repeat(3);
  const response = (name, args) => fence + "tool_call\n" + JSON.stringify({ name, arguments: args }) + "\n" + fence;
  const replies = [
    response("browser", { action: "goto", url: "https://www.youtube.com" }),
    response("browser", { action: "search", query: "Example Channel" }),
    response("browser", { action: "click", target: "Example Channel" }),
    "Verified: the Example Channel page is open. What would you like me to do next?"
  ];
  tools.run = async (_userId, call) => {
    calls.push(call);
    if (call.arguments.action === "goto") return "Opened YouTube home page.";
    if (call.arguments.action === "search") return "Found the Example Channel in search results.";
    if (call.arguments.action === "click") return "Opened the Example Channel page and verified its title.";
    throw new Error("Unexpected mock tool call: " + JSON.stringify(call));
  };
  try {
    const client = {
      ask: async () => {
        if (!replies.length) throw new Error("Agent stopped before reaching the final response.");
        return { text: replies.shift(), sessionId: "mock-session", parentMessageId: "mock-parent", fresh: false };
      }
    };
    const agent = new Agent(client, "agent-multistep-smoke", { progress: async (message) => progress.push(String(message)) });
    const result = await agent.turn("Open YouTube, find the Example Channel, and open its channel page.");
    assert.equal(calls.length, 3, "Agent must continue through all three tool steps");
    assert.deepEqual(calls.map((call) => call.arguments.action), ["goto", "search", "click"]);
    assert.match(result.text, /Example Channel page is open/);
    assert.ok(progress.length >= 3, "Agent must send progress after each tool result");
    assert.ok(progress.some((message) => /Continuing the task/.test(message)), "Progress must make continuation visible");
    console.log("AGENT_MULTISTEP_SMOKE_PASS: one turn completed navigation, search, click, verification, and progress checkpoints.");
  } finally {
    tools.run = originalRun;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error("AGENT_MULTISTEP_SMOKE_FAIL:", error.stack || error.message);
  process.exitCode = 1;
});
