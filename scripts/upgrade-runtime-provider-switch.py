#!/usr/bin/env python3
from pathlib import Path
import sys
import re
import json
root = Path(sys.argv[1]).resolve()
module_lines = [
r'"use strict";',
r'const fs = require("fs");'
r'const path = require("path");'
r'const config = require("./config");'
r'const { Auth } = require("./auth");'
r'const DEFAULT_ORDER = "apisfreellm,inferway,gemini,deepseek,openrouter,groq,nvidia,mistral,cloudflare,notrack";'
r'function file() { return path.join(config.DATA_DIR, "agent-provider-selections.json"); }'
r'function read() { try { return JSON.parse(fs.readFileSync(file(), "utf8")); } catch { return {}; } }'
r'function alias(v) { const x = String(v || "").trim().toLowerCase().replace(/[_\s]+/g, "-"); if (["free", "free-ai", "free-llm", "apisfreellm", "apis-free-llm"].includes(x)) return "apisfreellm"; if (["uncensored", "uncensored-ai", "inferway", "inferway-uncensored", "qwen4"].includes(x)) return "inferway"; if (["notrack", "notrack-uncensored"].includes(x)) return "notrack"; if (["default", "auto", "automatic", "reset", "normal"].includes(x)) return "default"; return x; }'
r'function selected(agent) { return alias(read()[String(agent || "mills").toLowerCase()]) || ""; }'
r'function available() { return new Auth({ ...process.env, AI_PROVIDER_ORDER: DEFAULT_ORDER }).providers.map(p => ({ id: p.providerName === "APIsFreeLLM" ? "apisfreellm" : p.providerName === "NoTrack Uncensored" ? "notrack" : p.providerName === "Inferway Uncensored" ? "inferway" : p.providerName.toLowerCase().replace(/[^a-z0-9]+/g, ""), name: p.providerName, model: p.model })); }'
r'function clear(agent) { const d = read(); delete d[String(agent || "mills").toLowerCase()]; fs.mkdirSync(config.DATA_DIR, { recursive: true }); fs.writeFileSync(file(), JSON.stringify(d, null, 2) + "\n", { mode: 0o600 }); return "default"; }'
r'function set(agent, provider) { const n = alias(provider); if (n === "default") return clear(agent); if (!new Auth({ ...process.env, AI_PROVIDER_ORDER: n }).providers.length) { if (n === "notrack") throw new Error("NoTrack is not configured. Add NOTRACK_API_KEY as a private GitHub Actions secret, then restart the agents."); if (n === "inferway") throw new Error("Inferway is not configured. Add INFERWAY_API_KEY as a private GitHub Actions secret, then restart the agents."); throw new Error("Provider is not configured: " + n); } const d = read(); d[String(agent || "mills").toLowerCase()] = n; fs.mkdirSync(config.DATA_DIR, { recursive: true }); fs.writeFileSync(file(), JSON.stringify(d, null, 2) + "\n", { mode: 0o600 }); return n; }'
r'function orderFor(provider) { const n = alias(provider); const rest = String(process.env.AI_PROVIDER_ORDER || DEFAULT_ORDER).split(/[ ,\t\n]+/).map(x => x.toLowerCase()).filter(x => x && x !== n); return [n, ...rest].join(","); }'
r'function parse(t) { const v = String(t || "").trim(); if (/^(?:\/provider|\/ai|provider|switch(?:\s+to)?|use)\s+(?:the\s+)?(?:default|auto|automatic|reset|normal)$/i.test(v)) return { provider: "default" }; if (/^(?:\/provider|\/ai|provider|switch(?:\s+to)?|use)\s+(?:the\s+)?(?:status|list)$/i.test(v)) return { provider: "status" }; const m = v.match(/^(?:\/provider|\/ai|provider|switch(?:\s+to)?|use)\s+(?:the\s+)?(free(?:-ai)?|free-llm|apisfreellm|apis-free-llm|notrack|inferway|qwen4|uncensored(?:-ai)?)$/i); return m ? { provider: alias(m[1]) } : null; }'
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
            ? new authModule.Auth({ ...process.env, AI_PROVIDER_ORDER: config.env("FAVOUR_AI_PROVIDER_ORDER", "apisfreellm,inferway,gemini,openrouter,groq,deepseek,nvidia,mistral,cloudflare,notrack") })
            : this.auth;
        client = new Client(selectedAuth);
'''
if old not in m and "providerSwitch.orderFor(selectedProvider)" not in m: raise SystemExit("agent provider construction anchor missing")
m = m.replace(old, new, 1).replace('client.model = modelSwitch.current(this.auth.model);', 'if (!selectedProvider) client.model = modelSwitch.current(this.auth.model);')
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
        await telegram.sendText(chatId, (botName === "favour" ? "Favour" : "Mills") + " provider: " + current + "\\nAvailable: " + options + "\\nCommands: /provider free-ai, /provider uncensored, /provider default"); return;
      }
      try {
        const chosen = providerCommand.provider === "default" ? providerSwitch.clear(botName) : providerSwitch.set(botName, providerCommand.provider);
        const label = chosen === "default" ? "the configured default" : chosen === "apisfreellm" ? "APIsFreeLLM (free-ai)" : "NoTrack Uncensored";
        await telegram.sendText(chatId, (botName === "favour" ? "Favour" : "Mills") + " switched to " + label + ". Your existing conversation history is preserved for the next turn.");
      } catch (error) { await telegram.sendText(chatId, "Provider switch not completed: " + String(error && error.message || error)); }
      return;
    }
'''
h = h.replace(anchor, anchor + "\n" + cmd, 1)
s = s[:hs] + h + s[he:]
startp.write_text(s, encoding="utf-8")
promptp = root / "prompts/system_prompt.txt"
if promptp.exists():
    q = promptp.read_text(encoding="utf-8")
    if "## AI provider switching" not in q:
        q += '\n\n## AI provider switching\nUse `/provider free-ai` for the free keyless provider, `/provider notrack` for NoTrack when its private key is configured, `/provider default` to restore the normal brain, and `/provider status` to inspect availability. Switching preserves this agent conversation history and identity. Never claim NoTrack is active without its configured key.\n'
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


# Final prompt assembly: run after all other runtime patches so skill context
# cannot be overwritten by a later provider/task prompt update.
skill_root = root / "skills"
if not (skill_root / "INDEX.md").is_file():
    skill_root = Path(__file__).resolve().parent.parent / "skills"
index_path = skill_root / "INDEX.md"
prompt_path = root / "prompts" / "system_prompt.txt"
if not index_path.is_file():
    raise SystemExit("FAIL: reusable skill index unavailable to runtime prompt assembly")
if not prompt_path.is_file():
    raise SystemExit("FAIL: primary agent system prompt unavailable")
skill_files = sorted(skill_root.glob("*/SKILL.md")) + sorted(skill_root.glob("*/references/*.md"))
parts = [
    "## Installed skill catalogue (loaded at startup)",
    index_path.read_text(encoding="utf-8"),
    "## Full installed skill instructions and references",
]
for skill_file in skill_files:
    parts.append("\\n### " + str(skill_file.relative_to(skill_root)) + "\\n" + skill_file.read_text(encoding="utf-8"))
prompt = prompt_path.read_text(encoding="utf-8")
marker = "## Installed skill catalogue (loaded at startup)"
if marker not in prompt:
    prompt = prompt.rstrip() + "\\n\\n" + "\\n\\n".join(parts) + "\\n"
intent_heading = "## interpret shorthand, preserve state, and execute"
if intent_heading not in prompt:
    prompt += """

## interpret shorthand, preserve state, and execute
Interpret compressed setup requests using the conversation context. Preserve the existing browser profile, bookmarks, saved passwords, cookies, history and downloads. "Without using mobile data" means avoiding mobile-network usage; it does not mean deleting browser data. When the operator asks to proceed without using mobile data, preserve the existing browser profile without losing saved browser data. Never clear or reset browser data unless the operator explicitly requests that exact action. If the phrase is ambiguous, ask one concise clarification before a network-dependent or destructive step.
"""
prompt_path.write_text(prompt.rstrip() + "\\n", encoding="utf-8")
print("SKILL_PROMPT_INJECTION_OK: " + str(len(skill_files)) + " skill and reference files loaded.")
