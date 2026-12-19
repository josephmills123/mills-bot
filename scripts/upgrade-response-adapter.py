from pathlib import Path
import sys

root = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()
client_path = root / "src" / "client.js"
source = client_path.read_text(encoding="utf-8")

if "function normaliseCompletion(data)" not in source:
    helper = r'''function normaliseMessageContent(content) {
  if (typeof content === "string") return content;
  if (content && typeof content === "object" && !Array.isArray(content)) {
    if (typeof content.text === "string") return content.text;
    if (typeof content.output_text === "string") return content.output_text;
  }
  if (!Array.isArray(content)) return "";
  return content.map((part) => {
    if (typeof part === "string") return part;
    if (!part || typeof part !== "object") return "";
    if (typeof part.text === "string") return part.text;
    if (typeof part.output_text === "string") return part.output_text;
    return "";
  }).filter(Boolean).join("\n");
}

function normaliseToolCall(call) {
  if (!call || typeof call !== "object") return "";
  const fn = call.function && typeof call.function === "object" ? call.function : call;
  const name = String(fn.name || call.name || "").trim();
  if (!name) return "";
  let args = fn.arguments ?? fn.input ?? call.arguments ?? call.input ?? call.parameters ?? {};
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { return ""; }
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) return "";
  return String.fromCharCode(96).repeat(3) + "tool_call\n" + JSON.stringify({ name, arguments: args }) + "\n" + String.fromCharCode(96).repeat(3);
}

function normaliseBareToolCallText(value) {
  const raw = String(value || "").trim().replace(/^Tool:\s*/i, "");
  if (!raw.startsWith("{") || !raw.endsWith("}")) return String(value || "");
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.name === "string" &&
        parsed.arguments && typeof parsed.arguments === "object" &&
        !Array.isArray(parsed.arguments)) {
      return normaliseToolCall(parsed);
    }
  } catch {}
  return String(value || "");
}

function normaliseCompletion(data) {
  if (!data || typeof data !== "object") return "";
  const parts = [];
  const choices = Array.isArray(data.choices) ? data.choices : [];
  const choice = choices[0] || {};
  const message = choice.message || choice.delta || {};
  const content = normaliseMessageContent(message.content ?? message.output_text ?? choice.text);
  if (content.trim()) parts.push(normaliseBareToolCallText(content.trim()));
  if (message.refusal && !content.trim()) parts.push(String(message.refusal));
  const nativeCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const contentCalls = Array.isArray(message.content)
    ? message.content.filter((part) => part && (part.type === "tool_use" || part.type === "function_call"))
    : [];
  for (const call of nativeCalls.concat(contentCalls)) {
    const block = normaliseToolCall(call);
    if (block) parts.push(block);
  }
  if (message.function_call) {
    const block = normaliseToolCall(message.function_call);
    if (block) parts.push(block);
  }

  const output = Array.isArray(data.output) ? data.output : [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "message" && Array.isArray(item.content)) {
      const text = normaliseMessageContent(item.content);
      if (text.trim()) parts.push(text.trim());
    } else if (item.type === "function_call" || item.type === "tool_call") {
      const block = normaliseToolCall(item);
      if (block) parts.push(block);
    }
  }
  if (!parts.length && typeof data.output_text === "string" && data.output_text.trim()) parts.push(data.output_text.trim());

  if (!parts.length && Array.isArray(data.content)) {
    const text = normaliseMessageContent(data.content);
    if (text.trim()) parts.push(text.trim());
    for (const call of data.content.filter((part) => part && (part.type === "tool_use" || part.type === "function_call"))) {
      const block = normaliseToolCall(call);
      if (block) parts.push(block);
    }
  }
  if (!parts.length && Array.isArray(data.candidates)) {
    for (const candidate of data.candidates.slice(0, 1)) {
      const candidateParts = candidate && candidate.content && candidate.content.parts;
      const text = normaliseMessageContent(candidateParts);
      if (text.trim()) parts.push(text.trim());
      if (Array.isArray(candidateParts)) {
        for (const part of candidateParts) {
          if (part && part.functionCall) {
            const block = normaliseToolCall(part.functionCall);
            if (block) parts.push(block);
          }
        }
      }
    }
  }
  if (!parts.length && data.result && typeof data.result.response === "string") parts.push(data.result.response);
  if (!parts.length && typeof data.response === "string") parts.push(data.response);
  return parts.join("\n\n").trim();
}

'''
    if "class Client {" not in source:
        raise SystemExit("Client class anchor not found")
    source = source.replace("class Client {", helper + "class Client {", 1)

old = '''          const data = JSON.parse(raw);
          const choice = data.choices && data.choices[0];
          const text = choice && choice.message && choice.message.content;
          if (typeof text !== "string") throw new ApiError("BAD", "request failed: empty response from DeepSeek");
          return text;
'''
new = '''          let data;
          try { data = JSON.parse(raw); }
          catch { throw new ApiError("BAD", "request failed: provider returned non-JSON response (" + this.providerName + ")"); }
          const text = normaliseCompletion(data);
          if (!text) {
            const choice = Array.isArray(data.choices) ? data.choices[0] : null;
            const message = choice && (choice.message || choice.delta);
            const shape = {
              provider: this.providerName,
              model: this.model,
              top_level_keys: Object.keys(data).slice(0, 20),
              choice_keys: choice && typeof choice === "object" ? Object.keys(choice).slice(0, 20) : [],
              message_keys: message && typeof message === "object" ? Object.keys(message).slice(0, 20) : [],
              content_type: message && message.content !== undefined ? (Array.isArray(message.content) ? "array" : typeof message.content) : "missing",
              tool_calls: message && Array.isArray(message.tool_calls) ? message.tool_calls.length : 0,
              finish_reason: choice && choice.finish_reason || null
            };
            console.error("[model-response-format] " + JSON.stringify(shape));
            throw new ApiError("BAD", "request failed: unsupported or empty response format from " + this.providerName + " (" + this.model + "). Response shape: " + JSON.stringify(shape));
          }
          return text;
'''
if old in source:
    source = source.replace(old, new, 1)
elif "const text = normaliseCompletion(data);" not in source:
    raise SystemExit("Client response extraction anchor not found")

source = source.replace("module.exports = { Client, ApiError };", "module.exports = { Client, ApiError, normaliseCompletion, normaliseMessageContent, normaliseToolCall };")
client_path.write_text(source, encoding="utf-8")

tests_path = root / "tests" / "run.js"
tests = tests_path.read_text(encoding="utf-8")
if "PROVIDER_RESPONSE_NORMALIZER_TESTS" not in tests:
    tests = tests.replace(
        'const { Client: MultiProviderClient } = require("../src/client");',
        'const { Client: MultiProviderClient, normaliseCompletion } = require("../src/client");',
        1,
    )
    anchor = 'if (new MultiProviderAuth({}).complete) throw new Error("empty provider configuration must not report ready");\n'
    checks = r'''// PROVIDER_RESPONSE_NORMALIZER_TESTS
const textFixture = normaliseCompletion({ choices: [{ message: { role: "assistant", content: "Hello from Mills" }, finish_reason: "stop" }] });
if (textFixture !== "Hello from Mills") throw new Error("standard Chat Completions text response was not preserved");
const arrayFixture = normaliseCompletion({ choices: [{ message: { content: [{ type: "text", text: "Part one" }, { type: "output_text", text: "Part two" }] } }] });
if (arrayFixture !== "Part one" + String.fromCharCode(10) + "Part two") throw new Error("array-based provider content was not normalised");
const nativeToolFixture = normaliseCompletion({ choices: [{ message: { content: null, tool_calls: [{ type: "function", function: { name: "browser", arguments: { action: "goto", url: "https://example.com" } } }] }, finish_reason: "tool_calls" }] });
if (!nativeToolFixture.includes('"name":"browser"') || !nativeToolFixture.includes('"action":"goto"')) throw new Error("native OpenAI tool calls were not converted into Mills tool-call fences");
const nativeToolParsed = require("../src/toolcalls").parse(nativeToolFixture);
if (nativeToolParsed.length !== 1 || nativeToolParsed[0].name !== "browser" || nativeToolParsed[0].arguments.action !== "goto") throw new Error("Mills Agent tool parser could not consume the normalized native tool call");
const bareJsonFixture = normaliseCompletion({ choices: [{ message: { content: '{"name":"device","arguments":{"target":"android","action":"screenshot"}}' } }] });
const bareJsonParsed = require("../src/toolcalls").parse(bareJsonFixture);
if (bareJsonParsed.length !== 1 || bareJsonParsed[0].name !== "device" || bareJsonParsed[0].arguments.action !== "screenshot") throw new Error("bare JSON device tool call was not normalized into an executable tool call");
const labelledJsonFixture = normaliseCompletion({ choices: [{ message: { content: 'Tool: {"name":"device","arguments":{"target":"android","action":"screenshot"}}' } }] });
const labelledJsonParsed = require("../src/toolcalls").parse(labelledJsonFixture);
if (labelledJsonParsed.length !== 1 || labelledJsonParsed[0].name !== "device") throw new Error("Telegram-style Tool: JSON output was not normalized");
const legacyFunctionFixture = normaliseCompletion({ choices: [{ message: { function_call: { name: "run_shell", arguments: { command: "echo ok" } } } }] });
if (!legacyFunctionFixture.includes('"name":"run_shell"')) throw new Error("legacy function_call was not converted into Mills tool-call fences");
const responsesFixture = normaliseCompletion({ output: [{ type: "message", content: [{ type: "output_text", text: "Responses API text" }] }, { type: "function_call", name: "list_files", arguments: "{}" }] });
if (!responsesFixture.includes("Responses API text") || !responsesFixture.includes('"name":"list_files"')) throw new Error("Responses API output items were not normalised");
const anthropicFixture = normaliseCompletion({ content: [{ type: "text", text: "Anthropic text" }, { type: "tool_use", name: "list_files", input: { path: "." } }] });
if (!anthropicFixture.includes("Anthropic text") || !anthropicFixture.includes('"name":"list_files"')) throw new Error("Anthropic content blocks were not normalised");
const geminiFixture = normaliseCompletion({ candidates: [{ content: { parts: [{ text: "Gemini native text" }, { functionCall: { name: "browser", args: { action: "goto", url: "https://example.com" } } }] } }] });
if (!geminiFixture.includes("Gemini native text") || !geminiFixture.includes('"name":"browser"')) throw new Error("Gemini native candidate response was not normalised");
const cloudflareFixture = normaliseCompletion({ result: { response: "Cloudflare Workers AI text" } });
if (cloudflareFixture !== "Cloudflare Workers AI text") throw new Error("Cloudflare legacy response envelope was not normalised");
'''
    if anchor in tests:
        tests = tests.replace(anchor, anchor + checks, 1)
        tests_path.write_text(tests, encoding="utf-8")
    else:
        print("Skipped optional extra multi-provider fixtures: archive test anchor has changed; core adapter tests remain enabled.")

print("Installed provider-neutral Mills response adapter and response-shape diagnostics.")
