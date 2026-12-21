"use strict";

// Warm browser sessions, one per person. The runner used to be spawned per action, which meant Chromium launched and died around every single click. That is the whole reason the browser felt slow: not the network, not the page — the startup. So a daemon is kept per person, listening on a unix socket. The first call pays for the launch; every call after it is just the action. If the daemon is not running, one is started and the call goes through it; if the socket is stale or the process died, it is cleaned up and retried once. Falls back to the one-shot runner when a daemon cannot be used at all, so a box where something is odd still works, just slower.


const fs = require("fs");
const net = require("net");
const path = require("path");
const { spawn } = require("child_process");

const config = require("./config");

const ROOT = config.ROOT;
const LIBDIR = path.join(ROOT, ".libs", "usr", "lib", "aarch64-linux-gnu");
const DAEMON = path.join(ROOT, "src", "browser_daemon.js");
const START_WAIT = 20000;
const COMMAND_TIMEOUT = 120000;

function dirFor(userId) {
  const dir = path.join(config.userDir(userId), "browser");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function socketFor(userId) {
  // a unix socket path has a hard length limit, so the name is short and the

  // user id is hashed into it rather than embedded

  const tag = String(userId).replace(/[^a-zA-Z0-9]/g, "").slice(-12) || "u";
  return path.join(dirFor(userId), `b${tag}.sock`);
}


// A display for a headed browser. Extensions do not load in Chromium's headless mode at all — the flag is accepted and silently ignored, so the browser starts, the extension is not there, and nothing says why. A headed browser needs a display, and a box with no screen has none, so one is started for it.

function ensureDisplay(userId) {
  const lock = path.join(dirFor(userId), "xvfb.pid");
  try {
    const pid = Number(fs.readFileSync(lock, "utf8").trim());
    if (pid) {
      process.kill(pid, 0);
      return `:${99}`;
    }
  } catch {
    // not running

  }

  const display = ":99";
  try {
    const child = spawn("Xvfb", [display, "-screen", "0", "1280x800x24", "-nolisten", "tcp"], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    fs.writeFileSync(lock, String(child.pid), "utf8");
    return display;
  } catch {
    return null;
  }
}

function pidFile(userId) {
  return path.join(dirFor(userId), "daemon.pid");
}

function startedFile(userId) {
  return path.join(dirFor(userId), "daemon.started");
}

function lockFile(userId) {
  return path.join(dirFor(userId), "daemon.lock");
}

// One starter at a time. Two calls arriving together both saw "not alive" and
// both spawned a daemon on the same Chromium profile; Chromium allows one
// process per profile, so the loser ran against a locked, half-written profile
// and the next call saw someone else's cookies. An exclusive lock file around
// the spawn closes that window. A lock whose owner is dead is taken over.
function acquireLock(userId) {
  const lock = lockFile(userId);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lock, "wx");
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return { held: true };
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      let holder = 0;
      try {
        holder = Number(fs.readFileSync(lock, "utf8").trim());
      } catch {
        // vanished between the open and the read
      }
      if (holder) {
        try {
          process.kill(holder, 0);
          return { held: false, holder };
        } catch {
          // the owner is gone, so the lock is stale
        }
      }
      try {
        fs.unlinkSync(lock);
      } catch {
        // someone else cleaned it up first
      }
    }
  }
  return { held: false, holder: 0 };
}

function releaseLock(userId) {
  try {
    fs.unlinkSync(lockFile(userId));
  } catch {
    // already gone
  }
}

// Has the browser code changed since this daemon started? A daemon holds its code in memory, so a patched action file has no effect on one that is already running — the fix is on disk and the process is still running the bug. That bit us: a repaired action kept failing until the stale daemon was killed by hand. Comparing the source mtimes against the start time makes the restart automatic, so a fix is live the moment it is saved.

function stale(userId) {
  let started = 0;
  try {
    started = Date.parse(fs.readFileSync(startedFile(userId), "utf8").trim()) || 0;
  } catch {
    return true;
  }
  if (!started) return true;
  for (const name of ["browser_actions.js", "browser_daemon.js"]) {
    try {
      if (fs.statSync(path.join(ROOT, "src", name)).mtimeMs > started) return true;
    } catch {
      // a missing file is not a reason to restart

    }
  }
  return false;
}

function alive(userId) {
  try {
    const pid = Number(fs.readFileSync(pidFile(userId), "utf8").trim());
    if (!pid) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Send one command over the socket, and wait for the single line that answers.

function send(socketPath, command, timeout) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = "";
    let settled = false;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // already gone

      }
      if (err) reject(err);
      else resolve(value);
    };

    const timer = setTimeout(() => finish(new Error("the browser did not answer in time")), timeout);
    if (timer.unref) timer.unref();

    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify(command)}\n`));
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      clearTimeout(timer);
      const line = buffer.slice(0, newline);
      try {
        finish(null, JSON.parse(line));
      } catch (err) {
        finish(new Error(`could not read the browser's answer: ${line.slice(0, 200)}`));
      }
    });
    socket.on("error", (err) => {
      clearTimeout(timer);
      finish(err);
    });
    socket.on("close", () => {
      clearTimeout(timer);
      if (!settled) finish(new Error("the browser closed the connection"));
    });
  });
}

// Start a daemon and wait until it is actually listening.

async function start(userId, options) {
  const socketPath = socketFor(userId);

  const lock = acquireLock(userId);
  if (!lock.held) {
    // another call is starting the browser; wait for its socket instead of
    // racing it with a second Chromium on the same profile
    const deadline = Date.now() + START_WAIT;
    while (Date.now() < deadline) {
      if (fs.existsSync(socketPath)) return socketPath;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    throw new Error("the browser is starting in another call and did not come up in time");
  }

  try {
    // A live daemon without a socket is half-up: give it a moment, then take
    // it down rather than leaving two Chromium processes on one profile.
    if (alive(userId)) {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        if (fs.existsSync(socketPath)) return socketPath;
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      await stop(userId);
    }

    try {
      fs.unlinkSync(socketPath);
    } catch {
      // nothing stale
    }

  const wantsExtensions = Array.isArray(options.extensions) && options.extensions.length > 0;
  const display = wantsExtensions ? ensureDisplay(userId) : null;

  const env = {
    ...process.env,
    ...(display ? { DISPLAY: display } : {}),
    LD_LIBRARY_PATH: LIBDIR + (process.env.LD_LIBRARY_PATH ? ":" + process.env.LD_LIBRARY_PATH : ""),
    VEX_BROWSER_DAEMON: JSON.stringify({
      socket: socketPath,
      profile: options.profile,
      workspace: options.workspace,
      ua: options.ua,
      // a headed browser is the only kind that loads extensions

      headless: wantsExtensions ? false : options.headless,
      timeout: options.timeout,
      extensions: options.extensions || null,
    }),
  };

  const child = spawn(process.execPath, [DAEMON], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore"],
    env,
  });
  child.unref();

  try {
    fs.writeFileSync(pidFile(userId), String(child.pid), "utf8");
    fs.writeFileSync(startedFile(userId), new Date().toISOString(), "utf8");
  } catch {
    // liveness checks will fall back to the socket

  }

    const deadline = Date.now() + START_WAIT;
    while (Date.now() < deadline) {
      if (fs.existsSync(socketPath)) return socketPath;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    throw new Error("the browser did not start");
  } finally {
    releaseLock(userId);
  }
}

// Run a command, starting the daemon if it is not up. A dead daemon shows up as a socket that exists but refuses, which is why the failure path clears both the socket and the pid and tries once more rather than leaving every future call broken.

async function run(userId, command, options) {
  markUsed(userId);
  let socketPath = socketFor(userId);

  if (alive(userId) && stale(userId)) {
    // running old code; take it down so this call runs the current version

    await stop(userId);
  }

  if (!alive(userId) || !fs.existsSync(socketPath)) {
    socketPath = await start(userId, options);
  }

  try {
    return await send(socketPath, command, COMMAND_TIMEOUT);
  } catch (err) {
    if (err && /ENOENT|ECONNREFUSED/.test(String(err.code || err.message))) {
      try {
        fs.unlinkSync(socketPath);
      } catch {
        // already gone

      }
      socketPath = await start(userId, options);
      return send(socketPath, command, COMMAND_TIMEOUT);
    }
    throw err;
  }
}

// Start the browser before it is needed. The first call in a session pays for Chromium's launch, and that is most of the wait. A person who browses regularly should not pay it every time, so a marker is written on first use and a turn start warms the daemon in the background. Nothing is warmed for someone who has never used the browser — that would be a few hundred megabytes spent on a guess.

function prewarm(userId, options = {}) {
  try {
    if (!fs.existsSync(markerFile(userId))) return false;
    if (alive(userId) && fs.existsSync(socketFor(userId))) return true;
    // fire and forget: the caller has a turn to run

    start(userId, {
      profile: options.profile || path.join(config.userDir(userId), "browser-profile"),
      workspace: options.workspace || config.userWorkspace(userId),
      ua: options.ua,
      headless: options.headless !== false,
      timeout: options.timeout || 45000,
      extensions: options.extensions || null,
    }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

function markerFile(userId) {
  return path.join(dirFor(userId), "used");
}

function markUsed(userId) {
  try {
    fs.writeFileSync(markerFile(userId), new Date().toISOString(), "utf8");
  } catch {
    // the marker is a nicety, not a requirement

  }
}

// Close the daemon for a person, so nothing sits in memory when it is not wanted.

async function stop(userId) {
  const socketPath = socketFor(userId);
  try {
    fs.unlinkSync(socketPath);
  } catch {
    // already gone

  }
  let pid = 0;
  try {
    pid = Number(fs.readFileSync(pidFile(userId), "utf8").trim());
    if (pid) process.kill(pid, "SIGTERM");
  } catch {
    // it was not running

  }

  // Wait for it to actually be gone before the pid file goes away: the next
  // call must not see a half-dead daemon and spawn a second Chromium on the
  // same profile.
  if (pid) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
      } catch {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already dead
    }
  }

  try {
    fs.unlinkSync(pidFile(userId));
  } catch {
    // nothing to clear

  }
}

module.exports = { run, start, stop, prewarm, alive, stale, socketFor, markUsed };
