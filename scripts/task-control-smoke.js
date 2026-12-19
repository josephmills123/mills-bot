"use strict";
const fs = require("fs");
const path = require("path");
const root = process.cwd();
function read(file) {
  const local = path.join(root, file);
  const workspace = path.join(process.env.GITHUB_WORKSPACE || root, file);
  return fs.readFileSync(fs.existsSync(local) ? local : workspace, "utf8");
}
function need(file, pattern, message) {
  const source = read(file);
  if (!pattern.test(source)) throw new Error(message);
}
need("src/telegram.js", /allowed_updates:\s*\["message",\s*"callback_query"\]/, "Telegram must poll callback_query updates");
need("src/telegram.js", /onCallbackUpdate/, "Telegram callback handler must be wired");
need("src/telegram.js", /answerCallbackQuery/, "Telegram callback spinner must be acknowledged");
need("src/telegram.js", /editMessageText/, "Telegram task status messages must be editable");
need("start.js", /incomingTelegramCallback/, "Controller must handle inline task controls");
need("start.js", /task:stop/, "Inline Stop button is missing");
need("start.js", /task:pause/, "Inline Pause button is missing");
need("start.js", /task:continue/, "Inline Continue button is missing");
const startSource = read("start.js");
const telegramTurnAt = startSource.indexOf("async incomingTelegram(message)");
const whatsappTurnAt = startSource.indexOf("async incomingWhatsApp(message)");
const activeTaskAt = startSource.indexOf("const activeTaskControl = {");
if (telegramTurnAt < 0 || activeTaskAt < telegramTurnAt) throw new Error("Telegram task state must be created inside incomingTelegram");
if (whatsappTurnAt >= 0 && activeTaskAt >= 0 && activeTaskAt < telegramTurnAt) throw new Error("Telegram task state must not be inserted into WhatsApp handling");

need("src/agent.js", /waitWhilePaused/, "Agent must pause at safe checkpoints");
need("src/agent.js", /finishCancelled/, "Agent must stop cleanly at safe checkpoints");
need("src/agent.js", /sideEffectCalls/, "Agent must suppress duplicate side-effecting calls");
need("src/agent.js", /cancelToken:\s*this\.cancelToken/, "Agent must pass cancellation into tools");
need("src/tools.js", /handler\(userId,\s*args,\s*options\)/, "Tool dispatcher must forward task options");
need("runtime-overrides/device_tools.js", /cancel_task/, "Remote device task must cancel the actual queue task");
need("runtime-overrides/device_tools.js", /options\.progress/, "Remote device task must report progress");
need("runtime-overrides/device_tools.js", /8\s*\*\s*60\s*\*\s*1000/, "App installs need a realistic task deadline");
need("src/mcp_queue.js", /reportDeviceProgress/, "Device worker must checkpoint progress");
need("prompts/tool_manual.txt", /Google News RSS endpoint/, "CAPTCHA-safe RSS fallback is missing");
const manual = read("prompts/tool_manual.txt");
if (/handles \*\*Cloudflare Turnstile\*\*/i.test(manual) || /click each one by \*\*coordinate\*\*/i.test(manual)) {
  throw new Error("Tool manual still tells the agent to solve image-grid CAPTCHAs");
}
const worker = read("cloudflare/mills-favour-mcp.js");
if (!worker.includes("status IN ('queued','running')")) throw new Error("MCP cancellation must include running tasks");
if (!worker.includes("!String(current.task||'').startsWith('DEVICE_TASK_JSON:')")) throw new Error("Device tasks must not be automatically retried after ambiguous failures");
need("src/users.js", /row\.platforms/, "User registry must record platform membership");
need("start.js", /Telegram users .*admin-only/, "Stats must show Telegram access scope");
need("start.js", /allowed WhatsApp numbers/, "Stats must show WhatsApp allowlist count");
if (!worker.includes("/runner/get_task")) throw new Error("MCP worker cancellation status endpoint is missing");
need("src/mcp_queue.js", /cancelToken|runner\/get_task/, "Worker must observe task cancellation");
need("runtime-overrides/device_tools.js", /AbortController|cancelToken/, "Device subprocesses must be cancellable");
console.log("Task-control smoke passed: Telegram callbacks, pause/continue/stop, remote cancellation, device progress, duplicate suppression, safe device retries and RSS search fallback.");
