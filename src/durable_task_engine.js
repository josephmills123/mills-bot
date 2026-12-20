"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const TRANSITIONS = {
  queued: new Set(["running", "cancelled", "failed"]),
  running: new Set(["paused", "waiting_approval", "completed", "failed", "cancelled", "queued"]),
  paused: new Set(["running", "cancelled", "failed"]),
  waiting_approval: new Set(["running", "cancelled", "failed"]),
  completed: new Set(), failed: new Set(), cancelled: new Set()
};

class DurableTaskEngine {
  constructor(options = {}) {
    this.file = path.resolve(options.file || process.env.MILLS_TASK_STORE || path.join(process.cwd(), "data", "durable-tasks.json"));
    this.leaseMs = Math.max(15000, Number(options.leaseMs || 120000));
    this.maxTasks = Math.max(100, Number(options.maxTasks || 5000));
    this.state = { version: 1, tasks: {}, approvals: {}, events: [] };
    this.load();
  }
  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (parsed && parsed.version === 1 && parsed.tasks && parsed.approvals) this.state = parsed;
    } catch (error) {
      if (error.code !== "ENOENT") throw new Error("Cannot load durable task store: " + error.message);
    }
  }
  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + "." + process.pid + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
  event(task, type, detail = {}) {
    this.state.events.push({ id: crypto.randomUUID(), task_id: task && task.id || null, type, at: new Date().toISOString(), detail });
    if (this.state.events.length > 2000) this.state.events.splice(0, this.state.events.length - 2000);
  }
  transition(task, next, detail = {}) {
    if (!TRANSITIONS[task.status] || !TRANSITIONS[task.status].has(next)) throw new Error("Invalid task transition: " + task.status + " -> " + next);
    task.status = next; task.updated_at = new Date().toISOString();
    if (TERMINAL.has(next)) { task.lease = null; task.finished_at = task.updated_at; }
    this.event(task, "status", { status: next, ...detail }); this.persist(); return this.publicTask(task);
  }
  publicTask(task) {
    const { payload, ...safe } = task;
    return { ...safe, payload };
  }
  create(input = {}) {
    const id = String(input.id || crypto.randomUUID());
    if (this.state.tasks[id]) return this.publicTask(this.state.tasks[id]);
    const now = new Date().toISOString();
    const task = {
      id, owner: String(input.owner || "operator"), agent: String(input.agent || "mills"),
      title: String(input.title || input.task || "Untitled task").slice(0, 240),
      payload: input.payload ?? null, status: "queued", created_at: now, updated_at: now,
      finished_at: null, progress: 0, progress_note: "Queued", checkpoints: [],
      attempts: 0, max_attempts: Math.max(1, Math.min(10, Number(input.max_attempts || 3))),
      lease: null, approval_ids: [], metadata: input.metadata || {}
    };
    this.state.tasks[id] = task; this.event(task, "created"); this.trim(); this.persist(); return this.publicTask(task);
  }
  trim() {
    const entries = Object.values(this.state.tasks).sort((a,b) => b.created_at.localeCompare(a.created_at));
    for (const task of entries.slice(this.maxTasks)) if (TERMINAL.has(task.status)) delete this.state.tasks[task.id];
  }
  get(id, owner) {
    const task = this.state.tasks[String(id)];
    if (!task || (owner && task.owner !== String(owner))) return null;
    return this.publicTask(task);
  }
  list(owner, limit = 50) {
    return Object.values(this.state.tasks).filter(t => !owner || t.owner === String(owner))
      .sort((a,b) => b.updated_at.localeCompare(a.updated_at)).slice(0, Math.max(1, Math.min(200, Number(limit)||50))).map(t => this.publicTask(t));
  }
  claim(id, worker) {
    const task = this.state.tasks[String(id)];
    if (!task || !["queued", "running"].includes(task.status)) return null;
    if (task.lease && Date.parse(task.lease.expires_at) > Date.now() && task.lease.worker !== String(worker)) return null;
    if (task.status === "queued") task.status = "running";
    task.attempts += 1; task.lease = { worker: String(worker), token: crypto.randomBytes(24).toString("hex"), expires_at: new Date(Date.now()+this.leaseMs).toISOString() };
    task.updated_at = new Date().toISOString(); this.event(task, "claimed", { worker: String(worker), attempt: task.attempts }); this.persist();
    return { task: this.publicTask(task), lease_token: task.lease.token };
  }
  heartbeat(id, worker, token, progress, note) {
    const task = this.state.tasks[String(id)];
    if (!this.validLease(task, worker, token)) return false;
    task.lease.expires_at = new Date(Date.now()+this.leaseMs).toISOString();
    if (Number.isFinite(Number(progress))) task.progress = Math.max(task.progress, Math.min(99, Number(progress)));
    if (note) task.progress_note = String(note).slice(0, 300);
    task.updated_at = new Date().toISOString(); this.event(task, "heartbeat", { progress: task.progress, note: task.progress_note }); this.persist(); return true;
  }
  validLease(task, worker, token) {
    return !!(task && task.lease && task.lease.worker === String(worker) && task.lease.token === String(token) && Date.parse(task.lease.expires_at) > Date.now());
  }
  checkpoint(id, owner, label, data = {}) {
    const task = this.state.tasks[String(id)];
    if (!task || task.owner !== String(owner) || TERMINAL.has(task.status)) return null;
    const item = { id: crypto.randomUUID(), label: String(label || "checkpoint").slice(0, 180), at: new Date().toISOString(), data };
    task.checkpoints.push(item); if (task.checkpoints.length > 100) task.checkpoints.shift();
    task.updated_at = item.at; this.event(task, "checkpoint", { checkpoint_id: item.id, label: item.label }); this.persist(); return item;
  }
  requestApproval(id, owner, action, details = {}) {
    const task = this.state.tasks[String(id)];
    if (!task || task.owner !== String(owner) || TERMINAL.has(task.status)) return null;
    const approval = { id: crypto.randomUUID(), task_id: task.id, owner: task.owner, action: String(action).slice(0,160), details, status: "pending", created_at: new Date().toISOString(), resolved_at: null };
    this.state.approvals[approval.id] = approval; task.approval_ids.push(approval.id);
    if (task.status === "running") task.status = "waiting_approval";
    task.updated_at = approval.created_at; this.event(task, "approval_requested", { approval_id: approval.id, action: approval.action }); this.persist(); return { ...approval };
  }
  resolveApproval(id, owner, decision) {
    const approval = this.state.approvals[String(id)];
    if (!approval || approval.owner !== String(owner) || approval.status !== "pending") return null;
    if (!["approved", "rejected"].includes(decision)) throw new Error("Decision must be approved or rejected");
    approval.status = decision; approval.resolved_at = new Date().toISOString();
    const task = this.state.tasks[approval.task_id];
    if (task) {
      const pending = task.approval_ids.some(key => this.state.approvals[key]?.status === "pending");
      if (!pending && task.status === "waiting_approval") task.status = decision === "approved" ? "running" : "cancelled";
      task.updated_at = approval.resolved_at; this.event(task, "approval_resolved", { approval_id: approval.id, decision });
    }
    this.persist(); return { ...approval };
  }
  cancel(id, owner) {
    const task = this.state.tasks[String(id)];
    if (!task || task.owner !== String(owner) || TERMINAL.has(task.status)) return null;
    return this.transition(task, "cancelled", { reason: "operator_request" });
  }
  complete(id, worker, token, result) {
    const task = this.state.tasks[String(id)];
    if (!this.validLease(task, worker, token)) return false;
    task.result = result ?? null; task.progress = 100; task.progress_note = "Completed";
    this.transition(task, "completed"); return true;
  }
  fail(id, worker, token, error) {
    const task = this.state.tasks[String(id)];
    if (!this.validLease(task, worker, token)) return false;
    task.error = String(error || "Worker failed").slice(0, 1000);
    if (task.attempts < task.max_attempts) {
      task.status = "queued"; task.lease = null; task.updated_at = new Date().toISOString();
      this.event(task, "retry_queued", { error: task.error }); this.persist();
    } else this.transition(task, "failed", { error: task.error });
    return true;
  }
  recoverExpired() {
    let recovered = 0;
    for (const task of Object.values(this.state.tasks)) {
      if (task.lease && Date.parse(task.lease.expires_at) <= Date.now() && task.status === "running") {
        task.lease = null; task.status = task.attempts < task.max_attempts ? "queued" : "failed";
        task.updated_at = new Date().toISOString(); this.event(task, "lease_expired", { status: task.status }); recovered++;
      }
    }
    if (recovered) this.persist(); return recovered;
  }
}
module.exports = { DurableTaskEngine };