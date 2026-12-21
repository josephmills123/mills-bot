"use strict";

// A browser that stays open between calls. The problem ----------- Every browser call used to spawn a fresh Node process, launch Chromium, run one action, then close the context and die. Launching Chromium is about a second of pure overhead — sometimes two — before the page has even been asked for. Five actions in a row paid it five times, and the person on the other end felt every one of them. The site was never slow; the startup was. What this does -------------- One long-lived process per person, holding one browser and one page. Commands arrive as JSON lines on a unix socket and the answer comes back on the same connection. The first call in a session pays the launch; every call after it is just the action. Deliberate limits ----------------- Per person, not global. Two people sharing one browser would share cookies, sessions and logins. That is a security bug, not a speed-up. It idles out. A browser nobody has touched for `IDLE_MS` closes itself, so an idle box is not holding a few hundred megabytes for nothing. Recording still writes on close. The video is only flushed when the context goes away, so `close` is still what saves it. It survives a crash. The socket file is removed on start, so a stale socket from a killed daemon does not make every future call hang.


const fs = require("fs");
const net = require("net");
const path = require("path");

const { chromium } = require("playwright");
const { perform, findExecutable } = require("./browser_actions");
const devtools = require("./browser_devtools");

const IDLE_MS = 5 * 60 * 1000;

const payload = JSON.parse(process.env.VEX_BROWSER_DAEMON || "{}");
const profile = payload.profile;
const workspace = payload.workspace;
const socketPath = payload.socket;
const userAgent = payload.ua;
const headless = payload.headless !== false;

let ctx = null;
let page = null;
let idleTimer = null;
let busy = 0;

function say(line) {
  try {
    process.stdout.write(`[browser] ${line}\n`);
  } catch {
    // nobody is listening; that is fine

  }
}

function lastUrlFile() {
  return path.join(profile, "last-url.txt");
}

function rememberUrl() {
  try {
    const here = page && page.url();
    if (/^https?:/i.test(here)) fs.writeFileSync(lastUrlFile(), here, "utf8");
  } catch {
    // nothing worth remembering

  }
}

function rememberedUrl() {
  try {
    return fs.readFileSync(lastUrlFile(), "utf8").trim();
  } catch {
    return "";
  }
}

// Open the browser, or hand back the one that is already open. `record` is only meaningful on the first call of a session because Playwright decides whether to record when the context is created. A later call asking for it is told so rather than being silently ignored.

async function ensure(record) {
  if (ctx && page && !page.isClosed()) return { ctx, page };

  const recordOptions = record
    ? { recordVideo: { dir: workspace, size: { width: 1280, height: 720 } } }
    : {};

  // Extensions are fixed at launch, like recording — Chromium has to be told

  // before it starts. An unpacked extension is just a directory with a

  // manifest.json, so the paths are passed straight through.

  const extensionDirs = Array.isArray(payload.extensions)
    ? payload.extensions.filter((dir) => {
        try {
          return fs.existsSync(path.join(dir, "manifest.json"));
        } catch {
          return false;
        }
      })
    : [];

  const extensionArgs = extensionDirs.length
    ? [
        `--disable-extensions-except=${extensionDirs.join(",")}`,
        `--load-extension=${extensionDirs.join(",")}`,
      ]
    : [];

  ctx = await chromium.launchPersistentContext(profile, {
    headless,
    userAgent,
    viewport: { width: 1280, height: 720 },
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", ...extensionArgs],
    // Playwright passes --disable-extensions by default, which cancels the two

    // flags above. Without this the extension is "loaded", reported as loaded,

    // and does nothing at all — the worst kind of failure.

    ...(extensionDirs.length ? { ignoreDefaultArgs: ["--disable-extensions"] } : {}),
    acceptDownloads: true,
    executablePath: findExecutable(),
    ...recordOptions,
  });

  const pages = ctx.pages();
  page = pages.length ? pages[0] : await ctx.newPage();
  page.setDefaultTimeout(payload.timeout || 45000);

  // Dev tools attach now, not when asked. An error logged during load is gone

  // by the time anyone asks what went wrong, and that is exactly the error

  // that explains a page which loaded and then did nothing.

  devtools.attach(page, workspace);

  // record what actually loaded, so `extensions` can report it honestly rather

  // than repeating what it was asked to load

  page.__vexExtensions = extensionDirs;
  say(`extensions loaded: ${extensionDirs.length}`);

  return { ctx, page };
}

function touch() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    if (busy > 0) return touch();
    say("idle, closing");
    await shutdown();
  }, IDLE_MS);
  if (idleTimer.unref) idleTimer.unref();
}

// Close the browser and take the socket away, without killing this process yet. The reply to the command that asked for this still has to reach the caller. Exiting here used to cut the connection first, so `close` always looked like a failure and fell back to a cold one-shot — slow, and confusing to read in a log.

async function closeBrowser() {
  try {
    if (ctx) await ctx.close();
  } catch {
    // already gone

  }
  ctx = null;
  page = null;
  try {
    fs.unlinkSync(socketPath);
  } catch {
    // nothing to remove

  }
}

async function shutdown() {
  await closeBrowser();
  process.exit(0);
}

// Run one command against the warm page.

async function handle(cmd) {
  const action = String(cmd.action || "").toLowerCase();
  const record = Boolean(cmd.record);

  if (action === "close") {
    const wasRecording = Boolean(ctx && ctx._options && ctx._options.recordVideo);
    await closeBrowser();
    // the reply goes out first; the process lingers just long enough for it to

    // be written, then leaves

    const leave = setTimeout(() => process.exit(0), 150);
    if (leave.unref) leave.unref();
    return { closed: true, recording: "pending — the parent names the file once the browser exits", wasRecording };
  }

  const ready = await ensure(record);

  // A brand new page starts on about:blank, so an action that is not itself a

  // navigation would run against nothing. The last url is restored instead, so

  // a sequence of calls behaves the way a person expects.

  const navigating = ["goto", "open", "flow", "close", "screenshot", "cookies"];
  const lastUrl = rememberedUrl();
  if (!navigating.includes(action) && !cmd.url && /^https?:/i.test(lastUrl) && page.url() === "about:blank") {
    try {
      await page.goto(lastUrl, { waitUntil: "domcontentloaded", timeout: cmd.timeout || 45000 });
    } catch {
      // the site may be gone; the action will say what it found

    }
  }

  if (action === "flow") {
    const steps = Array.isArray(cmd.steps) ? cmd.steps : cmd.steps ? JSON.parse(cmd.steps) : [];
    const results = [];
    for (const step of steps) {
      try {
        results.push(await perform(ready.page, ready.ctx, { workspace, ...step }));
      } catch (err) {
        results.push({ step: step.action, error: String(err.message || err).split("\n")[0] });
        break;
      }
    }
    rememberUrl();
    return { flow: results };
  }

  const result = await perform(ready.page, ready.ctx, {
    workspace,
    action: cmd.action,
    url: cmd.url,
    selector: cmd.selector,
    text: cmd.text,
    key: cmd.key,
    ms: cmd.ms,
    code: cmd.code,
    fields: cmd.fields,
    submit: cmd.submit,
    screenshot: cmd.screenshot,
    fullPage: cmd.fullPage,
    waitUntil: cmd.waitUntil,
    timeout: cmd.timeout,
    kind: cmd.kind,
    term: cmd.term,
    x: cmd.x,
    y: cmd.y,
    nx: cmd.nx,
    ny: cmd.ny,
    px: cmd.px,
    py: cmd.py,
    hold: cmd.hold,
    from: cmd.from,
    times: cmd.times,
    steps: cmd.steps,
  });

  rememberUrl();

  if (action === "goto" && cmd.screenshot) {
    try {
      const shot = await perform(ready.page, ready.ctx, {
        workspace,
        action: "screenshot",
        screenshot: cmd.screenshot,
        fullPage: cmd.fullPage,
      });
      result.screenshot = shot.screenshot;
    } catch (err) {
      result.screenshotError = String(err.message || err).split("\n")[0];
    }
  }

  return result;
}

// ---------------------------------------------------------------- the socket


try {
  fs.unlinkSync(socketPath);
} catch {
  // no stale socket

}
try {
  fs.mkdirSync(path.dirname(socketPath), { recursive: true });
} catch {
  // already there

}

const server = net.createServer((socket) => {
  let buffer = "";
  socket.setEncoding("utf8");

  socket.on("data", async (chunk) => {
    buffer += chunk;
    const newline = buffer.indexOf("\n");
    if (newline === -1) return;
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (!line.trim()) return;

    busy += 1;
    let reply;
    try {
      reply = await handle(JSON.parse(line));
    } catch (err) {
      reply = { error: String(err.message || err).split("\n")[0] };
    } finally {
      busy -= 1;
      touch();
    }
    try {
      socket.write(`${JSON.stringify(reply)}\n`);
    } catch {
      // the caller gave up

    }
  });

  socket.on("error", () => {
    // a client that dies mid-command is not our problem

  });
});

server.listen(socketPath, () => {
  say(`listening on ${socketPath}`);
  touch();
});

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
