"use strict";

// Bot-challenge solving, inside the page that has to submit the answer. Why it lives here rather than in its own tool --------------------------------------------- A Turnstile or reCAPTCHA token is bound to the browser session that earned it. Replaying it from a different IP, user agent or cookie jar is rejected, so a solver that opens its own browser and hands back a token is useless: the token is already dead by the time it reaches the form. The solve therefore has to happen in the *same* persistent context that will press submit, which is why this module is called from browser_runner.js rather than from tools.js. What it handles --------------- turnstile the Cloudflare one — checkbox, or invisible recaptcha v2 "I'm not a robot", inside an iframe on google.com hcaptcha the checkbox inside hcaptcha.com Each is a checkbox inside a cross-origin iframe. The trick is that the click cannot be a locator click on an element inside that iframe — the browser will not let a script reach across origins, and playwright's frame locator works but produces a synthetic event a challenge can spot. So the pointer is moved over the page coordinates where the box actually sits, and clicked there. That is a real input event at the OS level, which is what the challenge is checking for. Deciding which mode, and whether to click at all ----------------------------------------------- Measured, never guessed. An invisible Turnstile widget still renders an iframe, just at zero size. Clicking one does nothing useful and an unexplained click is itself a signal, so the invisible path is wait-only.


// Match on the host, not the path: Cloudflare changes the path between

// deployments and the host is the stable part.

const WIDGETS = [
  {
    kind: "turnstile",
    frame: 'iframe[src*="challenges.cloudflare.com"]',
    token: 'input[name="cf-turnstile-response"]',
    // the checkbox sits at the left edge, roughly centred

    boxOffset: (box) => ({ x: box.x + 30, y: box.y + box.height / 2 }),
    minWidth: 40,
    minHeight: 20,
  },
  {
    kind: "recaptcha",
    frame: 'iframe[src*="recaptcha/api2/anchor"], iframe[src*="recaptcha/enterprise/anchor"]',
    token: 'textarea[name="g-recaptcha-response"], input[name="g-recaptcha-response"]',
    // the anchor iframe is 304x78 with the box at about x+30

    boxOffset: (box) => ({ x: box.x + 30, y: box.y + box.height / 2 }),
    minWidth: 40,
    minHeight: 20,
  },
  {
    kind: "hcaptcha",
    frame: 'iframe[src*="hcaptcha.com"]',
    token: 'textarea[name="h-captcha-response"], input[name="h-captcha-response"]',
    boxOffset: (box) => ({ x: box.x + 30, y: box.y + box.height / 2 }),
    minWidth: 40,
    minHeight: 20,
  },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Move the pointer to a point the way a hand moves. A straight line of evenly spaced points is a machine. So: start somewhere plausible (up and to the left, where a hand already is), travel a quadratic curve with a control point off the straight line, decelerate near the target, then settle and press. The landing point is jittered by the caller, not the centre every time.

async function humanClick(page, targetX, targetY) {
  const startX = targetX + (Math.random() * 140 + 120) * -1;
  const startY = targetY + (Math.random() * 120 + 60) * -1;

  const controlX = (startX + targetX) / 2 + (Math.random() * 140 - 70);
  const controlY = (startY + targetY) / 2 + (Math.random() * 140 - 70);

  const steps = 18 + Math.floor(Math.random() * 12);

  await page.mouse.move(startX, startY);
  await sleep(50 + Math.random() * 100);

  for (let step = 1; step <= steps; step += 1) {
    const t = step / steps;
    const inv = 1 - t;
    const x = inv * inv * startX + 2 * inv * t * controlX + t * t * targetX;
    const y = inv * inv * startY + 2 * inv * t * controlY + t * t * targetY;
    await page.mouse.move(x, y);
    // slower near the end, where a hand decelerates to aim

    await sleep(t > 0.8 ? 8 + Math.random() * 14 : 4 + Math.random() * 8);
  }

  await sleep(60 + Math.random() * 120);
  await page.mouse.click(targetX, targetY);
}

// Every challenge widget on the page, measured. This walks `page.frames()` rather than querying for iframe elements, and the reason is a trap worth recording: Turnstile renders its iframe inside a shadow root , so `document.querySelectorAll("iframe")` returns zero even though the frame is there and the widget is on screen. A locator on `iframe[src*=...]` matches nothing for the same reason, and the tool then reports "no widget on this page" on a page that is nothing but widget. `frame.frameElement()` crosses that boundary, so each frame is measured by its own element instead.

async function findWidgets(page) {
  const found = [];
  const frames = page.frames();

  for (const frame of frames) {
    const url = String(frame.url() || "");
    const spec = WIDGETS.find((candidate) => {
      if (candidate.kind === "turnstile") return url.includes("challenges.cloudflare.com");
      if (candidate.kind === "recaptcha") return /recaptcha\/(api2|enterprise)\/anchor/.test(url);
      if (candidate.kind === "hcaptcha") return url.includes("hcaptcha.com");
      return false;
    });
    if (!spec) continue;

    let box = null;
    try {
      const element = await frame.frameElement();
      box = await element.boundingBox();
    } catch {
      box = null;
    }

    const visible = Boolean(
      box && box.width > spec.minWidth && box.height > spec.minHeight
    );

    found.push({ kind: spec.kind, spec, frame, box, visible });
  }

  return found;
}

// Has a token appeared? Checked across every selector, plus the js APIs.

async function readToken(page) {
  return page.evaluate(() => {
    const out = {};

    const collect = (selector, key) => {
      for (const el of document.querySelectorAll(selector)) {
        if (el.value) {
          out[key] = el.value;
          return;
        }
      }
    };

    collect('input[name="cf-turnstile-response"]', "turnstile");
    collect('textarea[name="g-recaptcha-response"]', "recaptcha");
    collect('textarea[name="h-captcha-response"]', "hcaptcha");

    // pages that render with a callback keep the value only in the js api

    try {
      if (!out.turnstile && window.turnstile && typeof window.turnstile.getResponse === "function") {
        const single = window.turnstile.getResponse();
        if (single) out.turnstile = single;
      }
    } catch {
      // no widget bound to the implicit id

    }

    try {
      if (!out.recaptcha && window.grecaptcha && typeof window.grecaptcha.getResponse === "function") {
        const single = window.grecaptcha.getResponse();
        if (single) out.recaptcha = single;
      }
    } catch {
      // not rendered yet

    }

    try {
      if (!out.hcaptcha && window.hcaptcha && typeof window.hcaptcha.getResponse === "function") {
        const single = window.hcaptcha.getResponse();
        if (single) out.hcaptcha = single;
      }
    } catch {
      // not rendered yet

    }

    return out;
  });
}

async function waitForToken(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const tokens = await readToken(page);
    const entry = Object.entries(tokens).find(([, value]) => value);
    if (entry) return { kind: entry[0], token: entry[1] };
    await sleep(400);
  }
  return null;
}

// Solve whatever challenge is on the page. `only` restricts it to one kind. `timeout` is the whole budget, not per attempt. Returns a plain object the model can read: what it found, whether it clicked, and the token if there is one.

async function solve(page, options = {}) {
  const timeout = Math.min(180000, Number(options.timeout) || 60000);
  const only = options.only ? String(options.only).toLowerCase() : null;
  const started = Date.now();

  // The widget is mounted by script, so it is not in the first paint. Waiting a

  // few seconds for the frame to exist is the difference between "no widget on

  // this page" and "the widget had not rendered yet", and the first of those is

  // a wrong answer that reads like a broken tool.

  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const seen = page.frames().some((frame) => {
      const url = String(frame.url() || "");
      return (
        url.includes("challenges.cloudflare.com") ||
        /recaptcha\/(api2|enterprise)\/anchor/.test(url) ||
        url.includes("hcaptcha.com")
      );
    });
    if (seen) break;
    await sleep(500);
  }

  let widgets = await findWidgets(page);
  if (only) widgets = widgets.filter((widget) => widget.kind === only);

  // A frame that exists but measures zero is the invisible kind, and that is a

  // valid widget — so the retry below is about size, not existence.

  if (widgets.length && !widgets.some((widget) => widget.visible)) {
    await sleep(1500);
    const remeasured = await findWidgets(page);
    if (remeasured.some((widget) => widget.visible)) widgets = remeasured;
  }

  if (!widgets.length) {
    // No widget. Either the page has none, or it rendered and already cleared

    // itself — in which case the token is sitting there and the job is done.

    const tokens = await readToken(page);
    const entry = Object.entries(tokens).find(([, value]) => value);
    if (entry) {
      return {
        solved: true,
        kind: entry[0],
        token: entry[1],
        clicked: false,
        note: "the challenge had already been passed on this page",
        elapsed: Date.now() - started,
      };
    }

    return {
      solved: false,
      found: 0,
      reason:
        "no Turnstile, reCAPTCHA or hCaptcha widget on this page. Either the url " +
        "is wrong, or it is a different Cloudflare product (a full 'checking your " +
        "browser' interstitial is not Turnstile).",
      elapsed: Date.now() - started,
    };
  }

  const visible = widgets.filter((widget) => widget.visible);
  const mode = visible.length ? "interactive" : "invisible";

  // The invisible kinds solve on their own. Give them the whole budget before

  // touching anything: a click here does nothing and an unexplained click is a

  // signal in itself.

  if (mode === "interactive") {
    const target = visible[0];
    const point = target.spec.boxOffset(target.box);

    // jitter inside the box — always hitting the exact centre is its own tell

    const jitterX = (Math.random() - 0.5) * 12;
    const jitterY = (Math.random() - 0.5) * 8;

    try {
      await humanClick(page, point.x + jitterX, point.y + jitterY);
    } catch (err) {
      return {
        solved: false,
        kind: target.kind,
        mode,
        reason: `found the ${target.kind} widget but could not click it: ${String(
          err.message || err
        ).split("\n")[0]}`,
        elapsed: Date.now() - started,
      };
    }

    // a person does not hold still after clicking

    await sleep(200 + Math.random() * 300);
  }

  // A click on reCAPTCHA often opens an image grid rather than finishing. Check

  // for that early — if it is there, no amount of waiting produces a token, and

  // the useful thing is to hand the pictures to the model.

  let got = await waitForToken(page, Math.min(6000, timeout));

  if (!got) {
    const grid = await imageGrid(page);
    if (grid) return handOverGrid(page, grid, options, started);
  }

  if (!got) got = await waitForToken(page, Math.max(0, timeout - 6000));

  // one retry on the interactive path: the widget can shift while the pointer is

  // still travelling, so the click lands on nothing

  if (!got && mode === "interactive") {
    const again = (await findWidgets(page)).filter((widget) => widget.visible);
    if (again.length) {
      const target = again[0];
      const point = target.spec.boxOffset(target.box);
      try {
        await humanClick(page, point.x, point.y);
      } catch {
        // the retry is a courtesy, not the plan

      }
      got = await waitForToken(page, Math.max(8000, Math.floor(timeout / 3)));
      if (!got) {
        const late = await imageGrid(page);
        if (late) return handOverGrid(page, late, options, started);
      }
    }
  }

  if (!got) {
    return {
      solved: false,
      kind: widgets[0].kind,
      mode,
      found: widgets.length,
      reason:
        `no token after ${Math.round((Date.now() - started) / 1000)}s in ${mode} mode ` +
        `(${widgets.length} widget(s) found). The session was most likely refused — ` +
        "a datacentre IP or a fingerprint mismatch does that. A residential egress " +
        "fixes more of these than any browser patch.",
      elapsed: Date.now() - started,
    };
  }

  return {
    solved: true,
    kind: got.kind,
    mode,
    token: got.token,
    tokenLength: got.token.length,
    clicked: mode === "interactive",
    elapsed: Date.now() - started,
    // a token is single-use and short-lived; say so rather than let the model

    // cache it and wonder why the next submit failed

    note:
      "the token is bound to this browser session and expires in about five " +
      "minutes. submit it from this same page — do not save it for later.",
  };
}

// Photograph the grid and describe it, so the agent can answer it. The tool cannot decide which of nine pictures contains a bus. The agent can, because it now sees images. So this returns the picture, the question, and the exact page coordinates of every cell — enough for the agent to look, choose, and click through the normal browser tools.

async function handOverGrid(page, grid, options, started) {
  const workspace = options.workspace || process.cwd();
  const name = `captcha-grid-${Date.now()}.png`;
  const target = require("path").join(workspace, name);

  let saved = null;
  try {
    await page.screenshot({ path: target, fullPage: false });
    saved = name;
  } catch {
    saved = null;
  }

  const rows = [];
  for (const cell of grid.cells) {
    rows.push(
      `  cell ${cell.index}: click at x=${Math.round(cell.pageX)} y=${Math.round(cell.pageY)}`
    );
  }

  return {
    solved: false,
    needsYou: true,
    kind: grid.kind,
    mode: "image-grid",
    question: grid.prompt || "(the question was not readable — look at the screenshot)",
    screenshot: saved,
    cells: grid.cells.map((cell) => ({
      index: cell.index,
      x: Math.round(cell.pageX),
      y: Math.round(cell.pageY),
    })),
    instructions:
      "This is an image challenge, not a checkbox — a click cannot answer it. " +
      "Look at the screenshot, decide which cells match the question, then click " +
      "each one with browser action 'click' using the coordinates above, and press " +
      "verify with action 'click' on the verify button. Do not guess: if you cannot " +
      "tell from the picture, take a fresh screenshot first.",
    elapsed: Date.now() - started,
  };
}

// Is reCAPTCHA showing an image grid, and where are the cells. This is the wall that a click cannot get past. The checkbox version of reCAPTCHA is a click; the image version is a *question* — "select all images with a bus" — and answering it needs something that can look at nine pictures and decide which of them contain a bus. A solver cannot guess that. But this build's agent can see images now, so the honest design is: detect the grid, photograph it, hand it over with the cell coordinates, and let the agent pick the cells and click them. The tool does the part that is mechanical and the model does the part that needs eyes.

async function imageGrid(page) {
  const frames = page.frames();
  const bframe = frames.find((frame) => /recaptcha\/(api2|enterprise)\/bframe/.test(String(frame.url() || "")));
  const hframe = frames.find((frame) => /hcaptcha\.com.*\/challenge/.test(String(frame.url() || "")));
  const frame = bframe || hframe;
  if (!frame) return null;

  let prompt = "";
  try {
    prompt = await frame.evaluate(() => {
      const node =
        document.querySelector(".rc-imageselect-desc-no-canonical") ||
        document.querySelector(".rc-imageselect-desc") ||
        document.querySelector(".prompt-text") ||
        document.querySelector("h2");
      return node ? String(node.innerText || node.textContent || "").trim() : "";
    });
  } catch {
    prompt = "";
  }

  // the cells are a table; measure each one in page coordinates

  let cells = [];
  try {
    cells = await frame.evaluate(() => {
      const table =
        document.querySelector("table.rc-imageselect-table-44") ||
        document.querySelector("table.rc-imageselect-table-33") ||
        document.querySelector("table");
      if (!table) return [];
      const out = [];
      const boxes = table.querySelectorAll("td, .task-image");
      let index = 0;
      for (const box of boxes) {
        const rect = box.getBoundingClientRect();
        if (rect.width < 20 || rect.height < 20) continue;
        out.push({
          index,
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        });
        index += 1;
      }
      return out;
    });
  } catch {
    cells = [];
  }

  if (!cells.length) return null;

  // the frame's own origin, so a cell coordinate can be turned into a page one

  let origin = { x: 0, y: 0 };
  try {
    const element = await frame.frameElement();
    const box = await element.boundingBox();
    if (box) origin = { x: box.x, y: box.y };
  } catch {
    // the cells are already relative to the page if this fails

  }

  return {
    kind: bframe ? "recaptcha" : "hcaptcha",
    prompt,
    cells: cells.map((cell) => ({ ...cell, pageX: cell.x + origin.x, pageY: cell.y + origin.y })),
  };
}

module.exports = {
  solve,
  findWidgets,
  readToken,
  waitForToken,
  humanClick,
  imageGrid,
  WIDGETS,
};
