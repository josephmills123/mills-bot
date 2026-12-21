"use strict";

// The browser actions themselves, shared by the one-shot runner and the daemon. These lived inside the runner until the daemon existed, and keeping one copy matters: a click that behaves one way in a single call and another way in a live session is a bug nobody can reproduce.


const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const devtools = require("./browser_devtools");

async function perform(page, ctx, step) {
  const a = String(step.action || "").toLowerCase();
  const timeout = step.timeout || 45000;
  switch (a) {
    case "goto": {
      const r = await page.goto(step.url, { waitUntil: step.waitUntil || "domcontentloaded", timeout });
      return { action: a, url: page.url(), title: await page.title(), status: r ? r.status() : null };
    }
    case "click": {
      // A coordinate click, for things a selector cannot reach: a cell inside a

      // cross-origin captcha iframe, a canvas, anything drawn rather than

      // marked up. The captcha hand-over returns cell coordinates in exactly

      // this form, so the model can answer a grid it has looked at.

      if (step.x !== undefined && step.x !== null && step.y !== undefined && step.y !== null) {
        await page.mouse.click(Number(step.x), Number(step.y));
        return { action: a, clickedAt: [Number(step.x), Number(step.y)], url: page.url() };
      }
      await page.click(step.selector, { timeout: Math.min(timeout, 15000) });
      return { action: a, clicked: step.selector, url: page.url() };
    }
    case "type":
    case "fill": {
      // A radio or a checkbox cannot be filled — Playwright throws. Treating it

      // as a check is what anyone typing into a form means, and it is a common

      // enough shape that failing here made a working form look broken.

      const kind = await page
        .getAttribute(step.selector, "type", { timeout: Math.min(timeout, 15000) })
        .catch(() => null);
      if (kind === "radio" || kind === "checkbox") {
        await page.check(step.selector, { timeout: Math.min(timeout, 15000) });
        return { action: a, checked: step.selector, type: kind };
      }
      await page.fill(step.selector, String(step.text ?? step.value ?? ""), { timeout: Math.min(timeout, 15000) });
      return { action: a, filled: step.selector };
    }
    case "press":
      if (step.selector) {
        // wait for it first with a short patience, so a miss costs seconds

        await page.waitForSelector(step.selector, { timeout: Math.min(Number(step.ms) || 8000, 8000) });
        await page.press(step.selector, step.key);
      } else {
        await page.keyboard.press(step.key);
      }
      return { action: a, pressed: step.key };
    case "wait":
      if (step.selector) {
        const patience = Math.min(Number(step.ms) || 8000, 8000);
        await page.waitForSelector(step.selector, { timeout: patience });
      }
      else await page.waitForTimeout(step.ms || 1000);
      return { action: a, waited: step.selector || step.ms };
    case "scroll": {
      // A smooth, stepped scroll rather than one jump. A page that loads content

      // as it scrolls never fires its loader on a single instant jump, so the

      // model scrolls, sees nothing new, and concludes the page is empty.

      // `times` repeats it, which is how you reach the bottom of an infinite

      // feed.

      const total = Number(step.ms || step.pixels || 600);
      const times = Math.max(1, Math.min(30, Number(step.times) || 1));
      // Six steps is enough to wake a lazy loader. It used to be eight with a

      // 60-150ms pause each plus a 250-600ms beat per screen, which added up to

      // more than a second of pure waiting for a scroll that lands instantly.

      const steps = Math.max(1, Math.min(40, Number(step.steps) || 6));
      const slice = Math.round(total / steps);

      for (let round = 0; round < times; round += 1) {
        for (let i = 0; i < steps; i += 1) {
          await page.evaluate((y) => window.scrollBy({ top: y, behavior: "smooth" }), slice);
          await page.waitForTimeout(25);
        }
        // one short beat between screens, so lazy content can arrive

        if (round < times - 1) await page.waitForTimeout(120);
      }

      const where = await page.evaluate(() => ({
        y: Math.round(window.scrollY),
        height: Math.round(document.body.scrollHeight),
        viewport: window.innerHeight,
      }));

      return {
        action: a,
        scrolled: total * times,
        at: where.y,
        pageHeight: where.height,
        atBottom: where.y + where.viewport >= where.height - 4,
      };
    }
    case "record_start": {
      // Playwright records a webm of the session as it runs. The context has to

      // be created with recording on, so this cannot retroactively capture — it

      // reports whether this session was started with `record: true`.

      const dir = step.screenshot ? path.dirname(path.resolve(step.workspace, step.screenshot)) : step.workspace;
      return {
        action: a,
        recording: Boolean(step.record),
        note: step.record
          ? "this session is being recorded. call record_stop to save the file."
          : "this session was not started with record: true, so there is nothing to save. run the action again with record: true on the first call.",
        folder: dir,
      };
    }
    case "record_stop": {
      // The video is written when the context closes, so closing is the save.

      const pagesBefore = ctx.pages().length;
      return {
        action: a,
        pages: pagesBefore,
        note: "the video is written when the browser closes. run action 'close' to finish the file.",
      };
    }
    case "back": await page.goBack(); return { action: a, url: page.url() };
    case "forward": await page.goForward(); return { action: a, url: page.url() };
    case "url": return { action: a, url: page.url(), title: await page.title() };
    case "content": return { action: a, html: (await page.content()).slice(0, 12000) };
    case "eval": {
      const v = await page.evaluate((c) => { try { return { ok: true, value: eval(c) }; } catch (e) { return { ok: false, error: String(e) }; } }, step.code);
      return { action: a, ...v };
    }
    case "captcha":
    case "solve": {
      // The solve has to happen here, in this persistent context, because the

      // token is bound to it. A token from a different browser is rejected.

      
      // Each call is its own context, so a standalone `captcha` starts on

      // about:blank. If a url came with it, go there first — otherwise the

      // model gets "no widget on this page" and reasonably concludes the tool

      // is broken. Inside a `flow` the page is already somewhere useful and

      // step.url is empty, so nothing is navigated.

      if (step.url && /^https?:/i.test(step.url)) {
        try {
          await page.goto(step.url, { waitUntil: "domcontentloaded", timeout });
          await page.waitForTimeout(1500);
        } catch (err) {
          return {
            action: a,
            solved: false,
            reason: `could not open ${step.url}: ${String(err.message || err).split("\n")[0]}`,
          };
        }
      }

      const challenge = require("./challenge");
      const result = await challenge.solve(page, {
        timeout: step.ms || step.timeout || 60000,
        only: step.kind || null,
        workspace: step.workspace,
      });
      return { action: a, ...result, url: page.url() };
    }
    case "screenshot": {
      const target = step.screenshot ? path.resolve(step.workspace, step.screenshot) : path.join(step.workspace, `shot_${Date.now()}.png`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      await page.screenshot({ path: target, fullPage: step.fullPage !== false });

      // The geometry travels with the picture. Without it, a coordinate read off

      // the image is in a different space from the one the mouse uses, and every

      // tap after it is a guess — which reads as an unstable cursor.

      const geometry = await page.evaluate(() => {
        const dpr = window.devicePixelRatio || 1;
        const nodes = Array.from(document.querySelectorAll("canvas"));
        const node = nodes.find((n) => n.width > 1 && n.height > 1) || nodes[0];
        if (!node) {
          return {
            devicePixelRatio: dpr,
            viewport: { width: window.innerWidth, height: window.innerHeight },
            canvas: null,
          };
        }
        const r = node.getBoundingClientRect();
        return {
          devicePixelRatio: dpr,
          viewport: { width: window.innerWidth, height: window.innerHeight },
          canvas: {
            cssWidth: Math.round(r.width),
            cssHeight: Math.round(r.height),
            left: Math.round(r.left),
            top: Math.round(r.top),
            pixelsWide: node.width,
            pixelsTall: node.height,
          },
        };
      });

      return {
        action: a,
        screenshot: path.relative(step.workspace, target),
        bytes: fs.statSync(target).size,
        url: page.url(),
        geometry,
        note:
          "to tap something in this image, use nx/ny as 0-1 fractions of the canvas, " +
          "or px/py as pixels in this image. do not pass image pixels as x/y.",
      };
    }
    case "geometry": {
      // What a coordinate actually refers to.

      
      // A screenshot is measured in device pixels; a click is measured in CSS

      // pixels. On a page with a scaled canvas — which is every mobile game

      // drawn into a fixed backing store — those are three different coordinate

      // spaces and the click lands somewhere the person did not point at. This

      // returns all of them so a coordinate can be converted instead of guessed.

      return await page.evaluate(() => {
        const dpr = window.devicePixelRatio || 1;
        const canvases = Array.from(document.querySelectorAll("canvas")).map((node) => {
          const box = node.getBoundingClientRect();
          return {
            id: node.id || null,
            cssWidth: Math.round(box.width),
            cssHeight: Math.round(box.height),
            left: Math.round(box.left),
            top: Math.round(box.top),
            // the drawing buffer, which is often not the CSS size

            pixelsWide: node.width,
            pixelsTall: node.height,
            // how to get from a pixel in the image to a CSS point inside it

            cssPerPixelX: box.width / (node.width || 1),
            cssPerPixelY: box.height / (node.height || 1),
          };
        });
        return {
          action: "geometry",
          viewport: { width: window.innerWidth, height: window.innerHeight },
          devicePixelRatio: dpr,
          scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
          canvases,
          note:
            "a screenshot is in device pixels. multiply by cssPerPixelX/Y and add " +
            "left/top to get a CSS point for tap. or pass nx/ny as 0-1 fractions " +
            "of the canvas and let tap convert.",
        };
      });
    }
    case "tap": {
      // A tap that lands where it was aimed.

      
      // Two separate problems, both real. First, a canvas game does its own

      // hit-testing: there is no element per button, page.click() finds nothing,

      // and a bare mouse.click() fires only mouse events, which a touch UI

      // ignores. Second — the one that made the aim feel random — a screenshot

      // is in device pixels while the mouse works in CSS pixels, and a canvas

      // drawn into a fixed backing store is a third size again. Passing image

      // coordinates straight to the mouse put the cursor somewhere else on

      // screen, so it clicked empty space and looked like an unstable arrow.

      
      // Three ways in, and they are all converted to one CSS point:

      // nx, ny 0-1 fractions of the canvas — stable at any scale, use these

      // px, py pixels in a screenshot — divided by the pixel ratio

      // x, y CSS pixels, taken as given

      const box = await page.evaluate(() => {
        const dpr = window.devicePixelRatio || 1;
        const nodes = Array.from(document.querySelectorAll("canvas"));
        const node = nodes.find((n) => n.width > 1 && n.height > 1) || nodes[0];
        if (node) {
          const r = node.getBoundingClientRect();
          return {
            found: "canvas",
            dpr,
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
          };
        }
        return { found: "viewport", dpr, left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
      });

      let x = null;
      let y = null;
      let how = "";

      if (step.nx !== undefined && step.nx !== null && step.ny !== undefined && step.ny !== null) {
        const nx = Math.max(0, Math.min(1, Number(step.nx)));
        const ny = Math.max(0, Math.min(1, Number(step.ny)));
        if (!Number.isFinite(nx) || !Number.isFinite(ny)) throw new Error("nx and ny must be 0-1");
        x = box.left + nx * box.width;
        y = box.top + ny * box.height;
        how = `canvas fraction ${nx},${ny}`;
      } else if (step.px !== undefined && step.px !== null && step.py !== undefined && step.py !== null) {
        const px = Number(step.px);
        const py = Number(step.py);
        if (!Number.isFinite(px) || !Number.isFinite(py)) throw new Error("px and py must be numbers");
        // screenshot pixels are device pixels; the mouse wants CSS pixels

        x = px / (box.dpr || 1);
        y = py / (box.dpr || 1);
        how = `screenshot pixel ${px},${py} / dpr ${box.dpr}`;
      } else {
        x = Number(step.x);
        y = Number(step.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new Error("tap needs x/y in CSS pixels, px/py in screenshot pixels, or nx/ny as 0-1");
        }
        how = "css pixel";
      }

      // A canvas game tracks the pointer as it moves and hit-tests against where

      // it last saw it. Teleporting straight to the target and pressing leaves

      // the game looking at a stale position, so the approach is walked in a few

      // steps and given a moment to settle — which is also what a finger does.

      const from = step.from ? { x: Number(step.from[0]), y: Number(step.from[1]) } : null;
      const start = from && Number.isFinite(from.x) && Number.isFinite(from.y) ? from : { x: x - 40, y: y - 40 };
      const steps = Math.max(2, Math.min(12, Number(step.steps) || 5));
      for (let i = 1; i <= steps; i += 1) {
        await page.mouse.move(
          start.x + ((x - start.x) * i) / steps,
          start.y + ((y - start.y) * i) / steps
        );
        await page.waitForTimeout(12);
      }
      await page.mouse.move(x, y);
      await page.waitForTimeout(Number(step.ms) || 90);

      await page.mouse.down();
      await page.waitForTimeout(Number(step.hold) || 70);
      await page.mouse.up();
      await page.waitForTimeout(140);

      return {
        action: a,
        tappedAt: [Math.round(x), Math.round(y)],
        how,
        on: box.found,
        url: page.url(),
      };
    }
    case "find": {
      // Search the app's own JavaScript for a string.

      
      // This is how you find an API path without ever opening the screen that

      // calls it. A canvas UI hides its buttons from the DOM, but it cannot hide

      // the bundle that implements them — the endpoint is in there as a literal.

      const term = String(step.text || step.term || "").trim();
      if (!term) throw new Error("find needs a term to search for");

      const urls = await page.evaluate(() =>
        Array.from(document.querySelectorAll("script[src]")).map((s) => s.src)
      );

      const hits = [];
      for (const url of urls.slice(0, 40)) {
        try {
          const body = await page.evaluate(async (u) => {
            const res = await fetch(u, { credentials: "include" });
            return await res.text();
          }, url);
          let index = body.indexOf(term);
          let found = 0;
          while (index !== -1 && found < 8) {
            hits.push({
              script: url,
              context: body.slice(Math.max(0, index - 90), index + term.length + 90).replace(/\s+/g, " "),
            });
            found += 1;
            index = body.indexOf(term, index + term.length);
          }
        } catch {
          // a script that will not fetch is not the end of the search

        }
      }

      // inline scripts hold paths too, and they are already in the document

      const inline = await page.evaluate((t) => {
        const out = [];
        for (const node of document.querySelectorAll("script:not([src])")) {
          const body = node.textContent || "";
          let i = body.indexOf(t);
          let n = 0;
          while (i !== -1 && n < 5) {
            out.push(body.slice(Math.max(0, i - 90), i + t.length + 90).replace(/\s+/g, " "));
            n += 1;
            i = body.indexOf(t, i + t.length);
          }
        }
        return out;
      }, term);

      return {
        action: a,
        term,
        scripts: urls.length,
        hits: hits.slice(0, 24),
        inline: inline.slice(0, 10),
        note: hits.length
          ? "these are the places the bundle mentions it. the path is usually a quoted string in the context."
          : "no match. try a shorter or more generic term — a single word from the feature name.",
      };
    }
    case "extensions": {
      // What is loaded, and how to use it. An extension works by changing the

      // page, so there is nothing to call — the check is whether the page now

      // carries its injected script, or a marker it set.

      const loaded = page.__vexExtensions || [];
      const injected = await page.evaluate(() =>
        Array.from(document.querySelectorAll("script[src]"))
          .map((node) => node.src)
          .filter((src) => /^(chrome|moz)-extension:\/\// .test(src))

      );
      const capable = supportsExtensions();
      return {
        action: a,
        loaded,
        count: loaded.length,
        injectedScripts: injected,
        browserSupportsExtensions: capable,
        note: !capable
          ? "this browser build cannot load extensions at all — it is the headless shell, " +
            "which is compiled without them. install the full chromium " +
            "(`npx playwright install chromium`) and the same call will work."
          : loaded.length
          ? "loaded for this browser session. an extension works by changing the page, " +
            "so check `dom` or `console` to see what it did."
          : "none loaded. extensions have to be named on the first call of a session, " +
            "because the browser is already running.",
      };
    }
    case "console": {
      // What the page said, including the errors that explain why nothing

      // happened. Without this a broken page and a slow page look identical.

      const report = devtools.consoleOf(page, { level: step.level, limit: step.limit });
      return { action: a, ...report };
    }
    case "network": {
      const report = devtools.networkOf(page, {
        filter: step.text || step.term || step.filter,
        type: step.kind || step.type,
        status: step.status,
        limit: step.limit,
      });
      return { action: a, ...report };
    }
    case "dom": {
      // A readable tree of what a person could click or read. page.content() on

      // a real app is tens of thousands of characters of noise; this is the

      // dozen things that matter, with their centre points.

      const tree = await devtools.domOf(page, {
        selector: step.selector || step.text,
        limit: step.limit,
      });
      return { action: a, ...tree };
    }
    case "har": {
      const target = step.screenshot
        ? path.resolve(step.workspace, step.screenshot)
        : path.join(step.workspace, `session-${Date.now()}.har`);
      const saved = await devtools.harOf(page, target, fs, path);
      return { action: a, ...saved };
    }
    case "cookies": return { action: a, cookies: await ctx.cookies() };
    case "login": {
      const results = [];
      for (const [sel, val] of Object.entries(step.fields || {})) {
        try { await page.fill(sel, String(val)); results.push({ filled: sel }); }
        catch (e) { results.push({ warn: `could not fill ${sel}: ${e.message.split("\n")[0]}` }); }
      }
      if (step.submit) {
        await page.click(step.submit);
        await page.waitForLoadState("networkidle", { timeout }).catch(() => {});
      }
      return { action: a, url: page.url(), title: await page.title(), steps: results, cookies: (await ctx.cookies()).map((c) => ({ name: c.name, domain: c.domain })) };
    }
    default: throw new Error(`unknown step action: ${a}`);
  }
}

// A chromium to run, or undefined to let playwright pick its own. playwright downloads a full browser and expects it at a fixed path. A box that only has the headless shell — a third of the size, and what `patchright install chromium-headless-shell` gives you — would otherwise fail with "Executable doesn't exist" even though a perfectly good browser is sitting right there. So the shell is looked for explicitly.

// Is this browser capable of loading extensions? The headless shell — the small build `playwright install chromium-headless-shell` gives you — is compiled without the extension subsystem. It accepts the flags, starts, and loads nothing. Reporting "1 extension loaded" from that is a lie, so the capability is checked and passed on.

function supportsExtensions() {
  const binary = String(findExecutable() || "");
  if (!binary) return false;
  if (/headless[-_]shell/i.test(binary)) return false;
  return true;
}

function findExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  try {
    const found = chromium.executablePath();
    if (found && fs.existsSync(found)) return found;
  } catch {
    // playwright could not resolve its own path; fall through

  }
  const root = path.join(process.env.HOME || "/root", ".cache", "ms-playwright");
  try {
    for (const entry of fs.readdirSync(root)) {
      if (!entry.startsWith("chromium")) continue;
      for (const candidate of [
        path.join(root, entry, "chrome-linux64", "chrome"),
        path.join(root, entry, "chrome-linux", "chrome"),
        path.join(root, entry, "chrome-headless-shell-linux64", "chrome-headless-shell"),
      ]) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  } catch {
    // no playwright cache at all

  }
  return undefined;
}

module.exports = { perform, findExecutable, supportsExtensions };
