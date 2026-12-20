#!/usr/bin/env python3
from pathlib import Path
import sys

root = Path(sys.argv[1]).resolve()

# Preserve OpenAI-compatible native function calls instead of discarding them.
p = root / "src/client.js"
s = p.read_text(encoding="utf-8")
old = '''          const choice = data.choices && data.choices[0];
          const text = choice && choice.message && choice.message.content;
          if (typeof text !== "string") throw new ApiError("BAD", "request failed: empty response from DeepSeek");
          return text;'''
new = '''          const choice = data.choices && data.choices[0];
          const message = (choice && choice.message) || {};
          const text = typeof message.content === "string" ? message.content :
            Array.isArray(message.content) ? message.content.map((part) => typeof part === "string" ? part : String(part && part.text || "")).join("\\\\n") : "";
          const nativeCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
          const legacyCalls = message.function_call ? [{ function: message.function_call }] : [];
          const calls = nativeCalls.concat(legacyCalls).map((item) => {
            const fn = item && (item.function || item);
            if (!fn || typeof fn.name !== "string") return "";
            let args = fn.arguments ?? fn.parameters ?? {};
            if (typeof args === "string") { try { args = JSON.parse(args); } catch { return ""; } }
            if (!args || typeof args !== "object" || Array.isArray(args)) return "";
            const fence = String.fromCharCode(96).repeat(3);
            return fence + "tool_call\\\\n" + JSON.stringify({ name: fn.name, arguments: args }) + "\\\\n" + fence;
          }).filter(Boolean);
          if (calls.length) return [text, ...calls].filter(Boolean).join("\\\\n\\\\n");
          if (!text.trim()) throw new ApiError("BAD", "request failed: provider returned an empty response with no usable tool call");
          return text;'''
if old not in s: raise SystemExit("tool-call adapter: client response anchor missing")
p.write_text(s.replace(old, new, 1), encoding="utf-8")

# Parse DSML calls and reject malformed JSON rather than executing empty arguments.
p = root / "src/toolcalls.js"
s = p.read_text(encoding="utf-8")
s = s.replace("let args = obj.arguments ?? obj.args ?? obj.parameters ?? obj.function?.arguments;", "let args = obj.arguments ?? obj.args ?? obj.parameters ?? obj.input ?? obj.function?.arguments ?? obj.function?.parameters;", 1)
s = s.replace("} catch {\\n      args = {};\\n    }", "} catch {\\n      return null;\\n    }", 1)
anchor = '''  const body = normaliseDsml(text);
  const calls = [];'''
insert = '''  const body = normaliseDsml(text);
  const calls = [];
  const dsml = /<function\\\\s*=\\\\s*([a-z0-9_.-]+)\\\\s*>([\\\\s\\\\S]*?)<\\\\/function\\\\s*>/gi;
  let fm;
  while ((fm = dsml.exec(body)) !== null) {
    const args = {};
    const params = /<parameter\\\\s*=\\\\s*([a-z0-9_.-]+)\\\\s*>([\\\\s\\\\S]*?)<\\\\/parameter\\\\s*>/gi;
    let pm;
    while ((pm = params.exec(fm[2])) !== null) {
      const raw = pm[2].trim();
      try { args[pm[1]] = JSON.parse(raw); } catch { args[pm[1]] = raw; }
    }
    const call = fromObject({ name: fm[1], arguments: args });
    if (call) calls.push(call);
  }'''
if anchor not in s: raise SystemExit("tool-call DSML insertion anchor missing")
s = s.replace(anchor, insert, 1)
s = s.replace('if (low.includes("tool_call") || low.includes("dsml")) return true;', 'if (low.includes("tool_call") || low.includes("dsml") || /<\\\\s*function\\\\s*=/i.test(text)) return true;', 1)
p.write_text(s, encoding="utf-8")

# Keep the agent alive across tool errors and expose actual step checkpoints.
p = root / "src/agent.js"
s = p.read_text(encoding="utf-8")
s = s.replace("const MAX_REPAIRS = 2;", "const MAX_REPAIRS = 4;", 1)
s = s.replace("    this.out = opts.out || (() => {});", "    this.out = opts.out || (() => {});\\n    this.progress = typeof opts.progress === \\"function\\" ? opts.progress : null;", 1)
s = s.replace("const rounds = config.maxRounds(this.userId);", "const rounds = config.maxRounds(this.userId) * (config.isAdmin(this.userId) ? 2 : 1);", 1)
old = '''      for (const call of calls) {
        const output = await tools.run(this.userId, call);
        const trimmed = String(output).slice(0, config.TOOL_RESULT_CAP);
        this.state.history.push({ role: "tool", content: trimmed });
        results.push([call.name, trimmed]);
        if (call.name === "send_file") files.push(output);'''
new = '''      for (const call of calls) {
        let output;
        let failed = false;
        try { output = await tools.run(this.userId, call); }
        catch (error) {
          failed = true;
          output = "TOOL_EXECUTION_ERROR: " + String(error && error.message || error) + "\\\\nInspect this error, choose a safe recovery or fallback, and continue the original task.";
        }
        const trimmed = String(output ?? "").slice(0, config.TOOL_RESULT_CAP);
        this.state.history.push({ role: "tool", content: trimmed });
        results.push([call.name, trimmed]);
        if (call.name === "send_file" && !failed) files.push(output);
        if (this.progress) {
          const preview = trimmed.replace(/\\\\s+/g, " ").slice(0, 200);
          const isError = failed || /^(?:error:|failed:|tool_execution_error:)/i.test(trimmed);
          try { await this.progress((isError ? "⚠️ " : "✅ ") + call.name + ": " + preview + (isError ? " — recovering." : " — continuing the task.")); } catch {}
        }'''
if old not in s: raise SystemExit("agent tool execution anchor missing")
s = s.replace(old, new, 1)
p.write_text(s, encoding="utf-8")

# Accept WhatsApp list/button/native-flow callback replies as command text.
p = root / "src/whatsapp.js"
s = p.read_text(encoding="utf-8")
old = '''    const text =
      inner.conversation ||
      inner.extendedTextMessage?.text ||
      inner.imageMessage?.caption ||
      inner.videoMessage?.caption ||
      inner.documentMessage?.caption ||
      "";'''
new = '''    let nativeChoice = "";
    const nativeFlow = inner.interactiveResponseMessage?.nativeFlowResponseMessage;
    if (nativeFlow && nativeFlow.paramsJson) {
      try { const params = JSON.parse(nativeFlow.paramsJson); nativeChoice = String(params.id || params.selectedId || params.rowId || ""); } catch {}
    }
    const text =
      inner.conversation ||
      inner.extendedTextMessage?.text ||
      inner.buttonsResponseMessage?.selectedButtonId ||
      inner.listResponseMessage?.singleSelectReply?.selectedRowId ||
      inner.templateButtonReplyMessage?.selectedId ||
      nativeChoice ||
      inner.imageMessage?.caption ||
      inner.videoMessage?.caption ||
      inner.documentMessage?.caption ||
      "";'''
if old in s: s = s.replace(old, new, 1)
elif "nativeFlowResponseMessage" not in s: raise SystemExit("WhatsApp callback parsing anchor missing")
p.write_text(s, encoding="utf-8")

# Explicitly tell both personas to continue until the requested end state is verified.
p = root / "prompts/tool_manual.txt"
s = p.read_text(encoding="utf-8")
if "## Mandatory multi-step execution" not in s:
    s += '''

---

## Mandatory multi-step execution

A tool result is an intermediate checkpoint, not task completion. Keep the user's requested end state active until it is achieved and verified.

- Emit an actual tool call using an exact registered tool name and its documented argument schema. Never invent tools or arguments.
- Read every tool result and decide the next action from the returned state.
- Continue automatically through all required steps. Do not stop after opening an app, visiting a page, or completing only the first action.
- For browser tasks, navigate, inspect, search, click or type, wait, inspect again, and verify the requested target. For a channel search, actually find and open the channel.
- If a tool fails, use the error to correct the call or select a documented fallback. Before retrying a side effect, inspect state to avoid duplicates.
- Report concise progress after meaningful steps. Distinguish attempted, completed, and verified actions.
- Never claim success without a confirming tool result. If blocked, report the exact blocker and what remains.
- Continue within the automatic turn budget; never ask the user to type continue merely because one tool call completed.
- Accept fenced JSON tool_call blocks, OpenAI native tool_calls, legacy function_call, and DSML function/parameter blocks. Preserve the exact tool name and parsed arguments. Repair malformed calls rather than silently skipping tools.
'''
    p.write_text(s, encoding="utf-8")

print("WHATSAPP_TOOLING_UPGRADE_OK")
