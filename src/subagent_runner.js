"use strict";

// The child process behind a subagent. Not called by the bot — started by subagent.js with the brief in VEX_SUBAGENT. It has no memory of the conversation that spawned it, and it should not: it gets one task, does it, writes an answer, exits. Everything it needs has to be in the brief, because there is no chat history to fall back on. The result is written to result.txt next to its job.json, and the parent picks it up from there. A crash writes the reason instead, so the parent never sits waiting on a file that will not appear.


const fs = require("fs");
const path = require("path");

const config = require("./config");
const { Client } = require("./client");
const { Agent } = require("./agent");
const auth = require("./auth");

const payload = (() => {
  try {
    return JSON.parse(process.env.VEX_SUBAGENT || "{}");
  } catch {
    return {};
  }
})();

function say(line) {
  process.stdout.write(`${new Date().toISOString()} ${line}\n`);
}

async function main() {
  const { userId, task, role } = payload;
  if (!userId || !task) {
    say("missing userId or task — nothing to do");
    process.exit(2);
  }

  // The parent hands over the job id explicitly. Falling back to "newest folder"

  // would put the result in the wrong job whenever two were started together,

  // which is exactly when a subagent is most useful.

  const dir = path.join(config.userDir(userId), "subagents", process.env.VEX_JOB_ID || "unknown");
  fs.mkdirSync(dir, { recursive: true });

  const writeResult = (text) => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "result.txt"), String(text || ""), "utf8");
    } catch (err) {
      say(`could not write the result: ${err.message}`);
    }
  };

  const finish = (status, extra = "") => {
    try {
      const file = path.join(dir, "job.json");
      const job = JSON.parse(fs.readFileSync(file, "utf8"));
      job.status = status;
      job.ended = Date.now() / 1000;
      if (extra) job.error = extra;
      fs.writeFileSync(file, JSON.stringify(job, null, 2), "utf8");
    } catch {
      // the parent will notice the process is gone

    }
  };

  try {
    // its own session on the same account, so the work is the operator's and not

    // a stranger's

    const credentials = auth.load();
    if (!credentials) {
      say("no upstream credentials available");
      writeResult("I could not start: no upstream account is configured.");
      finish("failed", "no credentials");
      return;
    }

    const client = new Client(credentials);

    const brief =
      `You are a subagent. Someone handed you one job and is waiting on the answer.\n\n` +
      `You cannot see their conversation, so everything you need is here. Do the work ` +
      `with your tools, then answer in plain prose: the result, and anything the ` +
      `person needs to know about it. Do not ask a question back — there is nobody to ` +
      `answer it. If you are blocked, say exactly what blocked you and what you tried.\n\n` +
      `role: ${role || "researcher"}\n\n` +
      `--- the task ---\n\n${task}`;

    // the steer file is the channel the parent writes to while this runs

    const steerFile = path.join(dir, "steer.txt");
    try {
      fs.writeFileSync(steerFile, "", "utf8");
    } catch {
      // no channel; the job still runs

    }

    // Anything the worker says in reply to a message from the person goes here.

    // The parent reads it, so chatting with a running subagent gets an answer

    // instead of silence until the job ends.

    const repliesFile = path.join(dir, "replies.txt");
    try {
      fs.writeFileSync(repliesFile, "", "utf8");
    } catch {
      // the job still runs

    }

    const agent = new Agent(client, userId, {
      steerFile,
      out: (chunk) => {
        const text = String(chunk || "").trim();
        if (!text) return;
        try {
          fs.appendFileSync(repliesFile, `${text}\n---\n`, "utf8");
        } catch {
          // nothing to do about it

        }
      },
    });
    const { text } = await agent.turn(brief);

    say(`done: ${String(text || "").slice(0, 200)}`);
    writeResult(text || "(the subagent finished without an answer)");
    finish("done");
  } catch (err) {
    const message = `${err && err.message ? err.message : err}`;
    say(`failed: ${message}`);
    writeResult(`The subagent failed: ${message}`);
    finish("failed", message);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    say(`fatal: ${err && err.message ? err.message : err}`);
    process.exit(1);
  });
