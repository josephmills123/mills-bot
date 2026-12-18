#!/usr/bin/env python3
"""Patch Telegram task controls, cooperative cancellation, device progress and safe retries."""
from pathlib import Path
import sys

root = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()

def replace_once(rel, old, new, label):
    path = root / rel
    if not path.exists():
        raise SystemExit(f"{label}: missing {rel}")
    source = path.read_text(encoding="utf-8")
    if new in source:
        return
    if old not in source:
        raise SystemExit(f"{label}: expected source anchor not found in {rel}")
    path.write_text(source.replace(old, new, 1), encoding="utf-8")

def append_once(rel, marker, addition):
    path = root / rel
    source = path.read_text(encoding="utf-8")
    if marker in source:
        return
    path.write_text(source.rstrip() + "\n\n" + addition.strip() + "\n", encoding="utf-8")

# Telegram must request callback_query updates and dispatch them to the controller.
replace_once("src/telegram.js",
'''    this.onControlUpdate = opts.onControlUpdate || (() => {});
    this.onError = opts.onError || (() => {});''',
'''    this.onControlUpdate = opts.onControlUpdate || (() => {});
    this.onCallbackUpdate = opts.onCallbackUpdate || (() => {});
    this.onError = opts.onError || (() => {});''',
"register Telegram callback handler")
replace_once("src/telegram.js",
'''            allowed_updates: ["message"],''',
'''            allowed_updates: ["message", "callback_query"],''',
"poll Telegram inline button callbacks")
replace_once("src/telegram.js",
'''  async handle(update) {
    const message = update.message;
    if (!message) return;''',
'''  async handle(update) {
    const callback = update && update.callback_query;
    if (callback) {
      const userId = callback.from && callback.from.id;
      if (!this.isAdmin(userId)) {
        await this.call("answerCallbackQuery", {
          callback_query_id: callback.id,
          text: "Not authorised",
          show_alert: true
        }).catch(() => {});
        return;
      }
      await this.call("answerCallbackQuery", { callback_query_id: callback.id }).catch(() => {});
      try {
        await this.onCallbackUpdate(callback);
      } catch (error) {
        this.onError(error);
      }
      return;
    }
    const message = update && update.message;
    if (!message) return;''',
"dispatch Telegram inline callbacks")
replace_once("src/telegram.js",
'''  async sendMenu(chatId) {''',
'''  async editText(chatId, messageId, text, extra = {}) {
    const payload = {
      chat_id: chatId,
      message_id: messageId,
      text: forTelegram(String(text || "")).slice(0, 3900),
      parse_mode: "Markdown",
      disable_web_page_preview: true,
      ...extra
    };
    try {
      return await this.call("editMessageText", payload);
    } catch (error) {
      if (payload.parse_mode) {
        delete payload.parse_mode;
        return this.call("editMessageText", payload);
      }
      throw error;
    }
  }

  async sendMenu(chatId) {''',
"add Telegram progress-message editing")

# Start controller: wire callback queries, create active task state and show inline controls.
start_source_path = root / "start.js"
start_source = start_source_path.read_text(encoding="utf-8")
if "onCallbackUpdate:" not in start_source:
    callback_pattern = re.compile(r'(?m)^(\s*onControlUpdate:\s*\(update\)\s*=>.*?,?)$')
    callback_match = callback_pattern.search(start_source)
    if not callback_match:
        raise SystemExit("Telegram callback wiring: onControlUpdate source anchor not found in start.js")
    indent = re.match(r"\s*", callback_match.group(1)).group(0)
    callback_line = indent + 'onCallbackUpdate: (query) => this.incomingTelegramCallback(entry.name, query),'
    start_source = start_source[:callback_match.end()] + chr(10) + callback_line + start_source[callback_match.end():]
    start_source_path.write_text(start_source, encoding="utf-8")
replace_once("start.js",
'''    this.locks.set(userId, true);
    this.stats.in += 1;''',
'''    this.locks.set(userId, true);
    this.stats.in += 1;
    const taskControl = {
      agent: botName,
      task: String(messageText || "ongoing task").slice(0, 220),
      started_at: Date.now(),
      status: "running",
      cancelToken: { cancelled: false },
      pauseToken: { paused: false, waiters: [] },
      statusMessageId: null
    };
    this.activeTelegramTasks.set(userId, taskControl);
    const taskStatusMessage = await telegram.sendText(
      chatId,
      "🔄 " + (botName === "favour" ? "Favour" : "Mills") + " started: " + String(messageText || "your task").slice(0, 180) + ". I'll send verified progress here.",
      { reply_markup: { inline_keyboard: [
        [{ text: "⏸ Pause at next step", callback_data: "task:pause" }, { text: "▶️ Continue", callback_data: "task:continue" }],
        [{ text: "🛑 Stop task", callback_data: "task:stop" }, { text: "ℹ️ Status", callback_data: "task:status" }]
      ] } }
    );
    if (taskStatusMessage) taskControl.statusMessageId = taskStatusMessage.message_id;''',
"create active task state and inline task controls")
replace_once("start.js",
'''          cancelToken: this.activeTelegramTasks.get(userId)?.cancelToken,
          takeSteer: () => this.takeSteer(userId),''',
'''          cancelToken: this.activeTelegramTasks.get(userId)?.cancelToken,
          pauseToken: this.activeTelegramTasks.get(userId)?.pauseToken,
          takeSteer: () => this.takeSteer(userId),''',
"connect pause and stop controls to Agent")
replace_once("start.js",
'''const result = String(await require("./src/tools").run(userId, { name: "device", arguments: deviceArgs }) || "Device task submitted.");''',
'''const taskControl = this.activeTelegramTasks.get(userId);
          const result = String(await require("./src/tools").run(userId, { name: "device", arguments: deviceArgs }, {
            cancelToken: taskControl && taskControl.cancelToken,
            pauseToken: taskControl && taskControl.pauseToken,
            progress: (stage) => telegram.sendText(chatId, String(stage || ""))
          }) || "Device task submitted.");''',
"pass stop and progress into direct device actions")
replace_once("start.js",
'''      if (this.activeTelegramTasks) this.activeTelegramTasks.delete(userId);''',
'''      const finishedTask = this.activeTelegramTasks && this.activeTelegramTasks.get(userId);
      if (finishedTask && finishedTask.statusMessageId && typeof telegram.editText === "function") {
        const finalLabel = finishedTask.cancelToken && finishedTask.cancelToken.cancelled
          ? "🛑 Task stopped. The final response is above."
          : "✅ Task finished. The final response is above.";
        await telegram.editText(chatId, finishedTask.statusMessageId, finalLabel, { reply_markup: { inline_keyboard: [] } }).catch(() => {});
      }
      if (this.activeTelegramTasks) this.activeTelegramTasks.delete(userId);''',
"close inline task controls after the task ends")

# Insert the callback controller before Telegram media preparation.
replace_once("start.js",
'''  async prepareTelegramPrompt(message, userId) {''',
'''  async incomingTelegramCallback(botName, query) {
    const telegram = this.telegramBots.get(String(botName || "mills").toLowerCase()) || this.telegram;
    const chatId = query && query.message && query.message.chat && query.message.chat.id;
    const userId = String(query && query.from && query.from.id || "");
    const data = String(query && query.data || "");
    const task = this.activeTelegramTasks && this.activeTelegramTasks.get(userId);
    if (!telegram || chatId === undefined || !userId) return;

    const editStatus = async (text, keepButtons = true) => {
      if (task && task.statusMessageId && typeof telegram.editText === "function") {
        const reply_markup = keepButtons ? { inline_keyboard: [
          [{ text: "⏸ Pause at next step", callback_data: "task:pause" }, { text: "▶️ Continue", callback_data: "task:continue" }],
          [{ text: "🛑 Stop task", callback_data: "task:stop" }, { text: "ℹ️ Status", callback_data: "task:status" }]
        ] } : { inline_keyboard: [] };
        await telegram.editText(chatId, task.statusMessageId, text, { reply_markup }).catch(() => {});
      } else {
        await telegram.sendText(chatId, text);
      }
    };

    if (data === "task:status") {
      if (!task) return telegram.sendText(chatId, "No active task is running for this chat.");
      const elapsed = Math.max(1, Math.round((Date.now() - Number(task.started_at || Date.now())) / 60000));
      return editStatus("🟡 " + (task.agent === "favour" ? "Favour" : "Mills") + " is working on: " + task.task + "\\nElapsed: " + elapsed + " minute(s).\\nState: " + String(task.status || "running") + ".");
    }

    if (data === "task:stop") {
      if (!task) return telegram.sendText(chatId, "No active task to stop.");
      if (task.cancelToken) task.cancelToken.cancelled = true;
      if (task.pauseToken) {
        task.pauseToken.paused = false;
        for (const wake of task.pauseToken.waiters.splice(0)) { try { wake(); } catch {} }
      }
      task.status = "cancelling";
      await editStatus("🛑 Stop requested. The current action will be cancelled at its next safe checkpoint; no new action will start.", false);
      return;
    }

    if (data === "task:pause") {
      if (!task) return telegram.sendText(chatId, "No active task to pause.");
      if (task.pauseToken) task.pauseToken.paused = true;
      task.status = "pause requested";
      await editStatus("⏸ Pause requested. The agent will pause before its next model/tool step. An already-running device action may finish first.");
      return;
    }

    if (data === "task:continue") {
      if (task) {
        if (task.pauseToken) {
          task.pauseToken.paused = false;
          for (const wake of task.pauseToken.waiters.splice(0)) { try { wake(); } catch {} }
        }
        if (task.status === "cancelling" || (task.cancelToken && task.cancelToken.cancelled)) {
          return telegram.sendText(chatId, "This task has already been stopped. Send the original request again to start a new task.");
        }
        task.status = "running";
        await editStatus("▶️ Continuing from the current checkpoint.");
        return;
      }
      const session = stateStore.ensureSession(userId);
      if (session && session.active_task && session.active_task.status === "paused") {
        await this.incomingTelegram({
          chatId, userId, text: "continue", botName: String(botName || "mills").toLowerCase(),
          telegramClient: telegram, platform: "telegram", chatType: "private",
          messageId: "callback-" + String(query.id || Date.now()), firstName: ""
        });
        return;
      }
      return telegram.sendText(chatId, "There is no paused task to continue.");
    }
  }

  async prepareTelegramPrompt(message, userId) {''',
"handle Telegram pause continue stop and status callbacks")

# Agent cooperative cancellation, pause and duplicate side-effect protection.
replace_once("src/agent.js",
'''    this.cancelToken = opts.cancelToken || { cancelled: false };
    this.state = stateStore.ensureSession(userId);''',
'''    this.cancelToken = opts.cancelToken || { cancelled: false };
    this.pauseToken = opts.pauseToken || null;
    this.sideEffectCalls = this.sideEffectCalls || new Set();
    this.state = stateStore.ensureSession(userId);''',
"persist task controls and duplicate guard across continuation batches")
replace_once("src/agent.js",
'''  finishCancelled(files = []) {''',
'''  async waitWhilePaused() {
    while (this.pauseToken && this.pauseToken.paused && !(this.cancelToken && this.cancelToken.cancelled)) {
      await new Promise((resolve) => this.pauseToken.waiters.push(resolve));
    }
  }

  finishCancelled(files = []) {''',
"add cooperative pause checkpoint")
replace_once("src/agent.js",
'''    for (let roundIndex = 0; roundIndex < rounds; roundIndex += 1) {
      let delta;''',
'''    for (let roundIndex = 0; roundIndex < rounds; roundIndex += 1) {
      await this.waitWhilePaused();
      if (this.cancelToken && this.cancelToken.cancelled) return this.finishCancelled(files);
      let delta;''',
"honour pause and stop before each model round")
replace_once("src/agent.js",
'''      for (const call of calls) {
        if (this.cancelToken && this.cancelToken.cancelled) return this.finishCancelled(files);
        let output;''',
'''      for (const call of calls) {
        await this.waitWhilePaused();
        if (this.cancelToken && this.cancelToken.cancelled) return this.finishCancelled(files);
        let output;''',
"honour pause and stop before every tool action")
replace_once("src/agent.js",
'''          output = await tools.run(this.userId, call);''',
'''          const action = String(call.arguments && call.arguments.action || "").toLowerCase();
          const sideEffecting = call.name === "device" ||
            call.name === "write_file" || call.name === "send_file" ||
            (call.name === "browser" && ["goto", "click", "type", "fill", "login", "flow", "record_start", "record_stop"].includes(action)) ||
            (call.name === "http" && ["POST", "PUT", "PATCH", "DELETE"].includes(String(call.arguments && call.arguments.method || "GET").toUpperCase()));
          const signature = call.name + ":" + JSON.stringify(call.arguments || {});
          if (sideEffecting && this.sideEffectCalls.has(signature)) {
            output = "Duplicate side-effecting action suppressed. Inspect the previous tool result and continue from that verified state; do not submit the same action again.";
          } else {
            if (sideEffecting) this.sideEffectCalls.add(signature);
            if (call.name === "device") await this.emitProgress("🔄 " + persona + " started device action: " + (action || "status") + ".");
            output = await tools.run(this.userId, call, {
              cancelToken: this.cancelToken,
              pauseToken: this.pauseToken,
              progress: (message) => this.emitProgress(message)
            });
          }''',
"pass task controls and deduplicate repeated external actions")

# tools.run must forward options only to handlers that need them.
replace_once("src/tools.js",
'''  device: deviceTools.device,''',
'''  device: (userId, args, options) => deviceTools.device(userId, args, options),''',
"forward task controls into device handler")
replace_once("src/tools.js",
'''async function run(userId, call) {''',
'''async function run(userId, call, options = {}) {''',
"accept task control options in tool dispatcher")
replace_once("src/tools.js",
'''    return await handler(userId, args);''',
'''    return await handler(userId, args, options);''',
"forward task control options to tool handler")

# Remote device task: relay progress, wait long enough for installs, and cancel the actual MCP task.
replace_once("runtime-overrides/device_tools.js",
'''async function remoteDeviceTask(userId, target, args = {}) {''',
'''async function remoteDeviceTask(userId, target, args = {}, options = {}) {''',
"make remote device tasks cancellable")
replace_once("runtime-overrides/device_tools.js",
'''    const taskId = submitted.id;
    if (!taskId) return "error: remote device worker did not return a task ID";
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      const state = await call("get_task", { id: taskId });
      if (state.status === "completed") return String(state.result || "Device action completed.");
      if (state.status === "failed") return "error: device worker failed: " + String(state.error || "unknown error");
    }
    return "Device worker is still processing task " + taskId + ". The task remains queued/running and can be checked without repeating it.";''',
'''    const taskId = submitted.id;
    if (!taskId) return "error: remote device worker did not return a task ID";
    const action = String(args.action || "status").toLowerCase();
    const timeoutMs = action === "install" ? 8 * 60 * 1000 : action === "open_url" ? 4 * 60 * 1000 : 5 * 60 * 1000;
    const deadline = Date.now() + timeoutMs;
    let lastCheckpoint = "";
    if (typeof options.progress === "function") await options.progress("📡 " + (botName === "favour" ? "Favour" : "Mills") + " queued the " + target + " " + action + " action. Worker task: " + taskId + ".");
    while (Date.now() < deadline) {
      if (options.cancelToken && options.cancelToken.cancelled) {
        await call("cancel_task", { task_id: taskId }).catch(() => {});
        return "Task cancelled by the operator. Remote task " + taskId + " was sent a cancellation request.";
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
      const state = await call("get_task", { id: taskId });
      if (state.checkpoint && state.checkpoint !== lastCheckpoint) {
        lastCheckpoint = String(state.checkpoint);
        let detail = lastCheckpoint;
        try {
          const parsed = JSON.parse(lastCheckpoint);
          detail = String(parsed.checkpoint || parsed.progress || parsed.status || detail);
        } catch {}
        if (detail && typeof options.progress === "function") await options.progress("🔄 " + (botName === "favour" ? "Favour" : "Mills") + " update: " + detail.slice(0, 220));
      }
      if (state.status === "completed") {
        const result = String(state.result || "Device action completed.");
        if (typeof options.progress === "function") await options.progress("✅ " + (botName === "favour" ? "Favour" : "Mills") + " completed the " + target + " " + action + " action.");
        return result;
      }
      if (state.status === "failed") {
        if (/cancelled by requester/i.test(String(state.error || ""))) return "Task cancelled by the operator.";
        return "error: device worker failed: " + String(state.error || "unknown error");
      }
    }
    await call("cancel_task", { task_id: taskId }).catch(() => {});
    return "error: remote device task " + taskId + " exceeded its " + Math.round(timeoutMs / 60000) + " minute limit and was cancelled to prevent duplicate execution.";''',
"poll remote device task with progress and cooperative cancellation")
replace_once("runtime-overrides/device_tools.js",
'''async function device(userId, args = {}) {''',
'''async function device(userId, args = {}, options = {}) {''',
"accept progress and cancellation options in device tool")
replace_once("runtime-overrides/device_tools.js",
'''    return remoteDeviceTask(userId, target, args);''',
'''    return remoteDeviceTask(userId, target, args, options);''',
"pass cancellation into remote device queue")
replace_once("runtime-overrides/device_tools.js",
'''  if (target === "android") return android(userId, args);
  return windows(userId, args);''',
'''  if (target === "android") {
    if (typeof options.progress === "function") await options.progress("📱 Android worker started: " + String(args.action || "status") + ".");
    const result = await android(userId, args);
    if (typeof options.progress === "function") await options.progress("📱 Android worker finished: " + String(args.action || "status") + ".");
    return result;
  }
  if (typeof options.progress === "function") await options.progress("🖥️ Windows worker started: " + String(args.action || "status") + ".");
  const result = await windows(userId, args);
  if (typeof options.progress === "function") await options.progress("🖥️ Windows worker finished: " + String(args.action || "status") + ".");
  return result;''',
"report device worker start and finish")

# Worker queue must persist device progress so the controller can relay it.
replace_once("src/mcp_queue.js",
'''            const actionPromise = tools.run(userId, { name: "device", arguments: { ...(payload.args || {}), target: payload.target } });''',
'''            const reportDeviceProgress = async (detail) => {
              const checkpoint = JSON.stringify({ status: "running", checkpoint: String(detail || "").slice(0, 2500), updated_at: Date.now() });
              await this.request("/runner/checkpoint", { method: "POST", body: JSON.stringify({ id: task.id, worker, worker_id: workerId, checkpoint }) }).catch((error) => console.error("[mcp] device progress save failed:", error.message));
            };
            await reportDeviceProgress("Worker started " + payload.target + " " + action + ".");
            const actionPromise = tools.run(userId, { name: "device", arguments: { ...(payload.args || {}), target: payload.target } }, { progress: reportDeviceProgress });''',
"persist live device worker progress")

# CAPTCHA grids are not a viable unattended research path; provide a real search fallback.
manual = root / "prompts/tool_manual.txt"
if manual.exists():
    text = manual.read_text(encoding="utf-8")
    marker = "## solving bot challenges"
    if marker in text:
        text = text[:text.index(marker)] + """## search fallback when a site blocks automation

If a search engine shows a CAPTCHA, image grid, or verification wall, do not guess at image cells or keep retrying the blocked page. Report that this route is blocked and switch to another public research route.

For current news, use the Google News RSS endpoint through the http tool:
https://news.google.com/rss/search?q=YOUR_ENCODED_QUERY&hl=en-US&gl=US&ceid=US:en

Replace YOUR_ENCODED_QUERY with a URL-encoded search phrase. Read the RSS titles, publishers, publication dates and article links. Then verify important claims against official company blogs, research papers, release notes, product documentation and direct press releases. Use multiple independent sources, distinguish publication date from event date, and include direct source links.

Do not claim a search failed just because one engine is blocked. Try the RSS route and primary sources. If those routes also fail, report the exact access error and the sources you could still verify. Never invent search results or citations.
"""
        manual.write_text(text, encoding="utf-8")

system = root / "prompts/system_prompt.txt"
if system.exists():
    text = system.read_text(encoding="utf-8")
    addition = """\n\n## research access fallback\nIf an automated search route presents a CAPTCHA or image-grid challenge, do not guess at the images or repeatedly retry the blocked page. Switch to public RSS feeds, official company/research blogs, release notes, documentation and primary sources. For current news, use Google News RSS through the http tool and verify important claims against primary sources. A CAPTCHA on one search engine is not a reason to abandon the research task. State a real access limitation only after alternate routes have been tried.\n"""
    if "## research access fallback" not in text:
        system.write_text(text.rstrip() + addition, encoding="utf-8")

# Static smoke tests are intentionally run after all source transformations.

# Track which channel registered each user, so /stats can distinguish Telegram and WhatsApp.
replace_once("src/users.js",
'''function touch(userId, username = null, firstName = null) {''',
'''function touch(userId, username = null, firstName = null, platform = null) {''',
"track user registration platform")
replace_once("src/users.js",
'''  if (firstName) row.first_name = firstName;
  if (!row.joined_at) row.joined_at = Date.now() / 1000;''',
'''  if (firstName) row.first_name = firstName;
  if (platform) {
    row.platforms = Array.isArray(row.platforms) ? row.platforms : [];
    if (!row.platforms.includes(String(platform))) row.platforms.push(String(platform));
    row.last_platform = String(platform);
  }
  if (!row.joined_at) row.joined_at = Date.now() / 1000;''',
"persist user platform metadata")
replace_once("start.js",
'''users.touch(userId, null, message.pushName);''',
'''users.touch(userId, null, message.pushName, "whatsapp");''',
"label WhatsApp registrations")
replace_once("start.js",
'''users.touch(userId, null, message.firstName || message.username);''',
'''users.touch(userId, null, message.firstName || message.username, "telegram");''',
"label Telegram registrations")
replace_once("start.js",
'''          lines.push(\`\`\${row.id}\`\` \${handle} · \${spent.toLocaleString()} tok\${flag}\`);''',
'''          const platforms = Array.isArray(row.platforms) && row.platforms.length ? row.platforms.join("/") : "legacy";
          lines.push(\`\`\${row.id}\`\` \${handle} · \${platforms} · \${spent.toLocaleString()} tok\${flag}\`);''',
"show user platform in /users")
replace_once("start.js",
'''        const active = ids.filter((id) => (book[id].last_seen || 0) > dayAgo).length;
        await this.control.notify(
          \`*bot stats*\\nusers · \${ids.length}\\nactive today · \${active}\\ntokens this hour · \${total.toLocaleString()}\`
        );''',
'''        const active = ids.filter((id) => (book[id].last_seen || 0) > dayAgo).length;
        const telegramUsers = ids.filter((id) => Array.isArray(book[id].platforms) && book[id].platforms.includes("telegram")).length;
        const whatsappUsers = ids.filter((id) => Array.isArray(book[id].platforms) && book[id].platforms.includes("whatsapp")).length;
        const legacyUsers = ids.filter((id) => !Array.isArray(book[id].platforms) || !book[id].platforms.length).length;
        const allowedWhatsApp = this.allowed.list().length;
        await this.control.notify(
          \`*bot stats*\\nregistered users · \${ids.length}\\nactive last 24h · \${active}\\nTelegram users · \${telegramUsers} (admin-only)\\nWhatsApp users · \${whatsappUsers}\\nlegacy platform unknown · \${legacyUsers}\\nallowed WhatsApp numbers · \${allowedWhatsApp}\\ntokens this hour · \${total.toLocaleString()}\`
        );''',
"report registered users and channel split")

print("Applied Telegram callback controls, cooperative pause/stop, device progress, duplicate-action suppression and CAPTCHA-safe research fallback.")
)
    callback_match = callback_pattern.search(start_source)
    if not callback_match:
        raise SystemExit("Telegram callback wiring: onControlUpdate source anchor not found in start.js")
    indent = re.match(r"\s*", callback_match.group(1)).group(0)
    callback_line = indent + 'onCallbackUpdate: (query) => this.incomingTelegramCallback(entry.name, query),'
    start_source = start_source[:callback_match.end()] + "\n" + callback_line + start_source[callback_match.end():]
    start_source_path.write_text(start_source, encoding="utf-8")
replace_once("start.js",
'''    this.locks.set(userId, true);
    this.stats.in += 1;''',
'''    this.locks.set(userId, true);
    this.stats.in += 1;
    const taskControl = {
      agent: botName,
      task: String(messageText || "ongoing task").slice(0, 220),
      started_at: Date.now(),
      status: "running",
      cancelToken: { cancelled: false },
      pauseToken: { paused: false, waiters: [] },
      statusMessageId: null
    };
    this.activeTelegramTasks.set(userId, taskControl);
    const taskStatusMessage = await telegram.sendText(
      chatId,
      "🔄 " + (botName === "favour" ? "Favour" : "Mills") + " started: " + String(messageText || "your task").slice(0, 180) + ". I'll send verified progress here.",
      { reply_markup: { inline_keyboard: [
        [{ text: "⏸ Pause at next step", callback_data: "task:pause" }, { text: "▶️ Continue", callback_data: "task:continue" }],
        [{ text: "🛑 Stop task", callback_data: "task:stop" }, { text: "ℹ️ Status", callback_data: "task:status" }]
      ] } }
    );
    if (taskStatusMessage) taskControl.statusMessageId = taskStatusMessage.message_id;''',
"create active task state and inline task controls")
replace_once("start.js",
'''          cancelToken: this.activeTelegramTasks.get(userId)?.cancelToken,
          takeSteer: () => this.takeSteer(userId),''',
'''          cancelToken: this.activeTelegramTasks.get(userId)?.cancelToken,
          pauseToken: this.activeTelegramTasks.get(userId)?.pauseToken,
          takeSteer: () => this.takeSteer(userId),''',
"connect pause and stop controls to Agent")
replace_once("start.js",
'''const result = String(await require("./src/tools").run(userId, { name: "device", arguments: deviceArgs }) || "Device task submitted.");''',
'''const taskControl = this.activeTelegramTasks.get(userId);
          const result = String(await require("./src/tools").run(userId, { name: "device", arguments: deviceArgs }, {
            cancelToken: taskControl && taskControl.cancelToken,
            pauseToken: taskControl && taskControl.pauseToken,
            progress: (stage) => telegram.sendText(chatId, String(stage || ""))
          }) || "Device task submitted.");''',
"pass stop and progress into direct device actions")
replace_once("start.js",
'''      if (this.activeTelegramTasks) this.activeTelegramTasks.delete(userId);''',
'''      const finishedTask = this.activeTelegramTasks && this.activeTelegramTasks.get(userId);
      if (finishedTask && finishedTask.statusMessageId && typeof telegram.editText === "function") {
        const finalLabel = finishedTask.cancelToken && finishedTask.cancelToken.cancelled
          ? "🛑 Task stopped. The final response is above."
          : "✅ Task finished. The final response is above.";
        await telegram.editText(chatId, finishedTask.statusMessageId, finalLabel, { reply_markup: { inline_keyboard: [] } }).catch(() => {});
      }
      if (this.activeTelegramTasks) this.activeTelegramTasks.delete(userId);''',
"close inline task controls after the task ends")

# Insert the callback controller before Telegram media preparation.
replace_once("start.js",
'''  async prepareTelegramPrompt(message, userId) {''',
'''  async incomingTelegramCallback(botName, query) {
    const telegram = this.telegramBots.get(String(botName || "mills").toLowerCase()) || this.telegram;
    const chatId = query && query.message && query.message.chat && query.message.chat.id;
    const userId = String(query && query.from && query.from.id || "");
    const data = String(query && query.data || "");
    const task = this.activeTelegramTasks && this.activeTelegramTasks.get(userId);
    if (!telegram || chatId === undefined || !userId) return;

    const editStatus = async (text, keepButtons = true) => {
      if (task && task.statusMessageId && typeof telegram.editText === "function") {
        const reply_markup = keepButtons ? { inline_keyboard: [
          [{ text: "⏸ Pause at next step", callback_data: "task:pause" }, { text: "▶️ Continue", callback_data: "task:continue" }],
          [{ text: "🛑 Stop task", callback_data: "task:stop" }, { text: "ℹ️ Status", callback_data: "task:status" }]
        ] } : { inline_keyboard: [] };
        await telegram.editText(chatId, task.statusMessageId, text, { reply_markup }).catch(() => {});
      } else {
        await telegram.sendText(chatId, text);
      }
    };

    if (data === "task:status") {
      if (!task) return telegram.sendText(chatId, "No active task is running for this chat.");
      const elapsed = Math.max(1, Math.round((Date.now() - Number(task.started_at || Date.now())) / 60000));
      return editStatus("🟡 " + (task.agent === "favour" ? "Favour" : "Mills") + " is working on: " + task.task + "\\nElapsed: " + elapsed + " minute(s).\\nState: " + String(task.status || "running") + ".");
    }

    if (data === "task:stop") {
      if (!task) return telegram.sendText(chatId, "No active task to stop.");
      if (task.cancelToken) task.cancelToken.cancelled = true;
      if (task.pauseToken) {
        task.pauseToken.paused = false;
        for (const wake of task.pauseToken.waiters.splice(0)) { try { wake(); } catch {} }
      }
      task.status = "cancelling";
      await editStatus("🛑 Stop requested. The current action will be cancelled at its next safe checkpoint; no new action will start.", false);
      return;
    }

    if (data === "task:pause") {
      if (!task) return telegram.sendText(chatId, "No active task to pause.");
      if (task.pauseToken) task.pauseToken.paused = true;
      task.status = "pause requested";
      await editStatus("⏸ Pause requested. The agent will pause before its next model/tool step. An already-running device action may finish first.");
      return;
    }

    if (data === "task:continue") {
      if (task) {
        if (task.pauseToken) {
          task.pauseToken.paused = false;
          for (const wake of task.pauseToken.waiters.splice(0)) { try { wake(); } catch {} }
        }
        if (task.status === "cancelling" || (task.cancelToken && task.cancelToken.cancelled)) {
          return telegram.sendText(chatId, "This task has already been stopped. Send the original request again to start a new task.");
        }
        task.status = "running";
        await editStatus("▶️ Continuing from the current checkpoint.");
        return;
      }
      const session = stateStore.ensureSession(userId);
      if (session && session.active_task && session.active_task.status === "paused") {
        await this.incomingTelegram({
          chatId, userId, text: "continue", botName: String(botName || "mills").toLowerCase(),
          telegramClient: telegram, platform: "telegram", chatType: "private",
          messageId: "callback-" + String(query.id || Date.now()), firstName: ""
        });
        return;
      }
      return telegram.sendText(chatId, "There is no paused task to continue.");
    }
  }

  async prepareTelegramPrompt(message, userId) {''',
"handle Telegram pause continue stop and status callbacks")

# Agent cooperative cancellation, pause and duplicate side-effect protection.
replace_once("src/agent.js",
'''    this.cancelToken = opts.cancelToken || { cancelled: false };
    this.state = stateStore.ensureSession(userId);''',
'''    this.cancelToken = opts.cancelToken || { cancelled: false };
    this.pauseToken = opts.pauseToken || null;
    this.sideEffectCalls = this.sideEffectCalls || new Set();
    this.state = stateStore.ensureSession(userId);''',
"persist task controls and duplicate guard across continuation batches")
replace_once("src/agent.js",
'''  finishCancelled(files = []) {''',
'''  async waitWhilePaused() {
    while (this.pauseToken && this.pauseToken.paused && !(this.cancelToken && this.cancelToken.cancelled)) {
      await new Promise((resolve) => this.pauseToken.waiters.push(resolve));
    }
  }

  finishCancelled(files = []) {''',
"add cooperative pause checkpoint")
replace_once("src/agent.js",
'''    for (let roundIndex = 0; roundIndex < rounds; roundIndex += 1) {
      let delta;''',
'''    for (let roundIndex = 0; roundIndex < rounds; roundIndex += 1) {
      await this.waitWhilePaused();
      if (this.cancelToken && this.cancelToken.cancelled) return this.finishCancelled(files);
      let delta;''',
"honour pause and stop before each model round")
replace_once("src/agent.js",
'''      for (const call of calls) {
        if (this.cancelToken && this.cancelToken.cancelled) return this.finishCancelled(files);
        let output;''',
'''      for (const call of calls) {
        await this.waitWhilePaused();
        if (this.cancelToken && this.cancelToken.cancelled) return this.finishCancelled(files);
        let output;''',
"honour pause and stop before every tool action")
replace_once("src/agent.js",
'''          output = await tools.run(this.userId, call);''',
'''          const action = String(call.arguments && call.arguments.action || "").toLowerCase();
          const sideEffecting = call.name === "device" ||
            call.name === "write_file" || call.name === "send_file" ||
            (call.name === "browser" && ["goto", "click", "type", "fill", "login", "flow", "record_start", "record_stop"].includes(action)) ||
            (call.name === "http" && ["POST", "PUT", "PATCH", "DELETE"].includes(String(call.arguments && call.arguments.method || "GET").toUpperCase()));
          const signature = call.name + ":" + JSON.stringify(call.arguments || {});
          if (sideEffecting && this.sideEffectCalls.has(signature)) {
            output = "Duplicate side-effecting action suppressed. Inspect the previous tool result and continue from that verified state; do not submit the same action again.";
          } else {
            if (sideEffecting) this.sideEffectCalls.add(signature);
            if (call.name === "device") await this.emitProgress("🔄 " + persona + " started device action: " + (action || "status") + ".");
            output = await tools.run(this.userId, call, {
              cancelToken: this.cancelToken,
              pauseToken: this.pauseToken,
              progress: (message) => this.emitProgress(message)
            });
          }''',
"pass task controls and deduplicate repeated external actions")

# tools.run must forward options only to handlers that need them.
replace_once("src/tools.js",
'''  device: deviceTools.device,''',
'''  device: (userId, args, options) => deviceTools.device(userId, args, options),''',
"forward task controls into device handler")
replace_once("src/tools.js",
'''async function run(userId, call) {''',
'''async function run(userId, call, options = {}) {''',
"accept task control options in tool dispatcher")
replace_once("src/tools.js",
'''    return await handler(userId, args);''',
'''    return await handler(userId, args, options);''',
"forward task control options to tool handler")

# Remote device task: relay progress, wait long enough for installs, and cancel the actual MCP task.
replace_once("runtime-overrides/device_tools.js",
'''async function remoteDeviceTask(userId, target, args = {}) {''',
'''async function remoteDeviceTask(userId, target, args = {}, options = {}) {''',
"make remote device tasks cancellable")
replace_once("runtime-overrides/device_tools.js",
'''    const taskId = submitted.id;
    if (!taskId) return "error: remote device worker did not return a task ID";
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      const state = await call("get_task", { id: taskId });
      if (state.status === "completed") return String(state.result || "Device action completed.");
      if (state.status === "failed") return "error: device worker failed: " + String(state.error || "unknown error");
    }
    return "Device worker is still processing task " + taskId + ". The task remains queued/running and can be checked without repeating it.";''',
'''    const taskId = submitted.id;
    if (!taskId) return "error: remote device worker did not return a task ID";
    const action = String(args.action || "status").toLowerCase();
    const timeoutMs = action === "install" ? 8 * 60 * 1000 : action === "open_url" ? 4 * 60 * 1000 : 5 * 60 * 1000;
    const deadline = Date.now() + timeoutMs;
    let lastCheckpoint = "";
    if (typeof options.progress === "function") await options.progress("📡 " + (botName === "favour" ? "Favour" : "Mills") + " queued the " + target + " " + action + " action. Worker task: " + taskId + ".");
    while (Date.now() < deadline) {
      if (options.cancelToken && options.cancelToken.cancelled) {
        await call("cancel_task", { task_id: taskId }).catch(() => {});
        return "Task cancelled by the operator. Remote task " + taskId + " was sent a cancellation request.";
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
      const state = await call("get_task", { id: taskId });
      if (state.checkpoint && state.checkpoint !== lastCheckpoint) {
        lastCheckpoint = String(state.checkpoint);
        let detail = lastCheckpoint;
        try {
          const parsed = JSON.parse(lastCheckpoint);
          detail = String(parsed.checkpoint || parsed.progress || parsed.status || detail);
        } catch {}
        if (detail && typeof options.progress === "function") await options.progress("🔄 " + (botName === "favour" ? "Favour" : "Mills") + " update: " + detail.slice(0, 220));
      }
      if (state.status === "completed") {
        const result = String(state.result || "Device action completed.");
        if (typeof options.progress === "function") await options.progress("✅ " + (botName === "favour" ? "Favour" : "Mills") + " completed the " + target + " " + action + " action.");
        return result;
      }
      if (state.status === "failed") {
        if (/cancelled by requester/i.test(String(state.error || ""))) return "Task cancelled by the operator.";
        return "error: device worker failed: " + String(state.error || "unknown error");
      }
    }
    await call("cancel_task", { task_id: taskId }).catch(() => {});
    return "error: remote device task " + taskId + " exceeded its " + Math.round(timeoutMs / 60000) + " minute limit and was cancelled to prevent duplicate execution.";''',
"poll remote device task with progress and cooperative cancellation")
replace_once("runtime-overrides/device_tools.js",
'''async function device(userId, args = {}) {''',
'''async function device(userId, args = {}, options = {}) {''',
"accept progress and cancellation options in device tool")
replace_once("runtime-overrides/device_tools.js",
'''    return remoteDeviceTask(userId, target, args);''',
'''    return remoteDeviceTask(userId, target, args, options);''',
"pass cancellation into remote device queue")
replace_once("runtime-overrides/device_tools.js",
'''  if (target === "android") return android(userId, args);
  return windows(userId, args);''',
'''  if (target === "android") {
    if (typeof options.progress === "function") await options.progress("📱 Android worker started: " + String(args.action || "status") + ".");
    const result = await android(userId, args);
    if (typeof options.progress === "function") await options.progress("📱 Android worker finished: " + String(args.action || "status") + ".");
    return result;
  }
  if (typeof options.progress === "function") await options.progress("🖥️ Windows worker started: " + String(args.action || "status") + ".");
  const result = await windows(userId, args);
  if (typeof options.progress === "function") await options.progress("🖥️ Windows worker finished: " + String(args.action || "status") + ".");
  return result;''',
"report device worker start and finish")

# Worker queue must persist device progress so the controller can relay it.
replace_once("src/mcp_queue.js",
'''            output = await tools.run(userId, { name: "device", arguments: { ...(payload.args || {}), target: payload.target } });''',
'''            const reportDeviceProgress = async (detail) => {
              const checkpoint = JSON.stringify({ status: "running", checkpoint: String(detail || "").slice(0, 2500), updated_at: Date.now() });
              await this.request("/runner/checkpoint", { method: "POST", body: JSON.stringify({ id: task.id, worker, worker_id: workerId, checkpoint }) }).catch((error) => console.error("[mcp] device progress save failed:", error.message));
            };
            await reportDeviceProgress("Worker started " + payload.target + " " + action + ".");
            output = await tools.run(userId, { name: "device", arguments: { ...(payload.args || {}), target: payload.target } }, { progress: reportDeviceProgress });
            await reportDeviceProgress("Worker completed " + payload.target + " " + action + ": " + String(output || "").slice(0, 1000));''',
"persist live device worker progress")

# CAPTCHA grids are not a viable unattended research path; provide a real search fallback.
manual = root / "prompts/tool_manual.txt"
if manual.exists():
    text = manual.read_text(encoding="utf-8")
    marker = "## solving bot challenges"
    if marker in text:
        text = text[:text.index(marker)] + """## search fallback when a site blocks automation

If a search engine shows a CAPTCHA, image grid, or verification wall, do not guess at image cells or keep retrying the blocked page. Report that this route is blocked and switch to another public research route.

For current news, use the Google News RSS endpoint through the http tool:
https://news.google.com/rss/search?q=YOUR_ENCODED_QUERY&hl=en-US&gl=US&ceid=US:en

Replace YOUR_ENCODED_QUERY with a URL-encoded search phrase. Read the RSS titles, publishers, publication dates and article links. Then verify important claims against official company blogs, research papers, release notes, product documentation and direct press releases. Use multiple independent sources, distinguish publication date from event date, and include direct source links.

Do not claim a search failed just because one engine is blocked. Try the RSS route and primary sources. If those routes also fail, report the exact access error and the sources you could still verify. Never invent search results or citations.
"""
        manual.write_text(text, encoding="utf-8")

system = root / "prompts/system_prompt.txt"
if system.exists():
    text = system.read_text(encoding="utf-8")
    addition = """\n\n## research access fallback\nIf an automated search route presents a CAPTCHA or image-grid challenge, do not guess at the images or repeatedly retry the blocked page. Switch to public RSS feeds, official company/research blogs, release notes, documentation and primary sources. For current news, use Google News RSS through the http tool and verify important claims against primary sources. A CAPTCHA on one search engine is not a reason to abandon the research task. State a real access limitation only after alternate routes have been tried.\n"""
    if "## research access fallback" not in text:
        system.write_text(text.rstrip() + addition, encoding="utf-8")

# Static smoke tests are intentionally run after all source transformations.

# Track which channel registered each user, so /stats can distinguish Telegram and WhatsApp.
replace_once("src/users.js",
'''function touch(userId, username = null, firstName = null) {''',
'''function touch(userId, username = null, firstName = null, platform = null) {''',
"track user registration platform")
replace_once("src/users.js",
'''  if (firstName) row.first_name = firstName;
  if (!row.joined_at) row.joined_at = Date.now() / 1000;''',
'''  if (firstName) row.first_name = firstName;
  if (platform) {
    row.platforms = Array.isArray(row.platforms) ? row.platforms : [];
    if (!row.platforms.includes(String(platform))) row.platforms.push(String(platform));
    row.last_platform = String(platform);
  }
  if (!row.joined_at) row.joined_at = Date.now() / 1000;''',
"persist user platform metadata")
replace_once("start.js",
'''users.touch(userId, null, message.pushName);''',
'''users.touch(userId, null, message.pushName, "whatsapp");''',
"label WhatsApp registrations")
replace_once("start.js",
'''users.touch(userId, null, message.firstName || message.username);''',
'''users.touch(userId, null, message.firstName || message.username, "telegram");''',
"label Telegram registrations")
replace_once("start.js",
'''          lines.push(\`\`\${row.id}\`\` \${handle} · \${spent.toLocaleString()} tok\${flag}\`);''',
'''          const platforms = Array.isArray(row.platforms) && row.platforms.length ? row.platforms.join("/") : "legacy";
          lines.push(\`\`\${row.id}\`\` \${handle} · \${platforms} · \${spent.toLocaleString()} tok\${flag}\`);''',
"show user platform in /users")
replace_once("start.js",
'''        const active = ids.filter((id) => (book[id].last_seen || 0) > dayAgo).length;
        await this.control.notify(
          \`*bot stats*\\nusers · \${ids.length}\\nactive today · \${active}\\ntokens this hour · \${total.toLocaleString()}\`
        );''',
'''        const active = ids.filter((id) => (book[id].last_seen || 0) > dayAgo).length;
        const telegramUsers = ids.filter((id) => Array.isArray(book[id].platforms) && book[id].platforms.includes("telegram")).length;
        const whatsappUsers = ids.filter((id) => Array.isArray(book[id].platforms) && book[id].platforms.includes("whatsapp")).length;
        const legacyUsers = ids.filter((id) => !Array.isArray(book[id].platforms) || !book[id].platforms.length).length;
        const allowedWhatsApp = this.allowed.list().length;
        await this.control.notify(
          \`*bot stats*\\nregistered users · \${ids.length}\\nactive last 24h · \${active}\\nTelegram users · \${telegramUsers} (admin-only)\\nWhatsApp users · \${whatsappUsers}\\nlegacy platform unknown · \${legacyUsers}\\nallowed WhatsApp numbers · \${allowedWhatsApp}\\ntokens this hour · \${total.toLocaleString()}\`
        );''',
"report registered users and channel split")

print("Applied Telegram callback controls, cooperative pause/stop, device progress, duplicate-action suppression and CAPTCHA-safe research fallback.")
