"use strict";

// Subagents: a second worker that runs a job while the conversation carries on. The problem this solves is real and annoying. A task like "scan these forty hosts and tell me what is open" takes minutes. Run inline, the turn blocks for minutes, the person gets "still working on your last message", and the lock means they cannot even ask a question while they wait. Run as a subagent, the main turn answers immediately and the result arrives when it is ready. How it works ------------ A subagent is a child process running `runner.js` with its own Agent, its own session on the upstream account, and the same tool set minus this tool — so a subagent cannot spawn subagents and fork the work forever. State lives on disk under the user's directory, not in memory, because the parent may finish its turn long before the child does and the process that started it may be gone by then. So: subagents/<id>/job.json what it was asked, and its status subagents/<id>/log.txt everything it has done subagents/<id>/result.txt the final answer, once there is one The parent polls those files. Nothing is shared in memory between the two processes, which is also why a crash in one cannot take the other down.


const fs = require("fs");
const path = require("path");
const { spawn: spawnProcess } = require("child_process");

const config = require("./config");
const { waitFor } = require("./subagent_wait");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const RUNNER = path.join(__dirname, "subagent_runner.js");
const MAX_JOBS = 3;
const DEFAULT_TIMEOUT = 900; // seconds


// A delegation fans out to at most this many workers. Two is the number that was

// asked for, and it is also the number a small box can actually run: each worker

// is its own process with its own browser-capable tool set.

const MAX_FANOUT = 2;

function folder(userId) {
  const dir = path.join(config.userDir(userId), "subagents");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function jobDir(userId, id) {
  return path.join(folder(userId), id);
}

function readJob(userId, id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(jobDir(userId, id), "job.json"), "utf8"));
  } catch {
    return null;
  }
}

function writeJob(userId, id, job) {
  const dir = jobDir(userId, id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "job.json");
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(job, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

// Is the process for this job still alive?

function alive(job) {
  if (!job || !job.pid) return false;
  try {
    process.kill(job.pid, 0);
    return true;
  } catch {
    return false;
  }
}

function list(userId) {
  const dir = folder(userId);
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const job = readJob(userId, name);
    if (!job) continue;
    // a job whose process died without writing a result is finished, not running

    if (job.status === "running" && !alive(job)) {
      job.status = "died";
      writeJob(userId, name, job);
    }
    out.push(job);
  }
  return out.sort((a, b) => (b.started || 0) - (a.started || 0));
}

function running(userId) {
  return list(userId).filter((job) => job.status === "running");
}

// Start a job. `task` is the whole brief. The child has no memory of this conversation, so a thin task produces a confused worker — say what to do, what it has to work with, and what the answer should look like.

function spawn(userId, args, client) {
  const task = String(args.task || "").trim();
  if (!task) return { ok: false, error: "give a task: what should the subagent do?" };

  const jobs = running(userId);
  if (jobs.length >= MAX_JOBS) {
    return {
      ok: false,
      error:
        `you already have ${jobs.length} subagents running (${jobs
          .map((job) => job.id)
          .join(", ")}). check one with action "status", or wait for one to finish.`,
    };
  }

  const id = `sa-${Date.now().toString(36)}`;
  const timeout = Math.max(30, Math.min(3600, Number(args.timeout) || DEFAULT_TIMEOUT));

  const job = {
    id,
    task,
    status: "running",
    started: Date.now() / 1000,
    pid: null,
    timeout,
    role: String(args.role || "researcher"),
  };
  writeJob(userId, id, job);

  // The child inherits this process's environment, which already has the

  // credentials loaded from .env. It does not need them passed again — and

  // passing them again would mean a copy of the secrets in a command line,

  // which is visible in `ps` to every other user on the box.

  const payload = {
    userId: String(userId),
    jobId: id,
    task,
    role: job.role,
  };

  let child;
  try {
    child = spawnProcess(process.execPath, [RUNNER], {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        VEX_SUBAGENT: JSON.stringify(payload),
        VEX_JOB_ID: id,
      },
    });
  } catch (err) {
    job.status = "failed";
    job.error = `could not start the worker: ${err.message}`;
    writeJob(userId, id, job);
    return { ok: false, error: job.error };
  }

  const logFile = path.join(jobDir(userId, id), "log.txt");
  const log = fs.createWriteStream(logFile, { flags: "a" });
  child.stdout.pipe(log);
  child.stderr.pipe(log);

  job.pid = child.pid;
  writeJob(userId, id, job);

  // the parent must not wait on it: that is the whole point

  child.unref();

  // a timeout that kills the child, so a wedged job cannot run for ever

  const timer = setTimeout(() => {
    try {
      process.kill(child.pid, "SIGKILL");
    } catch {
      // already gone

    }
    const current = readJob(userId, id);
    if (current && current.status === "running") {
      current.status = "timeout";
      writeJob(userId, id, current);
    }
  }, timeout * 1000);
  if (timer.unref) timer.unref();

  return {
    ok: true,
    id,
    pid: child.pid,
    note:
      `started ${id} in the background. it has its own workspace and its own ` +
      "conversation, so it cannot see this chat — everything it needs is in the task. " +
      `check it with {"name":"subagent","arguments":{"action":"status","id":"${id}"}}`,
  };
}

// Fan a big task out to two workers, wait for both, and bring the answers back. This is the whole orchestrator cycle in one call, and it exists because the alternative — spawn, spawn, poll, poll, poll — is four round trips the model has to get right, and it usually gets the last one wrong by giving up early. What it does NOT do is judge. It cannot decide whether two answers agree, or which one is better. So it returns them side by side with a note about disagreement, and the model writes the final result. That split is deliberate: the mechanical part is reliable, the judgement part stays where judgement is.

async function delegate(userId, args) {
  const tasks = Array.isArray(args.tasks) ? args.tasks : null;
  if (!tasks || !tasks.length) {
    return {
      ok: false,
      error:
        "give `tasks`: one brief per worker. split the job yourself and put each " +
        "slice in the array — the workers cannot see this conversation.",
    };
  }

  if (tasks.length > MAX_FANOUT) {
    return {
      ok: false,
      error: `at most ${MAX_FANOUT} workers. you gave ${tasks.length}. merge the slices.`,
    };
  }

  const busy = running(userId).length;
  if (busy + tasks.length > MAX_JOBS) {
    return {
      ok: false,
      error:
        `${busy} subagent(s) already running, and ${tasks.length} more would pass the ` +
        `cap of ${MAX_JOBS}. check them with action "status" first.`,
    };
  }

  const started = [];
  for (let index = 0; index < tasks.length; index += 1) {
    const brief = String(tasks[index] || "").trim();
    if (!brief) continue;
    const result = spawn(
      userId,
      {
        task: brief,
        role: args.role || "researcher",
        timeout: args.timeout || 600,
      },
      null
    );
    if (result.ok) started.push(result.id);
  }

  if (!started.length) {
    return { ok: false, error: "none of those briefs could be started" };
  }

  const timeout = Math.max(30, Math.min(1800, Number(args.wait) || 420));
  const results = await waitFor(userId, started, timeout);

  const finished = results.filter((row) => row.status === "done");
  const stillGoing = results.filter((row) => row.status === "running");
  const failed = results.filter((row) => row.status !== "done" && row.status !== "running");

  return {
    ok: true,
    workers: started,
    finished: finished.length,
    still_running: stillGoing.length,
    failed: failed.length,
    results: results.map((row) => ({
      id: row.id,
      status: row.status,
      answer: String(row.result || "").slice(0, 6000),
      error: row.error || null,
      note: row.note || null,
    })),
    next:
      stillGoing.length
        ? "some workers are still going. ask for them again with action status, or " +
          "start writing up the ones that came back."
        : "all workers are back. read both answers, reconcile them — say where they " +
          "disagree rather than picking one silently — then give the person the result.",
  };
}

// How a job is doing.

function status(userId, id) {
  if (!id) {
    const jobs = list(userId);
    if (!jobs.length) return { ok: true, jobs: [], note: "no subagents have been started" };
    return {
      ok: true,
      jobs: jobs.map((job) => ({
        id: job.id,
        status: job.status,
        role: job.role,
        seconds: Math.round((Date.now() / 1000) - job.started),
        task: job.task.slice(0, 120),
      })),
    };
  }

  const job = readJob(userId, id);
  if (!job) return { ok: false, error: `no subagent called ${id}` };

  if (job.status === "running" && !alive(job)) {
    job.status = "died";
    writeJob(userId, id, job);
  }

  const out = {
    ok: true,
    id: job.id,
    status: job.status,
    role: job.role,
    seconds: Math.round((Date.now() / 1000) - job.started),
    task: job.task,
  };

  try {
    const result = fs.readFileSync(path.join(jobDir(userId, id), "result.txt"), "utf8");
    if (result.trim()) out.result = result.slice(0, 8000);
  } catch {
    // no result yet

  }

  if (job.status === "failed" && job.error) out.error = job.error;

  // the tail of the log is what tells you whether a running job is working or

  // stuck, so it goes with the status rather than needing a second call

  try {
    const log = fs.readFileSync(path.join(jobDir(userId, id), "log.txt"), "utf8");
    const lines = log.trim().split("\n");
    out.recent = lines.slice(-12).join("\n").slice(0, 2000);
  } catch {
    out.recent = "";
  }

  if (job.status === "running") {
    out.note = "still working. ask again in a bit, or carry on with something else.";
  }

  return out;
}

// Say something to a running worker. The write is to a file the worker reads between tool rounds. It is not a message queue and it does not interrupt a tool that is already running — the instruction lands on the next round, which is the right granularity: a worker half way through a scan should finish the scan before changing course.

async function say(userId, id, text, waitSeconds = 25) {
  if (!id) return { ok: false, error: "which subagent? give its id" };
  const body = String(text || "").trim();
  if (!body) return { ok: false, error: "nothing to say" };

  const job = readJob(userId, id);
  if (!job) return { ok: false, error: `no subagent called ${id}` };
  if (job.status !== "running") {
    return {
      ok: false,
      error: `${id} is ${job.status}, so there is nothing to steer. its answer is in the result.`,
    };
  }

  const dir = jobDir(userId, id);
  const repliesFile = path.join(dir, "replies.txt");

  // remember where the replies file ended, so only what the worker says next is

  // returned — not everything it has ever said

  let mark = 0;
  try {
    mark = fs.statSync(repliesFile).size;
  } catch {
    mark = 0;
  }

  try {
    fs.appendFileSync(path.join(dir, "steer.txt"), `${body}\n`, "utf8");
  } catch (err) {
    return { ok: false, error: `could not reach ${id}: ${err.message}` };
  }

  // Wait for the worker to pick it up. A worker mid-tool-call will not answer

  // instantly, so this polls rather than guessing at a delay — and it gives up

  // quietly, because "it is still busy" is a real answer too.

  const deadline = Date.now() + Math.max(0, Math.min(120, Number(waitSeconds) || 0)) * 1000;
  while (Date.now() < deadline) {
    await sleep(1000);
    try {
      const now = fs.statSync(repliesFile).size;
      if (now > mark) {
        const all = fs.readFileSync(repliesFile, "utf8");
        const fresh = all
          .slice(mark)
          .split("\n---\n")
          .map((part) => part.trim())
          .filter(Boolean)
          .join("\n\n");
        if (fresh) {
          return {
            ok: true,
            id,
            reply: fresh,
            note: "this is what the worker said back. pass it on in your own words.",
          };
        }
        mark = now;
      }
    } catch {
      // keep waiting

    }
  }

  return {
    ok: true,
    id,
    reply: null,
    note: `${id} is still busy and has not answered yet. the instruction is with it — ` +
      `check again with action status, or carry on and mention it when it lands.`,
  };
}

// Stop one, or all of them.

function stop(userId, id) {
  const jobs = id ? [readJob(userId, id)].filter(Boolean) : running(userId);
  if (!jobs.length) return { ok: false, error: id ? `no subagent called ${id}` : "nothing running" };

  const stopped = [];
  for (const job of jobs) {
    try {
      if (job.pid) process.kill(job.pid, "SIGKILL");
      stopped.push(job.id);
    } catch {
      // already gone

    }
    job.status = "stopped";
    writeJob(userId, job.id, job);
  }

  return { ok: true, stopped, note: `stopped ${stopped.join(", ")}` };
}

// Throw the files away.

function clean(userId, id) {
  const jobs = id ? [readJob(userId, id)].filter(Boolean) : list(userId);
  const removed = [];
  for (const job of jobs) {
    if (job.status === "running") continue;
    try {
      fs.rmSync(jobDir(userId, job.id), { recursive: true, force: true });
      removed.push(job.id);
    } catch {
      // already gone

    }
  }
  return { ok: true, removed, note: removed.length ? `cleaned ${removed.join(", ")}` : "nothing to clean" };
}

module.exports = {
  spawn,
  delegate,
  say,
  status,
  stop,
  list,
  clean,
  running,
  waitFor,
  MAX_JOBS,
  MAX_FANOUT,
  DEFAULT_TIMEOUT,
};
