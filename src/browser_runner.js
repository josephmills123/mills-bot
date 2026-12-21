"use strict";

// Executed as a child process by browser_tools.js. Reads VEX_BROWSER_PAYLOAD, drives a persistent chromium context, prints a plain-text/JSON result. Single-action calls (goto/click/...) each open and close a context, so state that must span steps (login forms, multi-page flows) uses action:"flow" with a steps array executed inside one session.


const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { perform, findExecutable } = require("./browser_actions");
const devtools = require("./browser_devtools");

const p = JSON.parse(process.env.VEX_BROWSER_PAYLOAD || "{}");

function out(x) {
  process.stdout.write((typeof x === "string" ? x : JSON.stringify(x, null, 2)) + "\n");
}

// Recording is set when the context is created, not afterwards, so the flag has

// to arrive on the first call. The video is written when the context closes —

// which is why `close` is what actually saves it.

const recordOptions = p.record
  ? {
      recordVideo: {
        dir: p.workspace,
        size: { width: 1366, height: 900 },
      },
    }
  : {};

(async () => {
  const ctx = await chromium.launchPersistentContext(p.profile, {
    headless: p.headless,
    userAgent: p.ua,
    viewport: { width: 1366, height: 900 },
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
    acceptDownloads: true,
    executablePath: findExecutable(),
    ...recordOptions,
  });

  const pages = ctx.pages();
  const page = pages.length ? pages[0] : await ctx.newPage();
  page.setDefaultTimeout(p.timeout || 45000);

  // see browser_daemon.js — capture has to be running before the request

  devtools.attach(page, p.workspace);

  // Each call gets its own context, so the page starts on about:blank. Without

  // this, `goto` then `scroll` scrolls a blank page and reports "atBottom: true",

  // which reads like the tool is broken. The last url is remembered on disk and

  // restored for any action that is not itself a navigation — so a sequence

  // across calls behaves the way anyone would expect.

  const NAVIGATING = ["goto", "open", "close"];
  const lastUrlFile = path.join(p.profile, "last-url.txt");
  let lastUrl = "";
  try {
    lastUrl = fs.readFileSync(lastUrlFile, "utf8").trim();
  } catch {
    lastUrl = "";
  }

  if (!NAVIGATING.includes(String(p.action).toLowerCase()) && !p.url && /^https?:/i.test(lastUrl)) {
    try {
      await page.goto(lastUrl, { waitUntil: "domcontentloaded", timeout: p.timeout || 45000 });
      await page.waitForTimeout(600);
    } catch {
      // the site may be gone; the action will say what it found

    }
  }

  try {
    if (String(p.action).toLowerCase() === "close") {
      // Playwright writes the video when the browser *process* exits, which is

      // after this child exits too — so the file cannot be picked up from in

      // here. The parent does it, once the process is really gone. Reporting

      // null from this side was worse than useless: the model read

      // "recording": null and told the person there was no recording.

      await ctx.close();
      out({ closed: true, recording: "pending — the parent names the file once the browser exits" });
      return;
    }

    if (String(p.action).toLowerCase() === "flow") {
      const steps = Array.isArray(p.steps) ? p.steps : (p.steps ? JSON.parse(p.steps) : []);
      const results = [];
      for (const step of steps) {
        try { results.push(await perform(page, ctx, { workspace: p.workspace, ...step })); }
        catch (e) { results.push({ step: step.action, error: String(e.message || e).split("\n")[0] }); break; }
      }
      out({ flow: results });
      await ctx.close().catch(() => {});
      return;
    }

    const res = await perform(page, ctx, { workspace: p.workspace, action: p.action, url: p.url, selector: p.selector, text: p.text, key: p.key, ms: p.ms, code: p.code, fields: p.fields, submit: p.submit, screenshot: p.screenshot, fullPage: p.fullPage, waitUntil: p.waitUntil, timeout: p.timeout, kind: p.kind, term: p.term, x: p.x, y: p.y, nx: p.nx, ny: p.ny, px: p.px, py: p.py, hold: p.hold, from: p.from, times: p.times, steps: p.steps });

    // remember where this session ended up, for the next call

    try {
      const here = page.url();
      if (/^https?:/i.test(here)) fs.writeFileSync(lastUrlFile, here);
    } catch {
      // nothing worth remembering

    }
    // goto with screenshot: take it too

    if (p.action === "goto" && p.screenshot) {
      try { res.screenshot = (await perform(page, ctx, { workspace: p.workspace, action: "screenshot", screenshot: p.screenshot, fullPage: p.fullPage })).screenshot; }
      catch (e) { res.screenshotError = String(e.message || e).split("\n")[0]; }
    }
    out(res);
  } catch (err) {
    out({ error: String(err.message || err).split("\n")[0] });
    process.exitCode = 1;
  } finally {
    await ctx.close().catch(() => {});
  }
})().catch((err) => {
  out({ fatal: String(err.message || err).split("\n")[0] });
  process.exitCode = 1;
});
