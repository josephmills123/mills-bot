"use strict";

// The parts of a browser's dev tools an agent actually needs. A model driving a page is blind in a specific way: it sees the DOM and the screenshot, but not the console errors that explain why nothing happened, and not the network traffic that shows what the app really called. Both are the difference between "the button did nothing" and "the request 401'd". Everything here attaches at page open and keeps a rolling buffer. Capture has to start before the interesting thing happens — an error logged during load is gone by the time anyone asks what went wrong.


const MAX_ENTRIES = 500;

// Console messages, page errors and failed requests, from page open onwards.

function attach(page, workspace) {
  if (page.__vexDevtools) return page.__vexDevtools;

  const state = {
    console: [],
    errors: [],
    network: [],
    workspace,
  };

  page.__vexDevtools = state;

  const push = (list, entry) => {
    list.push(entry);
    if (list.length > MAX_ENTRIES) list.shift();
  };

  page.on("console", (message) => {
    try {
      push(state.console, {
        level: message.type(),
        text: String(message.text() || "").slice(0, 2000),
        at: Date.now(),
        location: message.location() ? message.location().url : null,
      });
    } catch {
      // a message that cannot be read is not worth the turn

    }
  });

  page.on("pageerror", (err) => {
    try {
      push(state.errors, {
        // The stack is where the useful part is. The message alone says

        // "cannot read properties of undefined" and nothing about where.

        message: String(err && err.message ? err.message : err).slice(0, 1000),
        stack: String(err && err.stack ? err.stack : "").split("\n").slice(0, 6).join("\n"),
        at: Date.now(),
      });
    } catch {
      // ignore

    }
  });

  page.on("requestfailed", (req) => {
    try {
      push(state.network, {
        method: req.method(),
        url: req.url().slice(0, 400),
        type: req.resourceType(),
        status: null,
        failed: (req.failure() && req.failure().errorText) || "failed",
      });
    } catch {
      // ignore

    }
  });

  page.on("response", async (res) => {
    try {
      const req = res.request();
      const entry = {
        method: req.method(),
        url: res.url().slice(0, 400),
        type: req.resourceType(),
        status: res.status(),
        at: Date.now(),
      };

      // Only the interesting bodies are kept. Pulling every image into memory

      // would cost more than the whole buffer is worth, and an API response is

      // what anyone is actually looking for.

      const kind = req.resourceType();
      if (["xhr", "fetch", "document"].includes(kind)) {
        try {
          const body = await res.text();
          if (body) entry.body = body.slice(0, 4000);
        } catch {
          // a body that cannot be read is normal for a redirect or a stream

        }
      }

      push(state.network, entry);
    } catch {
      // ignore

    }
  });

  return state;
}

// What the page logged, newest last.

function consoleOf(page, options = {}) {
  const state = page.__vexDevtools;
  if (!state) return { available: false, note: "the page has not been opened yet" };

  const level = options.level ? String(options.level).toLowerCase() : null;
  let lines = state.console;
  if (level) lines = lines.filter((line) => line.level === level);
  if (options.limit) lines = lines.slice(-Math.max(1, Number(options.limit)));

  return {
    available: true,
    count: state.console.length,
    errors: state.errors.length,
    console: lines,
    pageErrors: state.errors.slice(-20),
    note:
      state.console.length || state.errors.length
        ? "newest last. errors first if the page is not behaving."
        : "nothing logged. the page may not have run any script yet.",
  };
}

// What the page actually requested, with status and API bodies.

function networkOf(page, options = {}) {
  const state = page.__vexDevtools;
  if (!state) return { available: false, note: "the page has not been opened yet" };

  let rows = state.network;
  const filter = options.filter ? String(options.filter) : null;
  if (filter) rows = rows.filter((row) => row.url.includes(filter));

  if (options.type) {
    const kind = String(options.type).toLowerCase();
    rows = rows.filter((row) => String(row.type || "").toLowerCase() === kind);
  }

  if (options.status) {
    const status = Number(options.status);
    rows = rows.filter((row) => Number(row.status) === status);
  }

  const apiOnly = rows.filter((row) => ["xhr", "fetch"].includes(row.type));

  return {
    available: true,
    captured: state.network.length,
    apiCalls: apiOnly.length,
    failed: rows.filter((row) => row.failed).length,
    requests: (options.limit ? rows.slice(-Number(options.limit)) : rows.slice(-60)),
    note: apiOnly.length
      ? "xhr/fetch entries carry a body — that is where the API responses are."
      : "no api calls captured yet. act on the page, then read this again.",
  };
}

// A readable tree of the page, for when the HTML is too big to read. `page.content()` on a modern app is tens of thousands of characters of noise. What a model needs is the small set of things a person could click or read: buttons, links, inputs, headings, and anything with an accessible name.

async function domOf(page, options = {}) {
  const limit = Math.max(10, Math.min(400, Number(options.limit) || 120));
  const root = options.selector || "body";

  return await page.evaluate(
    ({ rootSelector, max }) => {
      const host = document.querySelector(rootSelector);
      if (!host) return { found: false, selector: rootSelector };

      const INTERESTING = new Set([
        "A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "LABEL",
        "H1", "H2", "H3", "H4", "IMG", "CANVAS", "FORM",
      ]);

      const nameOf = (node) => {
        const aria = node.getAttribute && node.getAttribute("aria-label");
        if (aria) return aria.trim();
        const text = (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
        if (text) return text.slice(0, 120);
        if (node.placeholder) return `placeholder: ${node.placeholder}`;
        if (node.value) return `value: ${String(node.value).slice(0, 60)}`;
        if (node.alt) return `alt: ${node.alt}`;
        return "";
      };

      const out = [];
      const walk = (node, depth) => {
        if (out.length >= max || depth > 14) return;
        for (const child of Array.from(node.children || [])) {
          const tag = child.tagName;
          const interesting =
            INTERESTING.has(tag) ||
            (child.getAttribute && child.getAttribute("role")) ||
            (child.getAttribute && child.getAttribute("aria-label"));
          if (interesting) {
            const box = child.getBoundingClientRect();
            out.push({
              tag,
              name: nameOf(child),
              role: (child.getAttribute && child.getAttribute("role")) || null,
              id: child.id || null,
              cls: (child.className && String(child.className).slice(0, 60)) || null,
              href: tag === "A" ? String(child.getAttribute("href") || "").slice(0, 160) : undefined,
              at: {
                x: Math.round(box.left + box.width / 2),
                y: Math.round(box.top + box.height / 2),
              },
              size: { w: Math.round(box.width), h: Math.round(box.height) },
              visible: box.width > 0 && box.height > 0,
              depth,
            });
          }
          walk(child, depth + 1);
        }
      };

      walk(host, 0);
      return {
        found: true,
        selector: rootSelector,
        total: out.length,
        truncated: out.length >= max,
        elements: out,
        note:
          "`at` is the centre in CSS pixels — that is what tap's x/y wants. " +
          "an element with no name and no role is probably decorative.",
      };
    },
    { rootSelector: root, max: limit }
  );
}

// The whole session as a HAR, which is what every other tool reads. Written to a file rather than returned, because a HAR for a real app is megabytes and pasting it into a conversation helps nobody.

async function harOf(page, target, fs, path) {
  const state = page.__vexDevtools;
  if (!state) return { ok: false, error: "the page has not been opened yet" };

  const entries = state.network.map((row) => ({
    startedDateTime: new Date(row.at || Date.now()).toISOString(),
    time: 0,
    request: {
      method: row.method,
      url: row.url,
      httpVersion: "HTTP/1.1",
      headers: [],
      queryString: [],
      cookies: [],
      headersSize: -1,
      bodySize: -1,
    },
    response: {
      status: row.status || 0,
      statusText: row.failed ? row.failed : "",
      httpVersion: "HTTP/1.1",
      headers: [],
      cookies: [],
      content: {
        size: row.body ? row.body.length : 0,
        mimeType: "application/json",
        text: row.body || "",
      },
      redirectURL: "",
      headersSize: -1,
      bodySize: -1,
    },
    cache: {},
    timings: { send: 0, wait: 0, receive: 0 },
    _resourceType: row.type,
  }));

  const har = {
    log: {
      version: "1.2",
      creator: { name: "mills", version: "2.4" },
      pages: [],
      entries,
    },
  };

  fs.writeFileSync(target, JSON.stringify(har, null, 2), "utf8");
  return {
    ok: true,
    file: path.basename(target),
    entries: entries.length,
    bytes: fs.statSync(target).size,
    note: "send this with send_file, or read it with any HAR viewer.",
  };
}

module.exports = { attach, consoleOf, networkOf, domOf, harOf };
