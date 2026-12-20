"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const toolcalls = require("../src/toolcalls");

const dsml = '<function=run_shell><parameter=command>echo Mills</parameter></function>';
const parsedDsml = toolcalls.parse(dsml);
assert.equal(parsedDsml.length, 1, "DSML tool call must be parsed");
assert.equal(parsedDsml[0].name, "run_shell");
assert.equal(parsedDsml[0].arguments.command, "echo Mills");
assert.equal(toolcalls.looksLikeAttempt(dsml), true, "DSML must enter the repair/tool-call path");

const fence = String.fromCharCode(96).repeat(3);
const nativeAdapterText = fence + "tool_call\n" + JSON.stringify({
  name: "browser",
  arguments: { action: "search", query: "Mills bot" }
}) + "\n" + fence;
const parsedNative = toolcalls.parse(nativeAdapterText);
assert.equal(parsedNative.length, 1);
assert.equal(parsedNative[0].name, "browser");
assert.equal(parsedNative[0].arguments.query, "Mills bot");

const malformed = fence + "tool_call\n" + JSON.stringify({
  name: "run_shell",
  arguments: "{broken"
}) + "\n" + fence;
assert.equal(toolcalls.parse(malformed).length, 0, "malformed arguments must not be executed as empty args");

const root = path.join(__dirname, "..");
const client = fs.readFileSync(path.join(root, "src/client.js"), "utf8");
const agent = fs.readFileSync(path.join(root, "src/agent.js"), "utf8");
const whatsapp = fs.readFileSync(path.join(root, "src/whatsapp.js"), "utf8");
const manual = fs.readFileSync(path.join(root, "prompts/tool_manual.txt"), "utf8");
assert.ok(client.includes("message.tool_calls"), "OpenAI native tool_calls must be preserved");
assert.ok(client.includes("message.function_call"), "legacy function_call must be preserved");
assert.ok(agent.includes("TOOL_EXECUTION_ERROR"), "tool errors must be fed back for recovery");
assert.ok(agent.includes("this.progress"), "agent must emit progress checkpoints");
assert.ok(agent.includes("config.isAdmin(this.userId) ? 2 : 1"), "admin task must receive an expanded automatic continuation budget");
assert.ok(whatsapp.includes("listResponseMessage?.singleSelectReply?.selectedRowId"), "WhatsApp list replies must route back as command text");
assert.ok(whatsapp.includes("buttonsResponseMessage?.selectedButtonId"), "WhatsApp button replies must route back as command text");
assert.ok(whatsapp.includes("nativeFlowResponseMessage"), "WhatsApp native-flow replies must route back as command text");
assert.ok(manual.includes("Mandatory multi-step execution"), "tool manual must require complete multi-step task execution");
console.log("WHATSAPP_TOOLING_SMOKE_PASS: DSML, fenced/native tool calls, malformed-call rejection, progress, recovery, continuation, and WhatsApp button callbacks.");
