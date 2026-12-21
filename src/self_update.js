"use strict";

// Updating the bot from inside the bot.
//
// The operator's old bot could pull its own new code and come back up. This one
// could not: the shell runs jailed inside a workspace that does not even mount
// the bot's source, so `git pull` was impossible and a restart was a one-way
// exit. This module is the narrow, admin-only door for that: it works on the
// bot's own checkout, never on anything the model names, and it refuses to
// restart into code that fails its own tests.
//
// Restarting relies on the supervisor in the launch script: the process exits
// with RESTART_CODE and the loop starts it again. A plain exit still stops the
// bot, so nothing about normal shutdown changes.

const { execFile } = require("child_process");
const path = require("path");

const config = require("./config");

const RESTART_CODE = 42;
const GIT_TIMEOUT = 120000;
const NPM_TIMEOUT = 300000;

function run(cmd, args, { cwd = config.ROOT, timeout = GIT_TIMEOUT, env = process.env } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: 8 * 1024 * 1024, env }, (error, stdout, stderr) => {
      const out = [stdout, stderr].filter(Boolean).join("\n").trim();
      resolve({ ok: !error, code: error ? error.code || 1 : 0, out: out.slice(-4000) });
    });
  });
}

async function gitStatus() {
  const branch = await run("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
  const head = await run("git", ["log", "-1", "--oneline"]);
  const dirty = await run("git", ["status", "--porcelain"]);
  return {
    branch: branch.out || "?",
    head: head.out || "?",
    dirty: Boolean(dirty.out),
    dirtyFiles: dirty.out ? dirty.out.split("\n").slice(0, 20) : [],
  };
}

// Pull the configured branch, install any new dependencies, and run the tests.
// Nothing is applied by force: a dirty checkout or a failing test stops it.
async function pull() {
  const branch = config.env("MILLS_UPDATE_BRANCH", "main");
  const status = await gitStatus();
  if (status.dirty) {
    return {
      ok: false,
      message:
        "the checkout has uncommitted changes, so i won't pull over them:\n" +
        status.dirtyFiles.join("\n"),
    };
  }

  const before = status.head;
  const fetch = await run("git", ["fetch", "--prune", "origin", branch]);
  if (!fetch.ok) return { ok: false, message: `git fetch failed:\n${fetch.out}` };

  const pull = await run("git", ["merge", "--ff-only", `origin/${branch}`]);
  if (!pull.ok) return { ok: false, message: `git merge failed:\n${pull.out}` };

  const after = (await run("git", ["log", "-1", "--oneline"])).out;
  if (before && after && before === after) {
    return { ok: true, changed: false, message: `already up to date (${after})` };
  }

  const install = await run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], {
    timeout: NPM_TIMEOUT,
  });
  if (!install.ok) {
    return { ok: false, message: `code updated to ${after}, but npm install failed:\n${install.out}` };
  }

  const test = await run("npm", ["test"], { timeout: NPM_TIMEOUT });
  if (!test.ok) {
    // put the checkout back where it was, so a bad update cannot survive a
    // restart that happens for some other reason
    await run("git", ["reset", "--hard", "HEAD@{1}"]).catch(() => {});
    return { ok: false, message: `updated to ${after} but the tests failed, so i rolled back:\n${test.out}` };
  }

  return { ok: true, changed: true, message: `updated ${before} → ${after}, tests passed`, tests: test.out };
}

function restart(delayMs = 800) {
  setTimeout(() => {
    process.exit(RESTART_CODE);
  }, delayMs).unref();
}

module.exports = { RESTART_CODE, gitStatus, pull, restart, path };
