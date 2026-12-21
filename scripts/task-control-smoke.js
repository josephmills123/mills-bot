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
need("start.js", /data\.startsWith\("provider:"\)/, "Provider switch buttons must be routed through the shared Telegram callback handler");
need("start.js", /task:stop/, "Inline Stop button is missing");
need("start.js", /task:pause/, "Inline Pause button is missing");
need("start.js", /task:continue/, "Inline Continue button is missing");
need("start.js", /previousTaskControl\.cancelToken\.cancelled = true/, "A newer Telegram instruction must cancel the previous task");
need("start.js", /this\.activeTelegramTasks\.get\(userId\) === activeTaskControl/, "An older task must not close or delete the newer task status");
const startSource = read("start.js");
const telegramTurnAt = startSource.indexOf("async incomingTelegram(message)");
const whatsappTurnAt = startSource.indexOf("async incomingWhatsApp(message)");
const activeTaskAt = startSource.indexOf("const activeTaskControl = {");
if (telegramTurnAt < 0 || activeTaskAt < telegramTurnAt) throw new Error("Telegram task state must be created inside incomingTelegram");
if (whatsappTurnAt >= 0 && activeTaskAt >= 0 && activeTaskAt < telegramTurnAt) throw new Error("Telegram task state must not be inserted into WhatsApp handling");

need("src/agent.js", /waitWhilePaused/, "Agent must pause at safe checkpoints");
need("src/agent.js", /finishCancelled/, "Agent must stop cleanly at safe checkpoints");
need("src/agent.js", /lastSideEffectCall/, "Agent must suppress duplicate side-effecting calls");
need("src/agent.js", /cancelToken:\s*this\.cancelToken/, "Agent must pass cancellation into tools");
need("src/tools.js", /handler\(userId,\s*args,\s*options\)/, "Tool dispatcher must forward task options");
need("runtime-overrides/device_tools.js", /cancel_task/, "Remote device task must cancel the actual queue task");
need("runtime-overrides/device_tools.js", /options\.progress/, "Remote device task must report progress");
need("runtime-overrides/device_tools.js", /8\s*\*\s*60\s*\*\s*1000/, "App installs need a realistic task deadline");
need("src/mcp_queue.js", /reportDeviceProgress/, "Device worker must checkpoint progress");
need("prompts/tool_manual.txt", /Google News RSS endpoint/, "CAPTCHA-safe RSS fallback is missing");
need("prompts/tool_manual.txt", /Prexzy APIs public gateway/, "Prexzy public API gateway capability is missing");
need("prompts/tool_manual.txt", /https:\/\/prexzyapis\.com/, "Prexzy API base URL is missing from the tool manual");
need("prompts/system_prompt.txt", /Prexzy public API capability/, "Prexzy API capability must be included in the agent system prompt");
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

need("prompts/system_prompt.txt", /interpret shorthand, preserve state, and execute/, "Mills must interpret compressed setup requests and preserve existing browser data");
need("prompts/system_prompt.txt", /without using mobile data.*without losing saved browser data/s, "Mills must distinguish ambiguous no-data wording");
need("src/telegram.js", /taskControlRoutes/, "Typed slash stop/pause/continue commands must reach the active task handler");
need("src/telegram.js", /"⏸ Pause": "pause"/, "Reply keyboard must expose Pause");
need("start.js", /const pauseRequest =/, "Active Telegram tasks must support Pause by text/keyboard");
need("start.js", /const continueRequest =/, "Active Telegram tasks must support Continue by text/keyboard");
need("start.js", /explicitStopIntent/, "Natural-language 'end this task' must stop the active Telegram task");
need("start.js", /handleTelegramAccessCommand\(messageText,\s*telegramUserId/, "Telegram admin commands must receive the sender's numeric Telegram ID");
need("start.js", /telegramAccess\.isAllowed\(telegramUserId\)/, "Telegram access guard must check the raw Telegram user ID");
need("start.js", /handleTelegramAccessCommand\(String\(message\.text/, "WhatsApp admin chat must be able to grant Telegram access");

const accessTestDir = fs.mkdtempSync(path.join(require("os").tmpdir(), "mills-tg-access-smoke-"));
process.env.VEX_DATA_DIR = accessTestDir;
process.env.ADMIN_ID = "999999999";
try {
  const access = require("../src/telegram_access");
  if (!access.isAllowed("123456789")) throw new Error("Telegram access must remain open before the first explicit grant");
  access.add("123456789", "7d");
  if (!access.isAllowed("123456789")) throw new Error("/adduser grant must immediately allow the numeric Telegram ID");
  if (access.isAllowed("555555555")) throw new Error("Unknown Telegram IDs must be blocked after allowlisting is activated");
  if (!access.isAllowed("999999999")) throw new Error("The configured administrator must never be locked out");
  access.addAdmin("222222222", "forever");
  if (!access.isAdmin("222222222") || !access.isAllowed("222222222")) throw new Error("/addadmin must grant both admin status and bot access");
  access.remove("123456789");
  if (access.isAllowed("123456789")) throw new Error("Removing a Telegram grant must revoke bot access");
  console.log("TELEGRAM_ACCESS_RUNTIME_SMOKE_PASS: adduser, addadmin, raw Telegram ID checks, and revocation.");
} finally {
  fs.rmSync(accessTestDir, { recursive: true, force: true });
}


(async () => {
  const { Telegram } = require("../src/telegram");
  const received = [];
  const tg = new Telegram({
    token: "test-token",
    botName: "mills",
    onMessage: async (message) => received.push(message.text),
    onCallbackUpdate: async (query) => received.push(query.data)
  });
  tg.setAdminId("12345");
  const apiCalls = [];
  tg.call = async (method, payload) => { apiCalls.push({ method, payload }); return true; };
  await tg.handle({ callback_query: {
    id: "callback-test-1",
    from: { id: 12345 },
    data: "task:stop",
    message: { message_id: 9, chat: { id: 12345, type: "private" } }
  } });
  if (!received.includes("task:stop")) throw new Error("Inline callback was not dispatched to the task handler");
  if (!apiCalls.some(call => call.method === "answerCallbackQuery")) throw new Error("Inline callback spinner was not acknowledged");
  await tg.handle({ message: {
    message_id: 10,
    from: { id: 12345, first_name: "Operator" },
    chat: { id: 12345, type: "private" },
    text: "🛑 Stop"
  } });
  if (!received.includes("stop")) throw new Error("Reply-keyboard Stop did not reach incomingTelegram");
  await tg.handle({ message: {
    message_id: 11,
    from: { id: 12345, first_name: "Operator" },
    chat: { id: 12345, type: "private" },
    text: "/pause"
  } });
  if (!received.includes("pause")) throw new Error("Typed /pause did not reach incomingTelegram");
  console.log("Telegram interaction test passed: inline callbacks acknowledged/dispatched; reply keyboard and slash task controls routed.");
})().catch(error => { console.error(error); process.exitCode = 1; });


need("start.js", /promoteChatMember/, "Telegram group promotion must call the official Bot API");
need("start.js", /getChatMember/, "Promotion must inspect the bot's own rights before granting admin permissions");
need("start.js", /can_promote_members/, "Promotion must require the bot's can_promote_members right");
need("start.js", /payload\[right\] = action === "promote" && botMember\[right\] === true/, "Promotions must grant only rights the bot itself holds");
need("start.js", /action === "demote"/, "Telegram demotion command must be supported");

need("start.js", /telegram_usernames.*find\(chatId, targetId\)/, "Telegram promotion must resolve a previously observed @username in the same chat");
need("start.js", /targetUserId: message\.reply_to_message/, "Reply-to-message promotion must use the replied user's numeric Telegram ID");
need("start.js", /telegram_usernames.*touch\(chatId, message\.from/, "Telegram messages must update the per-chat username cache");
need("start.js", /I can't resolve that username in this group yet/, "Unknown usernames must fail clearly instead of guessing an ID");
need("start.js", /Use \/" \+ action \+ " @username/, "Promotion help must advertise username and reply syntax");
