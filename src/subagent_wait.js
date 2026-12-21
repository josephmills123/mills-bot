// Waiting for subagents, and the orchestrator that fans out and reviews. The shape the person asked for ----------------------------- A big task should not be one long serial grind. It should be: 1. split it into two slices 2. give one to each worker, in parallel 3. wait for both 4. read both answers 5. reconcile them into one result, noting where they disagree Steps 1 and 5 are judgement, and they stay with the model. Steps 2 and 3 are mechanics, and they live here. The tool does not try to be clever about the split — it takes what the model wrote and runs it. Why the wait is bounded and reported honestly --------------------------------------------- A worker that never finishes must not hang the turn for ever. `waitFor` polls with a deadline and returns whatever state each job is in when it expires, so the caller can say "one came back, one is still going" instead of nothing.


const fs = require("fs");
const path = require("path");

const config = require("./config");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readResult(userId, id) {
  try {
    const file = path.join(config.userDir(userId), "subagents", id, "result.txt");
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

function readJobFile(userId, id) {
  try {
    const file = path.join(config.userDir(userId), "subagents", id, "job.json");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// Block until these jobs are finished, or the deadline passes. Returns one row per job: its final status and its answer if it produced one. A job still running at the deadline comes back as `running` with whatever the log tail shows, which is enough to decide whether to wait longer or kill it.

async function waitFor(userId, ids, timeoutSeconds = 300) {
  const deadline = Date.now() + Math.max(5, timeoutSeconds) * 1000;
  const wanted = [...new Set(ids.filter(Boolean))];
  const done = new Map();

  while (Date.now() < deadline && done.size < wanted.length) {
    for (const id of wanted) {
      if (done.has(id)) continue;
      const job = readJobFile(userId, id);
      if (!job) {
        done.set(id, { id, status: "missing", result: "" });
        continue;
      }
      if (job.status !== "running") {
        done.set(id, { id, status: job.status, result: readResult(userId, id), error: job.error || null });
      }
    }
    if (done.size < wanted.length) await sleep(1500);
  }

  // anything still going gets its current state rather than being dropped

  return wanted.map(
    (id) =>
      done.get(id) || {
        id,
        status: "running",
        result: readResult(userId, id),
        note: "still working when the wait expired",
      }
  );
}

module.exports = { waitFor, readResult, readJobFile };
