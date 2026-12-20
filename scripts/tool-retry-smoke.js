"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mills-tool-retry-"));
  process.env.VEX_DATA_DIR = dataDir;
  process.env.ADMIN_ID = "tool-retry-smoke";
  const tools = require("../src/tools");
  let Agent;
  try { ({ Agent } = require("../src/agent")); }
  catch (error) {
    const lines = agentSource.split("\n");
    console.error("Generated agent.js around retry wrapper:\\n" + lines.slice(438, 466).map((line, index) => (439 + index) + ": " + line).join("\\n"));
    throw error;
  }
  const agentSource = fs.readFileSync(path.join(__dirname, "..", "src", "agent.js"), "utf8");
  assert.match(agentSource, /sameCallFailures\s*>=\s*2/, "runtime must cap identical failing tool calls at two attempts");
  assert.match(agentSource, /sameActionFailures\s*>=\s*4/, "runtime must cap repeated failures for one tool action");
  assert.match(agentSource, /TOOL_RETRY_LIMIT/, "runtime must give the model an explicit retry-limit recovery instruction");
  const originalRun = tools.run;
  let actualCalls = 0;
  const progress = [];
  const fence = String.fromCharCode(96).repeat(3);
  const call = fence + "tool_call\n" + JSON.stringify({ name: "browser", arguments: { action: "click", selector: "#missing-signup-button" } }) + "\n" + fence;
  const replies = [call, call, call, call, "I stopped repeating the failing selector after two attempts. I inspected the failure and cannot verify a safe next target, so I am reporting the blocker rather than looping."];
  tools.run = async () => {
    actualCalls += 1;
    return "error: selector was not found in the current page";
  };
  try {
    const client = {
      ask: async () => {
        if (!replies.length) throw new Error("Agent did not finish after the retry limit.");
        return { text: replies.shift(), sessionId: "retry-session", parentMessageId: "retry-parent", fresh: false };
      }
    };
    const agent = new Agent(client, "tool-retry-smoke", { progress: async value => progress.push(String(value)) });
    const result = await agent.turn("Complete the signup task and recover from browser failures.");
    assert.ok(actualCalls <= 2, "identical failed browser calls must not execute more than twice; actual calls=" + actualCalls);
    assert.ok(progress.some(value => /Tool failed|tool failed/i.test(value)), "tool failure must be visible in progress");
    assert.match(result.text, /stopped repeating|reporting the blocker/i);
    console.log("TOOL_RETRY_SMOKE_PASS: identical failed actions are capped and the agent must choose a different recovery.");
  } finally {
    tools.run = originalRun;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
})().catch(error => {
  console.error("TOOL_RETRY_SMOKE_FAIL:", error.stack || error.message);
  process.exitCode = 1;
});
