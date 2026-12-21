"use strict";

// Scheduled jobs: something that happens later, or keeps happening, without anybody having to ask again. Why this is the highest-value thing in the list ----------------------------------------------- Every other tool answers a question that was just asked. This one answers the question the person has not asked yet — "remind me at six", "check that every ten minutes", "ping me tomorrow if it is still down". Without it the agent can only ever respond; with it, it can follow up. The two shapes behave differently and the difference matters: at one time. Fires once, then is gone. A reminder. every an interval. Repeats. A watcher. daily a clock time each day. Repeats. A job is a task brief, not a message. When it fires, a subagent reads the brief and does it with tools — so "check whether the deploy finished" actually checks rather than sending a stale sentence written an hour ago. Storage is one file per job under the user's directory, and the scheduler is a timer in the bot process that wakes every 30 seconds and runs whatever is due. A job that was due while the bot was down runs on the next start rather than being silently skipped, which is the failure nobody notices until it matters.


const fs = require("fs");
const path = require("path");

const config = require("./config");
const subagents = require("./subagent");

const TICK_MS = 30000;
const MIN_INTERVAL = 30; // seconds

const MAX_JOBS_PER_USER = 20;

let timer = null;
let onFire = null;

function folder(userId) {
  const dir = path.join(config.userDir(userId), "cron");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function fileFor(userId, id) {
  return path.join(folder(userId), `${id}.json`);
}

function readAll(userId) {
  const dir = folder(userId);
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")));
    } catch {
      // a half-written file is skipped, not fatal

    }
  }
  return out.sort((a, b) => (a.next_run || 0) - (b.next_run || 0));
}

function write(userId, job) {
  const file = fileFor(userId, job.id);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(job, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return job;
}

function remove(userId, id) {
  try {
    fs.unlinkSync(fileFor(userId, id));
    return true;
  } catch {
    return false;
  }
}

// Work out when a job should run next. `at` is an absolute time. `every` is seconds from now. `daily` is a clock time today, or tomorrow if it has already passed — which is the behaviour anyone means when they say "every day at nine" at half past nine.

function nextRun(job, from = Date.now()) {
  if (job.schedule === "at") return job.at;
  if (job.schedule === "every") return from + job.every * 1000;
  if (job.schedule === "daily") {
    const [hours, minutes] = String(job.daily).split(":").map(Number);
    const next = new Date(from);
    next.setHours(hours || 0, minutes || 0, 0, 0);
    if (next.getTime() <= from) next.setDate(next.getDate() + 1);
    return next.getTime();
  }
  return null;
}

// A human way of saying when.

function describe(job) {
  if (job.schedule === "at") {
    return `once at ${new Date(job.at).toISOString().replace("T", " ").slice(0, 16)} UTC`;
  }
  if (job.schedule === "every") {
    const seconds = job.every;
    if (seconds < 90) return `every ${seconds}s`;
    if (seconds < 5400) return `every ${Math.round(seconds / 60)} min`;
    return `every ${Math.round(seconds / 3600)} h`;
  }
  if (job.schedule === "daily") return `every day at ${job.daily}`;
  return "unknown schedule";
}

function create(userId, args) {
  const task = String(args.task || args.message || "").trim();
  if (!task) {
    return {
      ok: false,
      error:
        "give a task: what should happen when this fires? write it as an instruction " +
        "to yourself, because a fresh worker reads it with no memory of this conversation.",
    };
  }

  const existing = readAll(userId);
  if (existing.length >= MAX_JOBS_PER_USER) {
    return {
      ok: false,
      error: `you already have ${existing.length} scheduled jobs, which is the cap. remove one first.`,
    };
  }

  let schedule;
  let at = null;
  let every = null;
  let daily = null;

  if (args.at) {
    // an ISO time, or a relative one in minutes from now

    const raw = String(args.at).trim();
    const parsed = Date.parse(raw.endsWith("Z") || /[+-]\d\d:?\d\d$/.test(raw) ? raw : `${raw}Z`);
    if (!Number.isFinite(parsed)) {
      return { ok: false, error: `I cannot read "${raw}" as a time. use ISO, e.g. 2026-10-24T18:00:00Z` };
    }
    if (parsed <= Date.now()) {
      return { ok: false, error: "that time has already passed." };
    }
    schedule = "at";
    at = parsed;
  } else if (args.every || args.seconds) {
    const seconds = Number(args.every || args.seconds);
    if (!Number.isFinite(seconds) || seconds < MIN_INTERVAL) {
      return { ok: false, error: `the shortest interval is ${MIN_INTERVAL} seconds.` };
    }
    schedule = "every";
    every = Math.round(seconds);
  } else if (args.daily) {
    const value = String(args.daily).trim();
    if (!/^\d{1,2}:\d{2}$/.test(value)) {
      return { ok: false, error: "daily wants a clock time like 09:30, 24-hour." };
    }
    schedule = "daily";
    daily = value;
  } else {
    return {
      ok: false,
      error:
        "say when: `at` an ISO time, `every` a number of seconds, or `daily` a clock time.",
    };
  }

  const id = `job-${Date.now().toString(36)}`;
  const job = {
    id,
    task,
    schedule,
    at,
    every,
    daily,
    created: Date.now(),
    runs: 0,
    next_run: null,
  };
  job.next_run = nextRun(job);

  write(userId, job);

  return {
    ok: true,
    id,
    when: describe(job),
    next: new Date(job.next_run).toISOString(),
    note:
      `scheduled ${id}, ${describe(job)}. it runs as a fresh worker with its own ` +
      "conversation, so the task has to stand on its own.",
  };
}

function list(userId) {
  const jobs = readAll(userId);
  return {
    ok: true,
    count: jobs.length,
    jobs: jobs.map((job) => ({
      id: job.id,
      when: describe(job),
      next: job.next_run ? new Date(job.next_run).toISOString() : null,
      runs: job.runs || 0,
      task: job.task.slice(0, 160),
      last_result: job.last_result ? String(job.last_result).slice(0, 200) : null,
    })),
  };
}

function cancel(userId, id) {
  if (!id) return { ok: false, error: "which job? give an id" };
  const gone = remove(userId, id);
  return gone
    ? { ok: true, note: `cancelled ${id}` }
    : { ok: false, error: `no job called ${id}` };
}

// Run every job that is due, for every user. Called by the tick. A one-time job is removed after it fires; a repeating one gets its next run computed from now, not from when it was supposed to fire — otherwise a job that was due while the bot was down would fire repeatedly to "catch up", which is never what anyone wants.

function due(userId) {
  const now = Date.now();
  return readAll(userId).filter((job) => job.next_run && job.next_run <= now);
}

function fire(userId, job) {
  const started = Date.now();

  // the work happens in a subagent, so a slow job cannot block the scheduler

  const result = subagents.spawn(
    userId,
    {
      task:
        `This is a scheduled job that fired (${describe(job)}). Do it now and report ` +
        `the outcome in a few lines.\n\n--- the job ---\n\n${job.task}`,
      role: "executor",
      timeout: Math.max(120, Math.min(1800, job.every ? Math.floor(job.every * 0.8) : 600)),
    },
    null
  );

  job.runs = (job.runs || 0) + 1;
  job.last_run = started;
  job.last_result = result.ok ? `ran as ${result.id}` : `could not run: ${result.error}`;

  if (job.schedule === "at") {
    remove(userId, job.id);
    return { ...job, fired: true, removed: true };
  }

  job.next_run = nextRun(job);
  write(userId, job);
  return { ...job, fired: true };
}

// Start the clock. `handler` is called with (userId, job) for each due job and is expected to do whatever the job needs. The bot passes one that fires a subagent and messages the person; the tests pass one that just records.

function start(handler, usersFn) {
  onFire = handler;
  if (timer) return;

  timer = setInterval(async () => {
    let users = [];
    try {
      users = usersFn ? usersFn() : [];
    } catch {
      users = [];
    }

    for (const userId of users) {
      for (const job of due(userId)) {
        try {
          const fired = fire(userId, job);
          if (onFire) await onFire(userId, fired);
        } catch (err) {
          // one broken job must not stop the others

          job.last_result = `error: ${err.message}`;
          job.next_run = nextRun(job, Date.now());
          try {
            write(userId, job);
          } catch {
            // nothing more to do

          }
        }
      }
    }
  }, TICK_MS);

  if (timer.unref) timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  create,
  list,
  cancel,
  due,
  fire,
  start,
  stop,
  readAll,
  describe,
  nextRun,
  TICK_MS,
  MIN_INTERVAL,
};
