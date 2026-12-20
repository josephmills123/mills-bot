"use strict";
const assert = require("node:assert/strict");
const { normaliseCompletion } = require("../src/client");
const toolcalls = require("../src/toolcalls");

(async () => {
  const key = String(process.env.INFERWAY_API_KEY || "").trim();
  if (!key) {
    console.log("INFERWAY_TOOL_CALL_LIVE_SMOKE_SKIPPED: INFERWAY_API_KEY is not configured in this workflow.");
    return;
  }
  const base = String(process.env.INFERWAY_BASE_URL || "https://api.inferway.ai/v1").replace(/\/+$/, "");
  const model = String(process.env.INFERWAY_MODEL || "qwen/qwen4-35b-a3b");
  const response = await fetch(base + "/chat/completions", {
    method: "POST",
    headers: {
      authorization: "Bearer " + key,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 180,
      messages: [
        {
          role: "system",
          content: "You are a tool-call compatibility test. Do not explain. Emit exactly one call to the registered tool run_shell using the supported DSML function/parameter format or the OpenAI native function-call format."
        },
        {
          role: "user",
          content: "Call run_shell with command exactly: echo INFERWAY_TOOL_CALL_SMOKE"
        }
      ]
    }),
    signal: AbortSignal.timeout(60000)
  });
  const raw = await response.text();
  if (!response.ok) {
    if (response.status === 402 && /insufficient_balance|insufficient wallet balance|payment_required/i.test(raw)) {
      console.warn("INFERWAY_TOOL_CALL_LIVE_SMOKE_BLOCKED: API key is accepted, but the Inferway wallet has insufficient balance. The uncensored mode will use the configured fallback providers until Inferway has credit.");
      return;
    }
    throw new Error("Inferway HTTP " + response.status + ": " + raw.slice(0, 500));
  }
  let data;
  try { data = JSON.parse(raw); }
  catch { throw new Error("Inferway returned non-JSON: " + raw.slice(0, 300)); }
  const normalized = normaliseCompletion(data);
  const calls = toolcalls.parse(normalized);
  assert.ok(calls.length >= 1, "Inferway response was not recognized as a tool call: " + String(normalized).slice(0, 500));
  const call = calls.find((item) => item.name === "run_shell");
  assert.ok(call, "Inferway did not return the registered run_shell tool name.");
  assert.equal(call.arguments.command, "echo INFERWAY_TOOL_CALL_SMOKE", "Inferway tool arguments were not preserved exactly.");
  console.log("INFERWAY_TOOL_CALL_LIVE_SMOKE_PASS: " + model + " returned a run_shell call that the Mills runtime parser accepted. The command was parsed only, not executed.");
})().catch((error) => {
  console.error("INFERWAY_TOOL_CALL_LIVE_SMOKE_FAIL:", error.message);
  process.exitCode = 1;
});
