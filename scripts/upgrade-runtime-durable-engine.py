#!/usr/bin/env python3
"""Wire the durable task journal and optional companion gateway into the existing Mills Telegram runtime.
This patch runs after the Studio task-control overlay and before provider/runtime finalization."""
from pathlib import Path
import sys

root = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
def read(rel):
    p=root/rel
    if not p.exists(): raise SystemExit("durable integration: missing "+rel)
    return p.read_text(encoding="utf-8")
def write(rel,s): (root/rel).write_text(s,encoding="utf-8")
p="start.js"; s=read(p)
if "this.durableTasks.create(" not in s:
    anchor="    this.activeTelegramTasks.set(userId, activeTaskControl);"
    if anchor not in s: raise SystemExit("durable integration: active Telegram task registration anchor not found")
    insert=anchor+'''
    // Durable task journal: preserve task state across controller restarts.
    if (!this.durableTasks) {
      const { DurableTaskEngine } = require("./src/durable_task_engine");
      this.durableTasks = new DurableTaskEngine();
      const recovered = this.durableTasks.recoverExpired();
      if (recovered) console.log("[tasks] recovered expired worker leases:", recovered);
    }
    const durableOwner = "tg:" + String(userId);
    const durableRecord = this.durableTasks.create({
      owner: durableOwner,
      agent: botName,
      title: String(messageText || "Telegram task").slice(0, 220),
      payload: { platform: "telegram", chat_id: String(chatId), message_id: String(message.message_id || ""), text: String(messageText || "").slice(0, 12000) },
      metadata: { source: "telegram", bot: botName }
    });
    const durableLease = this.durableTasks.claim(durableRecord.id, "telegram:" + botName + ":" + String(userId));
    activeTaskControl.durableTaskId = durableRecord.id;
    activeTaskControl.durableOwner = durableOwner;
    activeTaskControl.durableWorker = "telegram:" + botName + ":" + String(userId);
    activeTaskControl.durableLeaseToken = durableLease && durableLease.lease_token;
    if (activeTaskControl.durableLeaseToken) {
      activeTaskControl.durableHeartbeat = setInterval(() => {
        this.durableTasks.heartbeat(activeTaskControl.durableTaskId, activeTaskControl.durableWorker, activeTaskControl.durableLeaseToken, undefined, "Telegram task is still active");
      }, 30000);
      if (activeTaskControl.durableHeartbeat.unref) activeTaskControl.durableHeartbeat.unref();
    }
    if (process.env.MILLS_COMPANION_TOKEN && !this.companionGateway) {
      try {
        const { createCompanionGateway } = require("./src/companion_gateway");
        this.companionGateway = createCompanionGateway({ engine: this.durableTasks });
        this.companionGateway.listen().then(address => console.log("[companion] gateway listening", address.host + ":" + address.port))
          .catch(error => { console.error("[companion] gateway failed to start:", error.message); this.companionGateway = null; });
      } catch (error) { console.error("[companion] gateway initialization failed:", error.message); }
    }'''
    s=s.replace(anchor,insert,1); write(p,s)
# Add durable progress callback to Agent options.
s=read(p)
needle="          pauseToken: this.activeTelegramTasks.get(userId)?.pauseToken,"
if "durableTasks.checkpoint(" not in s:
    if needle not in s: raise SystemExit("durable integration: Agent pauseToken option anchor missing")
    addition=needle+'''
          progress: async (detail) => {
            const current = this.activeTelegramTasks.get(userId);
            if (current && current.durableTaskId && this.durableTasks) {
              this.durableTasks.heartbeat(current.durableTaskId, current.durableWorker, current.durableLeaseToken, undefined, String(detail || "").slice(0, 260));
              this.durableTasks.checkpoint(current.durableTaskId, current.durableOwner, "agent-progress", { message: String(detail || "").slice(0, 1200) });
            }
            if (detail) await telegram.sendText(chatId, String(detail).slice(0, 3500)).catch(() => {});
          },'''
    s=s.replace(needle,addition,1); write(p,s)
# Persist task completion/cancellation before the in-memory entry is removed.
s=read(p)
needle="const finishedTask = this.activeTelegramTasks && this.activeTelegramTasks.get(userId);"
if "this.durableTasks.cancel(finishedTask.durableTaskId" not in s:
    if needle not in s: raise SystemExit("durable integration: task finalizer anchor missing")
    replacement=needle+'''
            if (finishedTask && finishedTask.durableHeartbeat) clearInterval(finishedTask.durableHeartbeat);
            if (finishedTask && finishedTask.durableTaskId && this.durableTasks) {
              if (finishedTask.cancelToken && finishedTask.cancelToken.cancelled) {
                this.durableTasks.cancel(finishedTask.durableTaskId, finishedTask.durableOwner);
              } else if (finishedTask.durableLeaseToken) {
                this.durableTasks.complete(finishedTask.durableTaskId, finishedTask.durableWorker, finishedTask.durableLeaseToken, { status: "telegram_turn_finished" });
              }
            }'''
    s=s.replace(needle,replacement,1); write(p,s)
# Store pause/stop/continue state transitions in the durable journal.
s=read(p)
s=s.replace('''      task.status = "cancelling";
      await editStatus("🛑 Stop requested.''','''      task.status = "cancelling";
      if (task.durableTaskId && this.durableTasks) this.durableTasks.cancel(task.durableTaskId, task.durableOwner);
      await editStatus("🛑 Stop requested.''',1)
s=s.replace('''      task.status = "pause requested";
      await editStatus("⏸ Pause requested.''','''      task.status = "pause requested";
      if (task.durableTaskId && this.durableTasks) this.durableTasks.checkpoint(task.durableTaskId, task.durableOwner, "pause-requested", {});
      await editStatus("⏸ Pause requested.''',1)
s=s.replace('''        task.status = "running";
        await editStatus("▶️ Continuing''','''        task.status = "running";
        if (task.durableTaskId && this.durableTasks) this.durableTasks.checkpoint(task.durableTaskId, task.durableOwner, "continued", {});
        await editStatus("▶️ Continuing''',1)
write(p,s)
print("Durable task lifecycle integrated into existing Telegram handler.")
