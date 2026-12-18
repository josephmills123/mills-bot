"use strict";

const { Auth } = require("../src/auth");
const { Client } = require("../src/client");
const toolcalls = require("../src/toolcalls");

const system = [
  "You are Mills, an AI agent that controls tools through a text protocol.",
  "When asked to call a tool, output exactly one fenced tool_call block and nothing else.",
  "The JSON object must contain a tool name and an arguments object.",
  "Use this exact format:",
  String.fromCharCode(96).repeat(3) + "tool_call",
  '{"name":"browser","arguments":{"action":"goto","url":"https://example.com"}}',
  String.fromCharCode(96).repeat(3),
  "Do not explain, add prose, or use XML/DSML."
].join("\n");

async function main() {
  const auth = new Auth();
  if (!auth.providers.length) throw new Error("No configured AI providers were found.");

  let failures = 0;
  let passed = 0;
  let skipped = 0;
  for (const provider of auth.providers) {
    const client = new Client(provider);
    client.timeoutMs = 60000;
    client.maxRetries = 1;
    client.maxTokens = 384;
    client.temperature = 0;
    try {
      const reply = await client.chat([
        { role: "system", content: system },
        { role: "user", content: "Call browser with action goto and url https://example.com. Return the tool call now." }
      ]);
      const parsed = toolcalls.parse(reply);
      const matched = parsed.some((call) =>
        call.name === "browser" &&
        call.arguments &&
        call.arguments.action === "goto" &&
        call.arguments.url === "https://example.com"
      );
      console.log("MILLS_PROVIDER_FORMAT_TEST " + JSON.stringify({
        provider: provider.providerName,
        model: provider.model,
        result: matched ? "PASS" : "FORMAT_MISMATCH",
        parsed_calls: parsed.map((call) => ({ name: call.name, arguments: call.arguments })),
        response_preview: String(reply).slice(0, 700)
      }));
      if (matched) passed += 1;
      else failures += 1;
    } catch (error) {
      const message = String(error && error.message || error);
      const temporarilyUnavailable = /(?:HTTP\\s*)?(?:402|408|410|425|429|5\\d\\d)|payment or quota|deprecated|rate.?limit|quota exhausted|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|fetch failed|socket hang up|finish[_ ]reason.{0,12}length|token limit|maximum context length/i.test(message);
      console.log("MILLS_PROVIDER_FORMAT_TEST " + JSON.stringify({
        provider: provider.providerName,
        model: provider.model,
        result: temporarilyUnavailable ? "SKIPPED_UNAVAILABLE" : "REQUEST_ERROR",
        error: message.slice(0, 700)
      }));
      if (temporarilyUnavailable) skipped += 1;
      else failures += 1;
    }
  }

  console.log("MILLS_PROVIDER_FORMAT_SUMMARY " + JSON.stringify({
    configured: auth.providers.length,
    passed,
    skipped,
    failed: failures
  }));
  if (failures || passed === 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
