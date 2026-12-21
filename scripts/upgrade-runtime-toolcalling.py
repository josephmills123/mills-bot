#!/usr/bin/env python3
from pathlib import Path
import sys
import re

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
            Array.isArray(message.content) ? message.content.map((part) => typeof part === "string" ? part : String(part && part.text || "")).join("\\n") : "";
          const nativeCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
          const legacyCalls = message.function_call ? [{ function: message.function_call }] : [];
          const calls = nativeCalls.concat(legacyCalls).map((item) => {
            const fn = item && (item.function || item);
            if (!fn || typeof fn.name !== "string") return "";
            let args = fn.arguments ?? fn.parameters ?? {};
            if (typeof args === "string") { try { args = JSON.parse(args); } catch { return ""; } }
            if (!args || typeof args !== "object" || Array.isArray(args)) return "";
            const fence = String.fromCharCode(96).repeat(3);
            return fence + "tool_call\\n" + JSON.stringify({ name: fn.name, arguments: args }) + "\\n" + fence;
          }).filter(Boolean);
          if (calls.length) return [text, ...calls].filter(Boolean).join("\\n\\n");
          if (!text.trim()) throw new ApiError("BAD", "request failed: provider returned an empty response with no usable tool call");
          return text;'''
if old in s:
    s = s.replace(old, new, 1)
elif "const text = normaliseCompletion(data);" not in s:
    raise SystemExit("tool-call adapter: client response anchor missing and normaliseCompletion adapter is absent")
p.write_text(s, encoding="utf-8")

# Keep tool argument aliases and make malformed DSML enter the repair path.
p = root / "src/toolcalls.js"
s = p.read_text(encoding="utf-8")
s = s.replace(
    "let args = obj.arguments ?? obj.args ?? obj.parameters ?? obj.function?.arguments;",
    "let args = obj.arguments ?? obj.args ?? obj.parameters ?? obj.input ?? obj.function?.arguments ?? obj.function?.parameters;",
    1
)
s = s.replace(
    'if (low.includes("tool_call") || low.includes("dsml")) return true;',
    'if (low.includes("tool_call") || low.includes("dsml") || /<\\s*function\\s*=/i.test(text)) return true;',
    1
)
p.write_text(s, encoding="utf-8")

# Keep the agent alive across tool errors and expose real checkpoints.
p = root / "src/agent.js"
s = p.read_text(encoding="utf-8")
s = s.replace("const MAX_REPAIRS = 1;", "const MAX_REPAIRS = 4;", 1)
s = s.replace("const MAX_REPAIRS = 2;", "const MAX_REPAIRS = 4;", 1)
s = s.replace("const rounds = config.maxRounds(this.userId);", "const rounds = config.maxRounds(this.userId) * (config.isAdmin(this.userId) ? 2 : 1);", 1)
s = s.replace("const maxRepairs = 1;", "const maxRepairs = config.isAdmin(this.userId) ? 4 : 2;", 1)
s = s.replace("repairs < MAX_REPAIRS", "repairs < maxRepairs")
s = s.replace("repairs >= MAX_REPAIRS", "repairs >= maxRepairs")

if 'if (!calls.length && !String(reply || "").trim()' not in s:
    anchor = "      let calls = toolcalls.parse(reply);"
    recovery = """      let calls = toolcalls.parse(reply);

      if (!calls.length && !String(reply || "").trim() && repairs < maxRepairs) {
        repairs += 1;
        pending = toolcalls.NUDGE_PROMPT;
        this.save();
        continue;
      }"""
    if anchor not in s: raise SystemExit("Agent empty-response recovery anchor missing")
    s = s.replace(anchor, recovery, 1)

loop = "      for (const call of calls) {"
if "this.toolFailureCounts" not in s:
    s = s.replace(loop, """      if (!this.toolFailureCounts) this.toolFailureCounts = new Map();
      if (!this.toolActionFailureCounts) this.toolActionFailureCounts = new Map();
      for (const call of calls) {""", 1)

if loop not in s: raise SystemExit("Agent tool-call loop anchor missing")
if "let toolExecutionFailed = false;" not in s:
    s = s.replace(loop, loop + chr(10) + "        let toolExecutionFailed = false;", 1)

pattern = r'output\s*=\s*await\s+tools\.run\([\s\S]*?\);'
replacement = """const toolFailureKey = String(call.name) + ":" + JSON.stringify(call.arguments || {});
            const toolActionKey = String(call.name) + ":" + String(call.arguments && call.arguments.action || "");
            const sameCallFailures = this.toolFailureCounts.get(toolFailureKey) || 0;
            const sameActionFailures = this.toolActionFailureCounts.get(toolActionKey) || 0;
            if (sameCallFailures >= 2 || sameActionFailures >= 4) {
              toolExecutionFailed = true;
              output = "TOOL_RETRY_LIMIT: this exact tool call has failed twice or this tool action has failed four times. Do not repeat it. Inspect the current page/device, switch to a materially different method, or report the precise blocker.";
            } else {
              const action = String(call.arguments && call.arguments.action || "").toLowerCase();
              const sideEffecting = call.name === "device" || call.name === "write_file" || call.name === "send_file" ||
                (call.name === "browser" && ["goto", "click", "type", "fill", "login", "flow", "record_start", "record_stop"].includes(action)) ||
                (call.name === "http" && ["POST", "PUT", "PATCH", "DELETE"].includes(String(call.arguments && call.arguments.method || "GET").toUpperCase()));
              const signature = String(call.name) + ":" + JSON.stringify(call.arguments || {});
              if (sideEffecting && this.lastSideEffectCall === signature) {
                toolExecutionFailed = true;
                output = "Duplicate side-effecting action suppressed. Inspect the current page/device or choose a different action before retrying.";
              } else {
                // Suppress only an immediately repeated side effect. A read-only
                // inspection is a checkpoint and permits a deliberate retry.
                this.lastSideEffectCall = sideEffecting ? signature : null;
              try {
                output = await tools.run(this.userId, call, {
                  cancelToken: this.cancelToken,
                  pauseToken: this.pauseToken,
                  progress: (message) => this.emitProgress(message)
                });
                toolExecutionFailed = /^(?:error:|TOOL_EXECUTION_ERROR:|(?:Android|Windows|Browser|Tool) .{0,80}(?:failed|failure))/i.test(String(output || "").trim()) ||
                  /"error"\s*:/i.test(String(output || ""));
                if (toolExecutionFailed) {
                  this.toolFailureCounts.set(toolFailureKey, sameCallFailures + 1);
                  this.toolActionFailureCounts.set(toolActionKey, sameActionFailures + 1);
                  output = String(output || "") + String.fromCharCode(10) + "Do not repeat the same failing call. Inspect the error and choose a different recovery.";
                } else {
                  this.toolFailureCounts.delete(toolFailureKey);
                  this.toolActionFailureCounts.delete(toolActionKey);
                }
              } catch (error) {
                toolExecutionFailed = true;
                this.toolFailureCounts.set(toolFailureKey, sameCallFailures + 1);
                this.toolActionFailureCounts.set(toolActionKey, sameActionFailures + 1);
                output = "TOOL_EXECUTION_ERROR: " + String(error && error.message || error) + String.fromCharCode(10) +
                  "Inspect this error, choose a safe recovery or fallback, and continue the original task.";
              }
              }
            }"""
s, count = re.subn(pattern, lambda match: replacement, s, count=1)
if count != 1: raise SystemExit("Agent task-control tool runner anchor missing")

s = s.replace('const trimmed = String(output).slice(0, config.TOOL_RESULT_CAP);', 'const trimmed = String(output ?? "").slice(0, config.TOOL_RESULT_CAP);', 1)
s = s.replace('if (call.name === "send_file") files.push(output);', 'if (call.name === "send_file" && !toolExecutionFailed && !failed) files.push(output);', 1)
result_anchor = "        results.push([call.name, trimmed]);"
progress_line = """        results.push([call.name, trimmed]);
        await this.emitProgress((toolExecutionFailed || failed ? "⚠️ Tool failed: " : "✅ Tool result: ") + call.name + " — " + String(trimmed).replace(/\\s+/g, " ").slice(0, 180) + (toolExecutionFailed || failed ? " Retrying with recovery." : " Continuing the task."));"""
if result_anchor not in s: raise SystemExit("Agent tool result progress anchor missing")
s = s.replace(result_anchor, progress_line, 1)
p.write_text(s, encoding="utf-8")

# Accept WhatsApp list/button/native-flow callback replies as command text.
p = root / "src/whatsapp.js"
s = p.read_text(encoding="utf-8")
if "nativeFlowResponseMessage" not in s:
    anchor = '''    const text =
      inner.conversation ||'''
    replacement = '''    let nativeChoice = "";
    const nativeFlow = inner.interactiveResponseMessage?.nativeFlowResponseMessage;
    if (nativeFlow && nativeFlow.paramsJson) {
      try { const params = JSON.parse(nativeFlow.paramsJson); nativeChoice = String(params.id || params.selectedId || params.rowId || ""); } catch {}
    }
    const text =
      inner.conversation ||'''
    if anchor not in s: raise SystemExit("WhatsApp callback parser anchor missing")
    s = s.replace(anchor, replacement, 1)
    button_anchor = "      inner.templateButtonReplyMessage?.selectedId ||"
    if button_anchor not in s: raise SystemExit("WhatsApp callback reply anchor missing")
    s = s.replace(button_anchor, button_anchor + "\n      nativeChoice ||", 1)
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
