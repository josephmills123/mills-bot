#!/usr/bin/env python3
from pathlib import Path
import sys
import re
import json
root = Path(sys.argv[1]).resolve()
module_lines = [
    r'"use strict";',
    r'const fs = require("fs");',
    r'const path = require("path");',
    r'const config = require("./config");',
    r'const { Auth } = require("./auth");',
    r'const DEFAULT_ORDER = "apisfreellm,inferway,gemini,deepseek,openrouter,groq,nvidia,mistral,cloudflare,notrack";',
    r'function file() { return path.join(config.DATA_DIR, "agent-provider-selections.json"); }',
    r'function read() { try { return JSON.parse(fs.readFileSync(file(), "utf8")); } catch { return {}; } }',
    r'function alias(v) { const x = String(v || "").trim().toLowerCase().replace(/[_\s]+/g, "-"); if (["free", "free-ai", "free-llm", "apisfreellm", "apis-free-llm"].includes(x)) return "apisfreellm"; if (["uncensored", "uncensored-ai", "on-censored", "inferway"].includes(x)) return "inferway"; if (["default", "auto", "automatic", "reset", "normal"].includes(x)) return "default"; return x; }',
    r'function selected(agent) { return alias(read()[String(agent || "mills").toLowerCase()]) || ""; }',
    r'function available() { return new Auth({ ...process.env, AI_PROVIDER_ORDER: DEFAULT_ORDER }).providers.map(p => ({ id: p.providerName === "APIsFreeLLM" ? "apisfreellm" : p.providerName === "Inferway" ? "inferway" : p.providerName === "NoTrack Uncensored" ? "notrack" : p.providerName.toLowerCase().replace(/[^a-z0-9]+/g, ""), name: p.providerName, model: p.model })); }',
    r'function clear(agent) { const d = read(); delete d[String(agent || "mills").toLowerCase()]; fs.mkdirSync(config.DATA_DIR, { recursive: true }); fs.writeFileSync(file(), JSON.stringify(d, null, 2) + "\n", { mode: 0o600 }); return "default"; }',
    r'function set(agent, provider) { const n = alias(provider); if (n === "default") return clear(agent); if (!new Auth({ ...process.env, AI_PROVIDER_ORDER: n }).providers.length) { if (n === "inferway") throw new Error("Inferway is not configured. Add INFERWAY_API_KEY as a private GitHub Actions secret, then restart the controller."); if (n === "notrack") throw new Error("NoTrack is not configured. Add NOTRACK_API_KEY as a private GitHub Actions secret, then restart the controller."); throw new Error("Provider is not configured: " + n); } const d = read(); d[String(agent || "mills").toLowerCase()] = n; fs.mkdirSync(config.DATA_DIR, { recursive: true }); fs.writeFileSync(file(), JSON.stringify(d, null, 2) + "\n", { mode: 0o600 }); return n; }',
    r'function orderFor(provider) { const n = alias(provider); const rest = String(process.env.AI_PROVIDER_ORDER || DEFAULT_ORDER).split(/[ ,\t\n]+/).map(x => x.toLowerCase()).filter(x => x && x !== n); return [n, ...rest].join(","); }',
    r'function parse(t) { const v = String(t || "").trim(); if (/^(?:\/provider|\/ai|provider|switch(?:\s+to)?|use)\s+(?:the\s+)?(?:default|auto|automatic|reset|normal)$/i.test(v)) return { provider: "default" }; if (/^(?:\/provider|\/ai|provider|switch(?:\s+to)?|use)\s+(?:the\s+)?(?:status|list)$/i.test(v)) return { provider: "status" }; const m = v.match(/^(?:\/provider|\/ai|provider|switch(?:\s+to)?|use)\s+(?:the\s+)?(free(?:-ai)?|free-llm|apisfreellm|apis-free-llm|inferway|uncensored(?:-ai)?|on-censored|notrack)$/i); return m ? { provider: alias(m[1]) } : null; }',
    r'module.exports = { selected, available, set, clear, orderFor, parse };'
]
(root / "src/provider_switch.js").write_text("\n".join(module_lines) + "\n", encoding="utf-8")
telegramp = root / "src" / "telegram.js"
telegram_source = telegramp.read_text(encoding="utf-8")
telegram_anchor = '  async handle(update) {'
telegram_callback = '''  async handle(update) {
    if (update && update.callback_query) {
      const callback = update.callback_query;
      try { await this.call("answerCallbackQuery", { callback_query_id: callback.id }); }
      catch (error) { console.error("[telegram] callback acknowledgement failed:", error.message); }
      if (!callback.message) return;
      return this.handle({
        message: {
          ...callback.message,
          from: callback.from || callback.message.from,
          text: String(callback.data || "").trim()
        }
      });
    }
'''
if telegram_anchor not in telegram_source:
    raise SystemExit("Telegram update handler anchor missing")
if "answerCallbackQuery" not in telegram_source:
    telegram_source = telegram_source.replace(telegram_anchor, telegram_callback, 1)
    telegramp.write_text(telegram_source, encoding="utf-8")

startp = root / "start.js"
s = startp.read_text(encoding="utf-8")
if 'require("./src/provider_switch")' not in s:
    s = s.replace('"use strict";', '"use strict";\nconst providerSwitch = require("./src/provider_switch");', 1)
a = s.find('  getAgentClient(agentName = "mills") {')
b = s.find("\n  async boot() {", a)
if a < 0 or b < 0: raise SystemExit("getAgentClient block missing")
m = s[a:b]
m = m.replace('const key = String(agentName || "mills").toLowerCase();', 'const agentKey = String(agentName || "mills").toLowerCase();\n    const selectedProvider = providerSwitch.selected(agentKey);\n    const key = agentKey + ":" + (selectedProvider || "default");')
m = m.replace('key === "favour"', 'agentKey === "favour"').replace('key === "mills"', 'agentKey === "mills"')
m = m.replace('if (agentKey === "favour" && config.env("FAVOUR_LOCAL_LLM", "true").toLowerCase() !== "false") {', 'if (agentKey === "favour" && !selectedProvider && config.env("FAVOUR_LOCAL_LLM", "true").toLowerCase() !== "false") {')
old = '''        const favourAuth = agentKey === "favour"
          ? new authModule.Auth({ ...process.env, AI_PROVIDER_ORDER: config.env("FAVOUR_AI_PROVIDER_ORDER", "gemini,openrouter,groq,deepseek,nvidia,mistral,cloudflare") })
          : this.auth;
        client = new Client(favourAuth);
'''
new = '''        const selectedAuth = selectedProvider
          ? new authModule.Auth({ ...process.env, AI_PROVIDER_ORDER: providerSwitch.orderFor(selectedProvider) })
          : agentKey === "favour"
            ? new authModule.Auth({ ...process.env, AI_PROVIDER_ORDER: config.env("FAVOUR_AI_PROVIDER_ORDER", "apisfreellm,gemini,openrouter,groq,deepseek,nvidia,mistral,cloudflare,notrack") })
            : this.auth;
        client = new Client(selectedAuth);
'''
if old not in m and "providerSwitch.orderFor(selectedProvider)" not in m: raise SystemExit("agent provider construction anchor missing")
m = m.replace(old, new, 1).replace('client.model = modelSwitch.current(this.auth.model);', 'if (!selectedProvider) client.model = modelSwitch.current(this.auth.model);')
m = m.replace('client.model = agentKey === "favour" ? favourAuth.model : modelSwitch.current(this.auth.model);', 'client.model = selectedProvider || agentKey === "favour" ? selectedAuth.model : modelSwitch.current(this.auth.model);')
s = s[:a] + m + s[b:]
hs = s.find("  async incomingTelegram(message) {")
he = s.find("\n  // Download Telegram media", hs)
if hs < 0 or he < 0: raise SystemExit("incomingTelegram handler missing")
h = s[hs:he]
anchor = '    let messageText = String(message.text || "").trim();'
if anchor not in h: raise SystemExit("Telegram command insertion anchor missing")
cmd = '''    const providerCommand = providerSwitch.parse(messageText);
    if (providerCommand) {
      if (!config.isAdmin(telegramUserId)) { await telegram.sendText(chatId, "Only the operator can change this agent's AI provider."); return; }
      if (providerCommand.provider === "status") {
        const current = providerSwitch.selected(botName) || "default";
        const options = providerSwitch.available().map(item => item.name + " (" + item.model + ")").join(", ");
        await telegram.sendText(chatId, (botName === "favour" ? "Favour" : "Mills") + " provider: " + current + "\\nAvailable: " + options + "\\nCommands: /provider free-ai, /provider notrack, /provider default"); return;
      }
      try {
        const chosen = providerCommand.provider === "default" ? providerSwitch.clear(botName) : providerSwitch.set(botName, providerCommand.provider);
        const label = chosen === "default" ? "the configured default" : chosen === "apisfreellm" ? "APIsFreeLLM (free-ai)" : chosen === "inferway" ? "Inferway uncensored rotation" : "NoTrack";
        await telegram.sendText(chatId, (botName === "favour" ? "Favour" : "Mills") + " switched to " + label + ". Your existing conversation history is preserved for the next turn.");
      } catch (error) { await telegram.sendText(chatId, "Provider switch not completed: " + String(error && error.message || error)); }
      return;
    }
'''
h = h.replace(anchor, anchor + "\n" + cmd, 1)
s = s[:hs] + h + s[he:]
startp.write_text(s, encoding="utf-8")

# Add provider controls to the same help text shown in the WhatsApp control panel.
controlp = root / "src" / "control.js"
control = controlp.read_text(encoding="utf-8")
help_anchor = "/help             this"
help_addition = "*AI mode*" + chr(10) + "/provider             open the model menu" + chr(10) + "/provider status      show the selected model" + chr(10) + "/provider default     restore default rotation" + chr(10) + "/provider uncensored  Inferway first, then default fallbacks" + chr(10) + chr(10)
if help_anchor not in control:
    raise SystemExit("WhatsApp help menu anchor missing")
if "/provider uncensored" not in control:
    control = control.replace(help_anchor, help_addition + help_anchor, 1)
    controlp.write_text(control, encoding="utf-8")

# WhatsApp provider routing and selected-client wiring.
wa_start = s.find("  async incomingWhatsApp(message) {")
wa_end = s.find("\n  async incomingTelegram(message) {", wa_start)
if wa_start < 0 or wa_end < 0:
    raise SystemExit("WhatsApp provider upgrade: incomingWhatsApp handler not found")
wa = s[wa_start:wa_end]
wa_anchor = '    // a command is answered here, not by the model'
wa_command = r'''
    const providerText = String(message.text || "").trim();
    const providerCommand = providerSwitch.parse(providerText);
    if (providerText === "/provider" || providerText === "/provider menu") {
      if (!config.isAdmin(userId)) {
        await this.reply(message.chatId, "Only the operator can change Mills' AI mode.");
        return;
      }
      const selected = providerSwitch.selected("mills");
      const client = this.getAgentClient("mills");
      const current = selected === "inferway" ? "Uncensored rotation" : selected === "apisfreellm" ? "Free AI only" : "Default rotation";
      const active = String(client.providerName || client.model || "configured provider");
      try {
        await this.wa.sock.sendMessage(message.chatId, {
          title: "Mills AI mode",
          text: "Current mode: " + current + "\nSelected primary provider: " + active + "\nChoose a mode below.",
          footer: "Mills · WhatsApp",
          buttonText: "Choose AI mode",
          sections: [{
            title: "Provider mode",
            rows: [
              { title: "Default rotation", rowId: "/provider default", description: "Free AI first, then configured fallbacks." },
              { title: "Uncensored rotation", rowId: "/provider uncensored", description: "Inferway first, then configured fallbacks." },
              { title: "Free AI only", rowId: "/provider free-ai", description: "Use the current free AI provider." },
              { title: "Show status", rowId: "/provider status", description: "Show the selected mode and active model." }
            ]
          }]
        });
      } catch (error) {
        log("WhatsApp provider menu failed:", error.message);
        await this.reply(message.chatId, "AI modes\n/provider default\n/provider uncensored\n/provider free-ai\n/provider status");
      }
      return;
    }
    if (providerCommand) {
      if (!config.isAdmin(userId)) {
        await this.reply(message.chatId, "Only the operator can change Mills' AI mode.");
        return;
      }
      if (providerCommand.provider === "status") {
        const selected = providerSwitch.selected("mills");
        const client = this.getAgentClient("mills");
        const mode = selected === "inferway" ? "Uncensored rotation" : selected === "apisfreellm" ? "Free AI only" : "Default rotation";
        const active = String(client.providerName || "Configured provider");
        const model = String(client.model || "model not reported");
        const available = providerSwitch.available().map((item) => item.name + " (" + item.model + ")").join("\n");
        await this.reply(message.chatId, "Mills AI status\nMode: " + mode + "\nSelected primary provider: " + active + "\nPrimary model: " + model + "\n\nAvailable providers:\n" + available);
        return;
      }
      try {
        const chosen = providerCommand.provider === "default" ? providerSwitch.clear("mills") : providerSwitch.set("mills", providerCommand.provider);
        const client = this.getAgentClient("mills");
        const mode = chosen === "default" ? "Default rotation" : chosen === "inferway" ? "Uncensored rotation" : "Free AI only";
        const active = String(client.providerName || client.model || "configured provider");
        const model = String(client.model || "model not reported");
        const detail = chosen === "inferway"
          ? "Inferway is first; the configured default providers remain available as fallbacks."
          : chosen === "default"
            ? "The configured default provider order is restored."
            : "APIsFreeLLM is selected for this agent.";
        await this.reply(message.chatId, "✅ Mills switched successfully.\nMode: " + mode + "\nActive provider: " + active + "\nPrimary model: " + model + "\n" + detail);
      } catch (error) {
        await this.reply(message.chatId, "❌ Provider switch failed. " + String(error && error.message || error));
      }
      return;
    }
'''
if wa_anchor not in wa:
    raise SystemExit("WhatsApp provider upgrade: command-dispatch anchor missing")
if "providerSwitch.parse(providerText)" not in wa:
    wa = wa.replace(wa_anchor, wa_command + "\n" + wa_anchor, 1)
wa = wa.replace("      this.getClient(),\n      this.allowed\n", '      this.getAgentClient("mills"),\n      this.allowed\n', 1)
wa = wa.replace("new Agent(this.getClient(), userId, {", 'new Agent(this.getAgentClient("mills"), userId, {', 1)
if 'new Agent(this.getAgentClient("mills"), userId, {' not in wa:
    raise SystemExit("WhatsApp provider upgrade: Agent client was not switched to selected provider")
if "progress: async (stage)" not in wa:
    wa = wa.replace(
        "          takeSteer: () => this.takeSteer(userId),",
        '          takeSteer: () => this.takeSteer(userId),\n          progress: async (stage) => { const value = String(stage || "").trim(); if (value) await this.reply(message.chatId, value); },',
        1
    )
s = s[:wa_start] + wa + s[wa_end:]
startp.write_text(s, encoding="utf-8")

# Normalize Baileys list and button selections to the ordinary message text path.
wap = root / "src" / "whatsapp.js"
was = wap.read_text(encoding="utf-8")
old_text = '''    const text =
      inner.conversation ||
      inner.extendedTextMessage?.text ||
      inner.imageMessage?.caption ||
      inner.videoMessage?.caption ||
      inner.documentMessage?.caption ||
      "";
'''
new_text = '''    const text =
      inner.conversation ||
      inner.extendedTextMessage?.text ||
      inner.buttonsResponseMessage?.selectedButtonId ||
      inner.listResponseMessage?.singleSelectReply?.selectedRowId ||
      inner.templateButtonReplyMessage?.selectedId ||
      inner.imageMessage?.caption ||
      inner.videoMessage?.caption ||
      inner.documentMessage?.caption ||
      "";
'''
if old_text in was:
    was = was.replace(old_text, new_text, 1)
elif "listResponseMessage?.singleSelectReply?.selectedRowId" not in was:
    raise SystemExit("WhatsApp provider upgrade: interactive response parser anchor missing")
wap.write_text(was, encoding="utf-8")

# This tool manual is always appended after the persona, including custom prompts.
manualp = root / "prompts" / "tool_manual.txt"
manual = manualp.read_text(encoding="utf-8")
if "## Required multi-step execution protocol" not in manual:
    fence = chr(96) * 3
    manual += "\n\n---\n\n## Required multi-step execution protocol\n\n"
    manual += "The operator expects completed work, not a description of the first action. A tool result is an intermediate checkpoint, not the end of the task.\n\n"
    manual += "1. Read the relevant tool section and use only its registered tool name and documented arguments.\n"
    manual += "2. For a tool call, output exactly one fenced tool_call block and nothing outside it. Example:\n\n"
    manual += fence + "tool_call\n" + '{"name":"browser","arguments":{"action":"goto","url":"https://www.youtube.com"}}' + "\n" + fence + "\n\n"
    manual += "3. Wait for the tool result. Read it carefully. Never report success from the request alone.\n"
    manual += "4. Compare the result with the original goal. If another action is needed, call the next tool. Continue until the requested outcome is achieved and verified, or a real blocker requires the operator.\n"
    manual += "5. For browser automation, do not stop after goto. Inspect the page using content or screenshot; locate the requested control; use click, type/fill, press, wait, or flow; inspect again; verify the intended page, channel, item, or state.\n"
    manual += "6. Prefer one browser flow call for a known sequence of independent steps. If a step depends on the previous result, use a separate call and inspect that result first.\n"
    manual += "7. Do not send a final answer such as opened the site when the user asked for a specific channel or item. Complete the remaining steps.\n"
    manual += "8. Never invent clicks, page contents, submitted forms, or completion. On an error, use the error to choose a repair or fallback and retry within the turn budget.\n"
    manual += "9. Do not repeat an action with an uncertain outcome until you inspect current state, to avoid duplicate side effects.\n"
    manual += "10. Send concise verified progress updates; the final reply must state the actual completed result and any remaining blocker.\n\n"
    manual += "### Tool-call compatibility\n\n"
    manual += "- Preferred format is the exact fenced tool_call JSON block shown above.\n"
    manual += "- Do not put JSON in prose, add comments or trailing commas, or invent tool names or argument keys.\n"
    manual += "- If the provider emits native function calls, DSML function/parameter tags, or a bare JSON tool object, convert that exact call to the registered tool-call shape; do not silently answer in prose.\n"
    manual += "- If a tool call is malformed, repair the syntax and retry the original action. Never claim the tool ran when parsing or execution failed.\n"
    manualp.write_text(manual, encoding="utf-8")

if "providerSwitch.parse(providerText)" not in s:
    raise SystemExit("WhatsApp provider command route was not installed")
if "listResponseMessage?.singleSelectReply?.selectedRowId" not in was:
    raise SystemExit("WhatsApp list callback parsing was not installed")
if "## Required multi-step execution protocol" not in manual:
    raise SystemExit("multi-step tool execution instructions were not installed")
print("WHATSAPP_PROVIDER_AND_TOOL_LOOP_OK: WhatsApp command routing, selected client, interactive list callbacks, progress, and mandatory multi-step tool protocol.")

promptp = root / "prompts/system_prompt.txt"
if promptp.exists():
    q = promptp.read_text(encoding="utf-8")
    if "## AI provider switching" not in q:
        q += '\n\n## AI provider switching\nUse `/provider free-ai` only when the operator explicitly requests free-only mode, `/provider notrack` to put Inferway first while keeping configured default providers as fallbacks, `/provider default` to restore the configured default rotation, and `/provider status` to inspect availability. Switching preserves this agent conversation history and identity. Never claim a provider is active unless the selection and key are configured.\n'
        promptp.write_text(q, encoding="utf-8")
if "providerSwitch.parse(messageText)" not in s or "providerSwitch.orderFor(selectedProvider)" not in s: raise SystemExit("provider switch routing incomplete")
print("AGENT_PROVIDER_SWITCH_OK: independent Mills/Favour provider selection with preserved transcripts.")


# Temporary source-level WhatsApp route inspection: print actual inbound handlers
# so the provider command can be attached to the real WhatsApp path.
for rel in ["start.js", "src/whatsapp.js"]:
    p = root / rel
    if not p.exists():
        continue
    source = p.read_text(encoding="utf-8")
    lines = source.splitlines()
    hits = []
    for i, line in enumerate(lines):
        if re.search(r"messages\\.upsert|messages\\.update|onMessage|onMessages|incomingWhatsApp|whatsapp.*message|message.*whatsapp|handleMessage", line, re.I):
            hits.append({"line": i + 1, "excerpt": "\\n".join(lines[max(0, i - 5):min(len(lines), i + 10)])})
    print("WHATSAPP_ROUTE_INSPECTION " + rel + " " + json.dumps(hits[:30]))




# Make empty scrape results actionable: include HTTP status and tell the agent
# when the page is likely JS-rendered instead of passing back an opaque "(empty)".
netp = root / "src" / "net_tools.js"
net = netp.read_text(encoding="utf-8")
old_fetch = '''  const raw = await run("curl", [...curlArgs({ headers: args.headers, ua: args.ua }), url], { cwd: base, timeout: args.timeout || HTTP_TIMEOUT });
  if (/^error:/.test(raw)) return raw;'''
new_fetch = '''  const fetched = await run("curl", [...curlArgs({ headers: args.headers, ua: args.ua }), "-w", "\\n__MILLS_HTTP_META__%{http_code}|%{size_download}|%{content_type}", url], { cwd: base, timeout: args.timeout || HTTP_TIMEOUT });
  if (/^error:/.test(fetched)) return fetched;
  const metaMarker = "\\\\n__MILLS_HTTP_META__";
  const metaAt = fetched.lastIndexOf(metaMarker);
  const meta = metaAt >= 0 ? fetched.slice(metaAt + metaMarker.length).trim() : "";
  const raw = metaAt >= 0 ? fetched.slice(0, metaAt) : fetched;
  const [statusText = "unknown", byteText = "unknown", contentType = "unknown"] = meta.split("|");
  const status = Number(statusText) || 0;
  if (status >= 400) return "scrape error: HTTP " + status + " from " + url + " (content-type: " + contentType + "). Try another directory/search source.";
  if (!raw.trim()) return "scrape warning: empty response body from " + url + " (HTTP " + statusText + ", " + byteText + " bytes, " + contentType + "). Try the registered browser tool or another source; do not invent results.";'''
if old_fetch in net:
    net = net.replace(old_fetch, new_fetch, 1)
elif "const metaMarker = " not in net:
    raise SystemExit("Scrape HTTP fetch anchor missing")
old_result = '      resolve(clip(stdout || "(empty)"));'
new_result = '''      const extracted = String(stdout || "").trim();
      if (!extracted || extracted === "(empty)") return resolve("scrape warning: HTTP " + statusText + ", " + byteText + " bytes (" + contentType + "), but no visible text or links were extractable from " + url + ". The page may be JavaScript-rendered or block basic fetching. Try the registered browser tool, inspect the page, and report only verified results.");
      resolve(clip(extracted + "\\\\n\\\\n[HTTP " + statusText + " | " + byteText + " bytes | " + contentType + "]"));'''
if old_result in net:
    net = net.replace(old_result, new_result, 1)
elif "no visible text or links were extractable" not in net:
    raise SystemExit("Scrape empty-result anchor missing")
netp.write_text(net, encoding="utf-8")
if "no visible text or links were extractable" not in net:
    raise SystemExit("Scrape diagnostics patch was not applied")
print("SCRAPE_DIAGNOSTICS_OK")

# Telegram slash commands are dispatched by Control.handle -> start.command(),
# not by incomingTelegram(), which only receives ordinary chat messages.
startp = root / "start.js"
s = startp.read_text(encoding="utf-8")
command_anchor = '''      case "/help":
        await this.control.notify(HELP);
        return;

      case "/addsudo": {'''
provider_case = '''      case "/help":
        await this.control.notify(HELP);
        return;

      case "/provider": {
        const parsed = providerSwitch.parse("/provider " + String(arg || "").trim());
        const botName = "mills";
        const current = providerSwitch.selected(botName) || "default";
        if (!String(arg || "").trim()) {
          await this.control.send("Mills AI mode\\\\nCurrent: " + current + "\\\\nChoose a provider mode:", {
            reply_markup: { inline_keyboard: [
              [{ text: "⚙️ Default rotation", callback_data: "provider:default" }],
              [{ text: "🧩 Uncensored (Inferway first)", callback_data: "provider:inferway" }],
              [{ text: "🆓 Free AI only", callback_data: "provider:apisfreellm" }],
              [{ text: "ℹ️ Status", callback_data: "provider:status" }]
            ] }
          });
          return;
        }
        if (!parsed) {
          await this.control.notify("Usage: /provider status | /provider default | /provider uncensored | /provider free-ai");
          return;
        }
        if (parsed.provider === "status") {
          const client = this.getAgentClient(botName);
          const options = providerSwitch.available().map((item) => item.name + " (" + item.model + ")").join("\\\\n");
          const mode = current === "inferway" ? "Uncensored rotation" : current === "apisfreellm" ? "Free AI only" : "Default rotation";
          await this.control.notify("Mills AI provider status\\\\nMode: " + mode + "\\\\nActive provider: " + String(client.providerName || "not reported") + "\\\\nModel: " + String(client.model || "not reported") + "\\\\n\\\\nAvailable providers:\\\\n" + options);
          return;
        }
        try {
          const chosen = parsed.provider === "default" ? providerSwitch.clear(botName) : providerSwitch.set(botName, parsed.provider);
          const client = this.getAgentClient(botName);
          const mode = chosen === "default" ? "Default rotation" : chosen === "inferway" ? "Uncensored rotation (Inferway first)" : "Free AI only";
          await this.control.notify("✅ Mills provider updated\\\\nMode: " + mode + "\\\\nActive provider: " + String(client.providerName || "not reported") + "\\\\nModel: " + String(client.model || "not reported"));
        } catch (error) {
          await this.control.notify("❌ Provider switch failed: " + String(error && error.message || error));
        }
        return;
      }

      case "/addsudo": {'''
if command_anchor not in s:
    raise SystemExit("Telegram command dispatcher anchor missing")
if 'case "/provider":' not in s:
    s = s.replace(command_anchor, provider_case, 1)

provider_callback = '''    if (data.startsWith("provider:")) {
      const choice = data.slice("provider:".length);
      const newline = String.fromCharCode(10);
      if (!config.isAdmin(userId)) {
        await telegram.sendText(chatId, "Only the operator can change the AI provider.");
        return;
      }
      const agentName = String(botName || "mills").toLowerCase();
      if (choice === "status") {
        const selected = providerSwitch.selected(agentName) || "default";
        const client = this.getAgentClient(agentName);
        const available = providerSwitch.available().map((item) => item.name + " (" + item.model + ")").join(newline);
        const mode = selected === "inferway" ? "Uncensored rotation" : selected === "apisfreellm" ? "Free AI only" : "Default rotation";
        await telegram.sendText(chatId, "AI provider status" + newline + "Mode: " + mode + newline + "Active provider: " + String(client.providerName || "not reported") + newline + "Model: " + String(client.model || "not reported") + newline + newline + "Available:" + newline + available);
        return;
      }
      try {
        const chosen = choice === "default" ? providerSwitch.clear(agentName) : providerSwitch.set(agentName, choice);
        const client = this.getAgentClient(agentName);
        const mode = chosen === "default" ? "Default rotation restored" : chosen === "inferway" ? "Uncensored rotation enabled; Inferway is first, with configured fallbacks" : "Free AI only enabled";
        await telegram.sendText(chatId, "✅ " + mode + newline + "Active provider: " + String(client.providerName || "not reported") + newline + "Model: " + String(client.model || "not reported"));
      } catch (error) {
        await telegram.sendText(chatId, "❌ Provider switch failed: " + String(error && error.message || error));
      }
      return;
    }
'''
if 'data.startsWith("provider:")' not in s:
    callback_method = re.search(r"async incomingTelegramCallback\(botName, query\)\s*\{", s)
    if not callback_method:
        raise SystemExit("Telegram callback dispatcher method missing")
    data_anchor = 'const data = String(query && query.data || "");'
    data_index = s.find(data_anchor, callback_method.end())
    if data_index < 0:
        raise SystemExit("Telegram callback data declaration missing")
    insert_at = data_index + len(data_anchor)
    s = s[:insert_at] + "\n" + provider_callback + s[insert_at:]
if 'data.startsWith("provider:")' not in s:
    s = s.replace(callback_anchor, callback_case, 1)
startp.write_text(s, encoding="utf-8")

# Make the control panel identify the correct platform.
controlp = root / "src" / "control.js"
control = controlp.read_text(encoding="utf-8")
control = control.replace("*Mills · WhatsApp*", "*Mills · Telegram*").replace("I run on WhatsApp. This chat is the control panel.", "I run on Telegram. This chat is the control panel. WhatsApp linking is managed here.")
controlp.write_text(control, encoding="utf-8")

# Add strict task-fidelity and evidence rules so the model cannot invent a motive or fake tool results.
promptp = root / "prompts" / "system_prompt.txt"
if promptp.exists():
    prompt = promptp.read_text(encoding="utf-8")
    if "## Task fidelity and tool evidence" not in prompt:
        prompt += "\\n\\n## Task fidelity and tool evidence\\nFollow the user's stated objective. Never invent a criminal, deceptive, or otherwise harmful motive that the user did not state, and never turn an ordinary business-research request into a scam, impersonation, forged-document, or fraud workflow. Do not propose such a workflow. Use only tools present in the actual registered tool manual; never claim an unregistered tool exists. A tool result marked empty, no output, warning, error, or failed is not a successful result. Inspect its status and diagnostics, try a suitable registered fallback (for example browser after an empty static scrape), and report only evidence actually returned. Never fabricate business names, emails, links, screenshots, or completion.\\n"
        promptp.write_text(prompt, encoding="utf-8")

if 'case "/provider":' not in s or 'data.startsWith("provider:")' not in s:
    raise SystemExit("Telegram provider command/callback wiring failed")
if "*Mills · Telegram*" not in control:
    raise SystemExit("Telegram control-panel label did not update")
if "## Task fidelity and tool evidence" not in prompt:
    raise SystemExit("Task fidelity prompt rules missing")
print("TELEGRAM_PROVIDER_CONTROL_AND_TASK_FIDELITY_OK")
