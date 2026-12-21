"use strict";

// Full interactive browser tool: persistent per-user context, navigation, clicking, typing, form login, screenshots, JS eval, cookie inspection. Chromium needs libatk/libXcomposite/libXdamage/libatspi which are not in the base image; they live in /home/container/.libs and are injected via LD_LIBRARY_PATH before the browser process starts.


const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const config = require("./config");

const ROOT = config.ROOT;
const LIBDIR = path.join(ROOT, ".libs", "usr", "lib", "aarch64-linux-gnu");
const RUNNER = path.join(ROOT, "src", "browser_runner.js");
const TIMEOUT = 120000;
const OUT_LIMIT = 20000;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0 Safari/537.36";

function log(...args) {
  // the warm path can fall back to a one-shot; that is worth seeing in a log,

  // but it must never break a call

  try {
    console.log("[browser]", ...args);
  } catch {
    // nothing to do about it

  }
}

function clip(t) {
  const s = String(t ?? "");
  return s.length > OUT_LIMIT ? s.slice(0, OUT_LIMIT) + `\n[cut, full ${s.length}]` : s;
}

function root(userId) { return config.userWorkspace(userId); }

function resolveIn(userId, target) {
  const base = root(userId);
  const full = path.resolve(base, String(target || "."));
  const rel = path.relative(base, full);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("path escapes your workspace");
  return full;
}

function profileDir(userId) {
  const dir = path.join(config.userDir(userId), "browser-profile");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}


// Wait for the video Playwright just wrote, and give it a name worth reading. The file only appears once the browser process is gone, so this polls rather than guessing at a delay. Playwright's own name is `page@3f2a….webm`, which tells the model nothing and cannot be found again.

async function pickRecording(userId, args) {
  const workspace = root(userId);
  const target = args && args.screenshot
    ? path.basename(String(args.screenshot)).replace(/\.(png|jpe?g|webm)$/i, ".webm")
    : `recording-${Date.now()}.webm`;

  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const candidates = fs
        .readdirSync(workspace)
        .filter((name) => name.endsWith(".webm") && name.startsWith("page@"));
      if (candidates.length) {
        const full = path.join(workspace, target);
        fs.renameSync(path.join(workspace, candidates[0]), full);
        return { file: target, bytes: fs.statSync(full).size };
      }
    } catch {
      // not written yet

    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return null;
}

async function browser(userId, args) {
  const action = String(args.action || "goto").toLowerCase();
  const ALLOWED = ["goto","click","type","fill","press","wait","screenshot","content","eval","login","cookies","url","close","back","forward","scroll","flow","captcha","solve","record_start","record_stop","tap","find","network","geometry","console","dom","har","extensions"];
  if (!ALLOWED.includes(action)) {
    return `unknown action: ${action}. use ${ALLOWED.join(", ")}`;
  }

  const shot = args.screenshot ? resolveIn(userId, args.screenshot) : null;
  const payload = {
    action,
    url: args.url || "",
    selector: args.selector || args.selectorOrText || "",
    text: args.text ?? args.value ?? "",
    key: args.key || "",
    ms: args.ms || args.timeout || 1000,
    code: args.code || args.js || "",
    fields: args.fields || null,
    submit: args.submit || "",
    kind: args.kind || "",
    term: args.term || args.find || "",
    // a coordinate click, for cells inside a captcha iframe that no selector

    // can reach

    x: args.x !== undefined ? args.x : null,
    y: args.y !== undefined ? args.y : null,
    // tap: the stable ways to aim. nx/ny are fractions of the canvas, px/py are

    // pixels in a screenshot, x/y are CSS pixels.

    nx: args.nx !== undefined ? args.nx : null,
    ny: args.ny !== undefined ? args.ny : null,
    px: args.px !== undefined ? args.px : null,
    py: args.py !== undefined ? args.py : null,
    hold: args.hold || 0,
    from: args.from || null,
    // scroll: how far, how many screens, how smooth

    times: args.times || 1,
    steps: args.steps || 8,
    // record: video capture is decided at context creation, so it has to be on

    // the first call of a session

    record: Boolean(args.record),
    screenshot: shot,
    fullPage: args.fullPage !== false,
    waitUntil: args.waitUntil || "domcontentloaded",
    timeout: args.timeout || 45000,
    profile: profileDir(userId),
    workspace: root(userId),
    ua: args.ua || UA,
    headless: args.headless !== false,
    steps: args.steps || null,
    // extension folders, resolved inside the person's workspace. the browser is

    // already running if this is not the first call, so the daemon reports that

    // honestly rather than pretending they loaded.

    extensions: Array.isArray(args.extensions)
      ? args.extensions.map((dir) => resolveIn(userId, dir))
      : null,
  };

  // Fast path: a warm browser per person. The first call in a session launches

  // Chromium; every call after it is just the action, which is the difference

  // between a click taking two seconds and taking eighty milliseconds.

  try {
    const session = require("./browser_session");
    const answer = await session.run(userId, payload, {
      profile: payload.profile,
      workspace: payload.workspace,
      ua: payload.ua,
      headless: payload.headless,
      timeout: payload.timeout,
      // extensions have to reach the launch, not the command — the browser is

      // told about them once, when it starts

      extensions: payload.extensions,
    });

    if (action === "close") {
      // the video is flushed when the browser process exits, so it is picked up

      // here — after the daemon is gone, not before

      const recording = await pickRecording(userId, args);
      await session.stop(userId);
      if (recording) {
        answer.recording = recording;
        answer.note = "send this file to the person with send_file";
      }
      return JSON.stringify(answer, null, 2);
    }

    return clip(JSON.stringify(answer, null, 2));
  } catch (err) {
    log("warm browser unavailable, using a one-shot:", err.message);
  }

  return new Promise((resolve) => {
    const child = execFile(
      "node",
      [RUNNER],
      {
        cwd: root(userId),
        timeout: TIMEOUT,
        maxBuffer: 64 * 1024 * 1024,
        encoding: "utf8",
        env: {
          ...process.env,
          LD_LIBRARY_PATH: LIBDIR + (process.env.LD_LIBRARY_PATH ? ":" + process.env.LD_LIBRARY_PATH : ""),
          VEX_BROWSER_PAYLOAD: JSON.stringify(payload),
        },
      },
      async (error, stdout, stderr) => {
        const out = String(stdout || "").trim();
        if (error && !out) {
          return resolve(`browser error: ${error.message}\n${String(stderr || "").slice(-800)}`);
        }

        // A recording is written when the browser *process* exits, which is after

        // this callback fires. So the file is picked up here, by the parent, and

        // renamed to something the model can actually refer to. Playwright's own

        // name is `page@3f2a….webm`, which is unfindable.

        let recording = null;
        if (action === "close") {
          const workspace = root(userId);
          let pick = null;
          for (let attempt = 0; attempt < 25 && !pick; attempt += 1) {
            await new Promise((done) => setTimeout(done, 200));
            try {
              const videos = fs
                .readdirSync(workspace)
                .filter((name) => name.endsWith(".webm") && name.startsWith("page@"));
              pick = videos[0] || null;
            } catch {
              pick = null;
            }
          }

          if (pick) {
            try {
              const target = args.screenshot
                ? path.basename(String(args.screenshot)).replace(/\.(png|jpe?g)$/i, ".webm")
                : `recording-${Date.now()}.webm`;
              const full = path.join(workspace, target);
              fs.renameSync(path.join(workspace, pick), full);
              recording = { file: target, bytes: fs.statSync(full).size };
            } catch {
              recording = null;
            }
          }

          if (recording) {
            // Rewrite the child's JSON so there is one unambiguous answer. The

            // child cannot know the filename (the file lands after it exits),

            // and leaving "recording": null next to a filename line made the

            // model report that nothing was recorded.

            try {
              const parsed = JSON.parse(out);
              parsed.recording = recording;
              parsed.note = "send this file to the person with send_file";
              return resolve(JSON.stringify(parsed, null, 2));
            } catch {
              return resolve(
                `${out}\nrecording: ${recording.file} (${recording.bytes} bytes) — send it with send_file`
              );
            }
          }
        }

        resolve(clip(out || "(no output)"));
      }
    );
  });
}

module.exports = { browser };
