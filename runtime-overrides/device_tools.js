"use strict";

const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const config = require("./config");
const TIMEOUT = 60000;

function run(file, args, timeout = TIMEOUT) {
  return new Promise((resolve) => execFile(file, args, { timeout, maxBuffer: 12 * 1024 * 1024, encoding: "utf8", windowsHide: true }, (err, stdout, stderr) => {
    const out = [stdout, stderr].filter(Boolean).join("\n").trim();
    if (err) {
      const code = typeof err.code === "number" ? ` (exit ${err.code})` : "";
      return resolve(`error: ${err.message}${code}${out ? `\n${out}` : ""}`);
    }
    resolve(out || "(command completed with no output)");
  }));
}
function workspace(userId) {
  const base = config.userWorkspace(userId);
  const dir = path.join(base, "device");
  fs.mkdirSync(dir, { recursive: true });
  return { base, dir };
}
function safeName(value, fallback) {
  const name = path.basename(String(value || fallback)).replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80);
  return name || fallback;
}
function number(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 10000) throw new Error(`${name} must be a number from 0 to 10000`);
  return String(Math.round(n));
}
function localFile(userId, value, extension) {
  const base = config.userWorkspace(userId);
  const file = path.resolve(base, String(value || ""));
  const relative = path.relative(base, file);
  if (!value || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("file must be inside your Mills workspace");
  if (extension && path.extname(file).toLowerCase() !== extension) throw new Error(`file must be a ${extension} file`);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error("file does not exist in your Mills workspace");
  return file;
}
function adbDevices(output) {
  return String(output).split(/\r?\n/).slice(1).map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 2).map((parts) => ({ id: parts[0], state: parts[1] }));
}

async function captureAndroidScreenshot(userId, id, args = {}) {
  const { dir } = workspace(userId);
  const file = path.join(dir, safeName(args.filename, "android-" + Date.now() + ".png"));
  const adb = process.env.ADB_PATH || "adb";
  const binary = await new Promise((resolve) => execFile(adb, ["-s", id, "exec-out", "screencap", "-p"], {
    encoding: "buffer", timeout: TIMEOUT, maxBuffer: 20 * 1024 * 1024,
  }, (err, stdout, stderr) => resolve(err ? "error: " + String(stderr || err.message || "screenshot failed") : stdout)));
  if (typeof binary === "string") return binary;
  if (!binary || !binary.length) return "error: Android returned an empty screenshot";
  fs.writeFileSync(file, binary);
  if (args.chat_id) return sendTelegramPhoto(file, { ...args, target: "android" });
  return "Android screenshot saved: " + path.relative(config.userWorkspace(userId), file);
}

async function evaluateChromePage(webSocketUrl, expression) {
  const WebSocketImpl = globalThis.WebSocket || require("ws");
  const socket = new WebSocketImpl(webSocketUrl);
  const add = (name, handler, once = false) => {
    if (typeof socket.addEventListener === "function") socket.addEventListener(name, handler, once ? { once: true } : undefined);
    else if (once && typeof socket.once === "function") socket.once(name, handler);
    else socket.on(name, handler);
  };
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Chrome DevTools WebSocket open timed out")), 5000);
    add("open", () => { clearTimeout(timer); resolve(); }, true);
    add("error", error => { clearTimeout(timer); reject(new Error(error && error.message || "Chrome DevTools WebSocket failed")); }, true);
  });
  const response = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { socket.close(); } catch {}
      reject(new Error("Chrome DevTools evaluation timed out"));
    }, 5000);
    add("message", event => {
      const raw = event && typeof event === "object" && "data" in event ? event.data : event;
      const messageText = Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw);
      let message;
      try { message = JSON.parse(messageText); } catch { return; }
      if (message.id !== 1) return;
      clearTimeout(timer);
      resolve(message);
    });
    socket.send(JSON.stringify({
      id: 1,
      method: "Runtime.evaluate",
      params: { expression, returnByValue: true, awaitPromise: true }
    }));
  });
  try { socket.close(); } catch {}
  if (response.error) throw new Error(response.error.message || "Chrome DevTools evaluation failed");
  if (response.result && response.result.exceptionDetails) {
    throw new Error(response.result.exceptionDetails.text || "Chrome page evaluation failed");
  }
  return response.result && response.result.result ? response.result.result.value : undefined;
}

async function sendTelegramPhoto(file, args = {}) {
  const chatId = String(args.chat_id || "").trim();
  if (!chatId) return "Screenshot saved locally, but no Telegram chat was supplied for delivery.";
  const botName = String(args.bot_name || "mills").toLowerCase();
  const token = botName === "favour" ? process.env.FAVOUR_TELEGRAM_BOT_TOKEN : process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return "error: Telegram delivery token is unavailable on the device worker";
  const form = new FormData();
  form.append("chat_id", chatId);
  form.append("photo", new Blob([fs.readFileSync(file)], { type: "image/png" }), path.basename(file));
  form.append("caption", "Screenshot from the " + (args.target || "device") + " worker");
  const response = await fetch("https://api.telegram.org/bot" + token + "/sendPhoto", { method: "POST", body: form, signal: AbortSignal.timeout(30000) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) return "error: Telegram screenshot delivery failed: " + String(result.description || response.statusText || response.status);
  return "Screenshot captured and delivered to Telegram chat " + chatId + ".";
}

async function android(userId, args = {}) {
  const action = String(args.action || "status").toLowerCase();
  const adb = process.env.ADB_PATH || "adb";
  const call = async (...argv) => run(adb, argv);
  const listing = await call("devices", "-l");
  if (listing.startsWith("error:")) return `Android ADB is unavailable. ${listing}`;
  const ready = adbDevices(listing).filter((device) => device.state === "device");
  if (!ready.length) return `No Android device is ready. ADB reported:\n${listing}`;
  const requested = String(args.device || "").trim();
  const selected = requested ? ready.find((device) => device.id === requested) :
    (ready.find((device) => device.id === "emulator-5554") || ready[0]);
  if (!selected) return `Requested Android device '${requested}' is not connected and ready. Available: ${ready.map((d) => d.id).join(", ")}`;
  const id = selected.id;
  const cmd = async (...argv) => call("-s", id, ...argv);

  if (action === "network") {
    await cmd("shell", "settings", "put", "global", "airplane_mode_on", "0");
    await cmd("shell", "am", "broadcast", "-a", "android.intent.action.AIRPLANE_MODE", "--ez", "state", "false");
    await cmd("shell", "svc", "wifi", "enable");
    await cmd("shell", "svc", "data", "enable");
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const [airplane, dnsServer, dnsServer2, connectivity, wifi, route, address, dnsProps, dnsPing, ipPing, curlPath, wgetPath] = await Promise.all([
      cmd("shell", "settings", "get", "global", "airplane_mode_on"),
      cmd("shell", "getprop", "net.dns1"),
      cmd("shell", "getprop", "net.dns2"),
      cmd("shell", "dumpsys", "connectivity"),
      cmd("shell", "dumpsys", "wifi"),
      cmd("shell", "ip", "route"),
      cmd("shell", "ip", "addr"),
      cmd("shell", "sh", "-c", "getprop | grep -i dns"),
      cmd("shell", "ping", "-c", "1", "-W", "5", "facebook.com"),
      cmd("shell", "ping", "-c", "1", "-W", "5", "1.1.1.1"),
      cmd("shell", "sh", "-c", "command -v curl"),
      cmd("shell", "sh", "-c", "command -v wget")
    ]);
    const active = /\bCONNECTED\b|\bVALIDATED\b/i.test(String(connectivity));
    const routeOk = /(?:^|\s)default\s|0\.0\.0\.0\/0|::\/0/i.test(String(route) + "\n" + String(connectivity));
    const dnsOk = !String(dnsPing).startsWith("error:") && /1 received|bytes from/i.test(String(dnsPing));
    const ipOk = !String(ipPing).startsWith("error:") && /1 received|bytes from/i.test(String(ipPing));
    const connLines = String(connectivity).split(/\r?\n/).filter((line) => /Active default network|NetworkAgentInfo|VALIDATED|CONNECTED|DISCONNECTED|TRANSPORT_WIFI|TRANSPORT_CELLULAR|INTERNET|LinkProperties|DnsAddresses|Routes/i.test(line)).slice(0, 18).join("\n");
    const wifiLines = String(wifi).split(/\r?\n/).filter((line) => /Wi-Fi is|mWifiInfo|SSID|Supplicant state|WifiInfo|ConnectedState|NetworkInfo/i.test(line)).slice(0, 12).join("\n");
    return "Android network check · " + id + "\nAirplane mode: " + String(airplane).trim() + "\nDNS servers: " + (String(dnsServer).trim() || "none") + ", " + (String(dnsServer2).trim() || "none") + "\nConnectivity flag: " + active + "\nDNS ping: " + (dnsOk ? "PASS" : "NO REPLY") + "\nIP ping: " + (ipOk ? "PASS" : "NO REPLY") + "\nRoutes: " + String(route).trim().slice(0, 700) + "\nInterfaces: " + String(address).trim().slice(0, 700) + "\nDNS properties: " + String(dnsProps).trim().slice(0, 500) + "\nConnectivity detail:\n" + connLines + "\nWi-Fi detail:\n" + wifiLines + "\nAndroid curl: " + String(curlPath).trim() + "\nAndroid wget: " + String(wgetPath).trim() + "\nANDROID_CONNECTIVITY_ACTIVE=" + active + "\nANDROID_DEFAULT_ROUTE=" + routeOk + "\nANDROID_INTERNET_CAPABILITY=" + /\bINTERNET\b/i.test(String(connectivity)) + "\nANDROID_SYSTEM_VALIDATED=" + /\bVALIDATED\b/i.test(String(connectivity)) + "\nDNS from Android: " + ((String(connectivity).match(/DnsAddresses: \[([^\]]*)\]/i) || [])[1] || "not reported");
  }
  if (action === "open_url" || action === "download") {
    let url;
    try { url = new URL(String(args.url || "")); } catch { return "error: provide a valid website URL"; }
    if (!["http:", "https:"].includes(url.protocol)) return "error: website URL must use HTTP or HTTPS";
    const capture = async (report) => {
      const shot = await captureAndroidScreenshot(userId, id, {
        ...args,
        filename: args.filename || ("website-" + Date.now() + ".png")
      });
      return String(report) + "\n" + String(shot);
    };
    const opened = await cmd("shell", "am", "start", "-a", "android.intent.action.VIEW", "-c", "android.intent.category.BROWSABLE", "-d", url.href);
    if (String(opened).startsWith("error:")) return capture("error: Android could not open " + url.href + ": " + opened);

    let lastXml = "";
    let lastDumpResult = "";
    const readUi = async () => {
      lastDumpResult = String(await cmd("shell", "uiautomator", "dump", "/sdcard/mills-window.xml"));
      lastXml = String(await cmd("shell", "cat", "/sdcard/mills-window.xml"));
      if (lastXml && !lastXml.startsWith("error:")) {
        const { dir } = workspace(userId);
        fs.writeFileSync(path.join(dir, "android-browser-ui.xml"), lastXml, "utf8");
      }
      return lastXml;
    };
    const decodeUi = value => String(value || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
    const onboardingActions = [];
    const onboardingButtons = [
      /use without an? account/i,
      /continue without an? account/i,
      /no thanks/i,
      /not now/i,
      /^skip$/i,
      /accept\s*(?:&|and)\s*continue/i
    ];
    // Chrome's first-run account screen consumes the first URL intent. Dismiss
    // only account/sync onboarding choices, never the Add account/sign-in option.
    await new Promise(resolve => setTimeout(resolve, 1800));
    for (let step = 0; step < 8; step++) {
      const xml = await readUi();
      const nodes = [...xml.matchAll(/<node\b[^>]*>/g)].map(match => match[0]);
      let tapped = false;
      let node = nodes.find(tag => tag.includes('resource-id="com.android.chrome:id/signin_fre_dismiss_button"'));
      if (!node) {
        for (const pattern of onboardingButtons) {
          node = nodes.find(tag => {
            const text = decodeUi((tag.match(/\btext="([^"]*)"/) || [])[1] || "");
            const desc = decodeUi((tag.match(/\bcontent-desc="([^"]*)"/) || [])[1] || "");
            return pattern.test(text || desc);
          });
          if (node) break;
        }
      }
      if (node) {
        const label = decodeUi((node.match(/\btext="([^"]*)"/) || [])[1] || (node.match(/\bcontent-desc="([^"]*)"/) || [])[1] || "Chrome account setup skipped");
        const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
        if (bounds) {
          const x = Math.round((Number(bounds[1]) + Number(bounds[3])) / 2);
          const y = Math.round((Number(bounds[2]) + Number(bounds[4])) / 2);
          await cmd("shell", "input", "tap", String(x), String(y));
          onboardingActions.push(label);
          tapped = true;
          await new Promise(resolve => setTimeout(resolve, 1400));
          await cmd("shell", "am", "start", "-a", "android.intent.action.VIEW", "-c", "android.intent.category.BROWSABLE", "-d", url.href);
          await new Promise(resolve => setTimeout(resolve, 1200));
        }
      }
      if (!tapped) {
        await new Promise(resolve => setTimeout(resolve, 1200));
        continue;
      }
    }

    const expectedHost = url.hostname.toLowerCase().replace(/^www\./, "");
    await cmd("forward", "--remove", "tcp:9222").catch(() => {});
    const forwarded = await cmd("forward", "tcp:9222", "localabstract:chrome_devtools_remote");
    let lastPage = null;
    let lastConnectivity = "";
    let cdpError = String(forwarded).startsWith("error:") ? String(forwarded) : "";
    let cdpFailures = 0;
    let lastDom = null;
    let metaPromptDismissed = false;
    const inspectExpression = "(() => { const bodyText=(document.body&&document.body.innerText||'').trim(); return {url:location.href,title:document.title,readyState:document.readyState,text:bodyText.slice(0,5000),buttons:Array.from(document.querySelectorAll('button,[role=button],input[type=button],input[type=submit]')).map(el=>({text:String(el.innerText||el.value||el.getAttribute('aria-label')||'').trim()}))}; })()";
    for (let attempt = 1; attempt <= 20; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      lastConnectivity = String(await cmd("shell", "dumpsys", "connectivity"));
      try {
        const response = await fetch("http://127.0.0.1:9222/json", { signal: AbortSignal.timeout(3500) });
        if (!response.ok) throw new Error("Chrome DevTools HTTP " + response.status);
        const targets = await response.json();
        const pages = Array.isArray(targets) ? targets.filter(item => item && item.type === "page") : [];
        lastPage = pages.find(item => {
          try {
            const host = new URL(item.url).hostname.toLowerCase();
            return host === expectedHost || host.endsWith("." + expectedHost);
          } catch { return false; }
        }) || null;
        if (!lastPage) continue;
        const currentHost = new URL(lastPage.url).hostname.toLowerCase();
        const hostMatches = currentHost === expectedHost || currentHost.endsWith("." + expectedHost);
        if (!hostMatches || !String(lastPage.title || "").trim() || !lastPage.webSocketDebuggerUrl) continue;

        try {
          let details = await evaluateChromePage(
            lastPage.webSocketDebuggerUrl.replace(/^ws:\/\/localhost(?=:)/, "ws://127.0.0.1"),
            inspectExpression
          );
          lastDom = details || null;
          if (details && /Already logged in on another Meta app\?/i.test(details.text || "")) {
            const hasCancel = Array.isArray(details.buttons) && details.buttons.some(button => /^cancel$/i.test(button.text || ""));
            if (hasCancel) {
              const clicked = await evaluateChromePage(
                lastPage.webSocketDebuggerUrl.replace(/^ws:\/\/localhost(?=:)/, "ws://127.0.0.1"),
                "(() => { const el = Array.from(document.querySelectorAll('button,[role=button],input[type=button],input[type=submit]')).find(node => /^cancel$/i.test(String(node.innerText||node.value||node.getAttribute('aria-label')||'').trim())); if (!el) return false; el.click(); return true; })()"
              );
              if (clicked) {
                metaPromptDismissed = true;
                await new Promise(resolve => setTimeout(resolve, 1800));
                details = await evaluateChromePage(
                  lastPage.webSocketDebuggerUrl.replace(/^ws:\/\/localhost(?=:)/, "ws://127.0.0.1"),
                  inspectExpression
                );
                lastDom = details || null;
              }
            }
          }

          const metaPromptStillVisible = Boolean(details && /Already logged in on another Meta app\?/i.test(details.text || ""));
          const renderedText = String(details && details.text || "").trim();
          const pageReady = Boolean(details && details.readyState === "complete" && renderedText.length >= 30);
          if (pageReady && !metaPromptStillVisible) {
            const pageReport = (metaPromptDismissed
              ? " Dismissed the optional Meta app sign-in prompt using Cancel; no account was signed in."
              : "") + " Rendered page text: " + renderedText.slice(0, 240).replace(/\s+/g, " ");
            const onboardingReport = " Chrome onboarding: " + (onboardingActions.join(" -> ") || "none required") + ".";
            return capture("VERIFIED: " + details.url + " is fully rendered in Android Chrome on " + id + ". Page title: " + String(details.title || lastPage.title).slice(0, 180) + ". Verification: Chrome DevTools DOM and rendered text." + onboardingReport + pageReport);
          }
          cdpError = metaPromptStillVisible
            ? "optional Meta sign-in prompt remains visible"
            : "website is still rendering (readyState=" + String(details && details.readyState) + ", visibleTextLength=" + renderedText.length + ")";
        } catch (error) {
          cdpError = "Chrome DOM verification: " + String(error.message || error);
          cdpFailures += 1;
          // Keep polling: transient CDP startup/renderer errors are common while Chrome is still loading.
        }
      } catch (error) {
        cdpError = String(error.message || error);
        cdpFailures += 1;
        // Keep polling: transient CDP startup/renderer errors are common while Chrome is still loading.
      }
    }
    // Some emulator builds do not expose Chrome's DevTools socket. In that
    // case, verify the foreground browser and rendered accessibility tree,
    // not just the Android intent launch or the address bar.
    const [activity, sockets, packagePath] = await Promise.all([
      cmd("shell", "dumpsys", "activity", "activities"),
      cmd("shell", "cat", "/proc/net/unix"),
      cmd("shell", "pm", "path", "com.android.chrome")
    ]);
    const xml = await readUi();
    const dumpResult = lastDumpResult;
    const nodeTags = [...xml.matchAll(/<node\b[^>]*>/g)].map(match => match[0]);
    const decode = value => String(value || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
    const attrs = tag => ({
      text: decode((tag.match(/\btext="([^"]*)"/) || [])[1] || ""),
      desc: decode((tag.match(/\bcontent-desc="([^"]*)"/) || [])[1] || ""),
      id: decode((tag.match(/\bresource-id="([^"]*)"/) || [])[1] || "")
    });
    const allNodes = nodeTags.map(attrs);
    const urlNode = allNodes.find(node => /url_bar|location_bar/i.test(node.id));
    const visibleHost = xml.toLowerCase().includes(expectedHost) ||
      String(urlNode && (urlNode.text + " " + urlNode.desc)).toLowerCase().includes(expectedHost);
    const pageMarker = xml.search(/resource-id="com\.android\.chrome:id\/(?:page_container|web_contents)/i);
    const pageXml = pageMarker >= 0 ? xml.slice(pageMarker) : xml;
    const pageNodes = [...pageXml.matchAll(/<node\b[^>]*>/g)].map(match => attrs(match[0]));
    const chromeUi = new Set(["back", "forward", "reload", "refresh", "home", "tabs", "more options", "search or type url", "search or type web address", "close tab", "new tab", "menu"]);
    const pageLabels = pageNodes
      .map(node => node.text || node.desc)
      .map(value => value.trim())
      .filter(value => value.length > 2 && !value.toLowerCase().includes(expectedHost) && !chromeUi.has(value.toLowerCase()))
      .slice(0, 20);
    const foregroundChrome = /com\.android\.chrome|Chrome/i.test(String(activity));
    const startPage = /discover|shortcuts|popular sites|continue where you left off|articles for you/i.test(pageLabels.join(" "));
    const pageContent = pageLabels.length > 0 && !startPage;
    if (visibleHost && foregroundChrome && pageContent) {
      return capture("VERIFIED: " + url.href + " is displayed in Android Chrome on " + id + ". Verification: Chrome accessibility tree. Visible page content: " + pageLabels.join(" | ").slice(0, 500));
    }

    const validated = lastConnectivity ? /\bVALIDATED\b/i.test(lastConnectivity) : null;
    const socketLines = String(sockets).split(/\r?\n/).filter(line => /chrome_devtools_remote/i.test(line)).slice(0, 4).join(" | ");
    const detail = [
      "CDP=" + (cdpError || "no matching page target"),
      "CDP last page state=" + (lastDom ? JSON.stringify({ url: lastDom.url, title: lastDom.title, readyState: lastDom.readyState, visibleTextLength: String(lastDom.text || "").length }) : "unavailable"),
      "ADB forward=" + String(forwarded).slice(0, 160),
      "Chrome package=" + String(packagePath).trim().slice(0, 120),
      "Chrome sockets=" + (socketLines || "not found"),
      "Chrome onboarding actions=" + (onboardingActions.join(" -> ") || "none"),
      "UI dump=" + String(dumpResult).slice(0, 120),
      "foreground Chrome=" + foregroundChrome,
      "address bar matched=" + visibleHost,
      "visible page text=" + (pageLabels.join(" | ") || "none"),
      "Android network validated=" + validated
    ].join("; ");
    return capture("error: Android launched a browser for " + url.href + " but could not verify the requested website. " + detail + ". The screenshot shows the actual device state.");
  }
  if (action === "status") {
    const [model, version, size, foreground] = await Promise.all([
      cmd("shell", "getprop", "ro.product.model"), cmd("shell", "getprop", "ro.build.version.release"),
      cmd("shell", "wm", "size"), cmd("shell", "dumpsys", "activity", "activities"),
    ]);
    const failed = [model, version, size].find((value) => String(value).startsWith("error:"));
    if (failed) return failed;
    const top = String(foreground).match(/mResumedActivity[^\n]*/)?.[0] || "foreground app unavailable";
    return `Android device: ${id}\nModel: ${String(model).trim()}\nAndroid: ${String(version).trim()}\nDisplay: ${String(size).trim()}\n${top}`;
  }
  if (action === "screenshot") return captureAndroidScreenshot(userId, id, args);
  if (action === "download") {
    let url;
    try { url = new URL(String(args.url || "")); } catch { return "error: provide a direct APK download URL"; }
    if (url.protocol !== "https:" || !url.pathname.toLowerCase().endsWith(".apk")) return "error: Android app downloads require a direct HTTPS .apk URL";
    const publisherDomain = String(args.publisher_domain || "").toLowerCase().replace(/^www\./, "").trim();
    const downloadHost = url.hostname.toLowerCase().replace(/^www\./, "");
    if (!publisherDomain || !(downloadHost === publisherDomain || downloadHost.endsWith("." + publisherDomain))) return "error: APK URL must be hosted on the verified publisher_domain; third-party mirrors are not accepted.";
    const response = await fetch(url.href, { headers: { "user-agent": "UnknownTech-Mills/1.0 (+https://eunknowntech.com)", "accept": "application/vnd.android.package-archive,application/octet-stream" }, signal: AbortSignal.timeout(30000), redirect: "follow" });
    if (!response.ok) return "error: APK download returned HTTP " + response.status;
    const declared = Number(response.headers.get("content-length") || 0);
    if (declared > 300 * 1024 * 1024) return "error: APK exceeds the 300 MB download limit";
    const binary = Buffer.from(await response.arrayBuffer());
    if (!binary.length || binary.length > 300 * 1024 * 1024 || binary[0] !== 0x50 || binary[1] !== 0x4b) return "error: download was not a valid APK archive";
    const base = config.userWorkspace(userId);
    const dir = path.join(base, "downloads", "apps");
    fs.mkdirSync(dir, { recursive: true });
    const filename = safeName(args.filename, "app-" + Date.now() + ".apk");
    if (path.extname(filename).toLowerCase() !== ".apk") return "error: APK filename must end in .apk";
    const file = path.join(dir, filename);
    fs.writeFileSync(file, binary, { flag: "wx" });
    return "ANDROID_APP_DOWNLOAD_VERIFIED\nFile: " + path.relative(base, file).split(path.sep).join("/") + "\nBytes: " + binary.length + "\nSHA-256: " + require("crypto").createHash("sha256").update(binary).digest("hex") + "\nSource: " + response.url;
  }
  if (action === "install") {
    const apk = localFile(userId, args.file || args.path, ".apk");
    const result = await cmd("install", "-r", apk);
    if (/^error:|Failure/i.test(result)) return `Android app installation failed: ${result}`;
    if (!/\bSuccess\b/i.test(result)) return `Android installation did not confirm success: ${result}`;
    return `Successfully installed ${path.basename(apk)} on ${id}.`;
  }
  if (action === "tap") return cmd("shell", "input", "tap", number(args.x, "x"), number(args.y, "y"));
  if (action === "swipe") return cmd("shell", "input", "swipe", number(args.x1, "x1"), number(args.y1, "y1"), number(args.x2, "x2"), number(args.y2, "y2"), number(args.duration_ms || 350, "duration_ms"));
  if (action === "type") {
    const value = String(args.text || "");
    if (value.length > 2000) return "error: text is limited to 2000 characters";
    const encoded = value.replace(/%/g, "%25").replace(/ /g, "%s").replace(/[&<>"'`]/g, "");
    return cmd("shell", "input", "text", encoded);
  }
  if (action === "key") {
    const keys = { enter: "66", back: "4", home: "3", recent: "187", menu: "82", volume_up: "24", volume_down: "25", power: "26", tab: "61", delete: "67" };
    const key = keys[String(args.key || "").toLowerCase()];
    if (!key) return `unsupported key. choose: ${Object.keys(keys).join(", ")}`;
    return cmd("shell", "input", "keyevent", key);
  }
  if (action === "launch") {
    const pkg = String(args.package || "").trim();
    if (!/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/.test(pkg)) return "error: provide an Android package name";
    return cmd("shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1");
  }
  if (action === "play_store_status") {
    const playStore = await cmd("shell", "pm", "path", "com.android.vending");
    if (String(playStore).startsWith("error:") || !String(playStore).includes("package:")) return "ANDROID_PLAY_STORE_INSTALLED=false\\n" + String(playStore);
    return "ANDROID_PLAY_STORE_INSTALLED=true\\n" + String(playStore);
  }
  if (action === "apps") return cmd("shell", "pm", "list", "packages", "-3");
  if (action === "back") return cmd("shell", "input", "keyevent", "4");
  if (action === "home") return cmd("shell", "input", "keyevent", "3");
  if (action === "notifications") return cmd("shell", "cmd", "statusbar", "expand-notifications");
  return "unknown Android action. use status, screenshot, install, tap, swipe, type, key, launch, apps, back, home, notifications";
}

const PS = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$action = $env:MILLS_DEVICE_ACTION
switch ($action) {
  'open_url' {
    $url = [uri]$env:MILLS_DEVICE_URL
    if ($url.Scheme -notin @('http','https')) { throw 'Only HTTP and HTTPS URLs are supported.' }

    # Use a dedicated browser profile and DevTools endpoint.
    # This endpoint is also used by the controller's browser worker health checks. Page readiness is checked from the requested URL, not a process title. Hosted Windows
    # runners may launch Edge in a non-interactive process with no window title;
    # CDP confirms the actual page is loaded and usable by browser automation.
    $browserCandidates = @(
      (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),
      (Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Microsoft\Edge\Application\msedge.exe'),
      (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\Application\msedge.exe'),
      (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
      (Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Google\Chrome\Application\chrome.exe')
    )
    $browserExe = $browserCandidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
    if (-not $browserExe) {
      $command = Get-Command msedge.exe,chrome.exe -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($command) { $browserExe = $command.Source }
    }
    if (-not $browserExe) { throw 'No supported browser executable (Microsoft Edge or Google Chrome) was found.' }
    $debugPort = 9333
    $profile = Join-Path $env:TEMP ('mills-browser-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $profile -Force | Out-Null
    $browserArgs = @('--new-window','--no-first-run','--no-default-browser-check',('--remote-debugging-port=' + $debugPort),('--user-data-dir=' + $profile),$url.AbsoluteUri)
    Start-Process -FilePath $browserExe -ArgumentList $browserArgs -ErrorAction Stop
    $page = $null
    $deadline = (Get-Date).AddSeconds(60)
    while ((Get-Date) -lt $deadline) {
      try {
        $targets = Invoke-RestMethod -Uri ('http://127.0.0.1:' + $debugPort + '/json/list') -TimeoutSec 2
        $page = $targets | Where-Object { $_.type -eq 'page' -and $_.url -like ($url.Host + '*') } | Select-Object -First 1
        if (-not $page) { $page = $targets | Where-Object { $_.type -eq 'page' -and $_.url -eq $url.AbsoluteUri } | Select-Object -First 1 }
        if ($page -and $page.webSocketDebuggerUrl) { break }
      } catch {}
      Start-Sleep -Seconds 1
    }
    if (-not $page) { throw ('WINDOWS_BROWSER_PAGE_NOT_VERIFIED: browser did not expose the requested page through DevTools within 60 seconds; port=' + $debugPort) }

    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap($bounds.Width,$bounds.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($bounds.Location,[System.Drawing.Point]::Empty,$bounds.Size)
    $bmp.Save($env:MILLS_DEVICE_FILE,[System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    Write-Output ('WINDOWS_BROWSER_PAGE_READY: process=' + [System.IO.Path]::GetFileNameWithoutExtension($browserExe) + '; title=' + $page.title + '; url=' + $page.url + '; devtoolsPort=' + $debugPort + '; screenshot=' + $env:MILLS_DEVICE_FILE + '; NOTE=page target verified through local DevTools; screenshot captured separately.')
  }
  'network' {
    $targets = @('https://example.com/','https://www.facebook.com/','https://api.telegram.org/','https://mills-favour-mcp.josephego95.workers.dev/health')
    $reachable = 0
    foreach ($url in $targets) {
      try {
        $response = Invoke-WebRequest -Uri $url -Method Get -UseBasicParsing -MaximumRedirection 5 -TimeoutSec 12
        $reachable++
        Write-Output ('HTTPS PASS {0} status={1}' -f ([uri]$url).Host,[int]$response.StatusCode)
      } catch {
        $status = $null
        try { $status = [int]$_.Exception.Response.StatusCode } catch {}
        if ($status) {
          $reachable++
          Write-Output ('HTTPS REACHED {0} status={1}' -f ([uri]$url).Host,$status)
        } else {
          Write-Output ('HTTPS FAIL {0}: {1}' -f ([uri]$url).Host,$_.Exception.Message)
        }
      }
    }
    if ($reachable -eq 0) { throw 'No HTTPS endpoint was reachable from the Windows worker. Check DNS, outbound TCP/443, proxy and firewall policy.' }
    Write-Output ('WINDOWS_HTTPS_REACHABLE={0}/{1}' -f $reachable,$targets.Count)
  }
  'status' {
    $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $active = (Get-Process | Where-Object {$_.MainWindowHandle -ne 0} | Select-Object -First 15 ProcessName,Id,MainWindowTitle | ConvertTo-Json -Compress)
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    $choco = Get-Command choco -ErrorAction SilentlyContinue
    Write-Output (('screen={0}x{1}' -f $screen.Width,$screen.Height) + [Environment]::NewLine + ('windows={0}' -f $active) + [Environment]::NewLine + ('winget={0}; choco={1}' -f [bool]$winget,[bool]$choco))
  }
  'screenshot' {
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap($bounds.Width,$bounds.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($bounds.Location,[System.Drawing.Point]::Empty,$bounds.Size)
    $bmp.Save($env:MILLS_DEVICE_FILE,[System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose(); Write-Output 'screenshot saved'
  }
  'click' {
    Add-Type @'
using System; using System.Runtime.InteropServices;
public class Mouse { [DllImport("user32.dll")] public static extern void SetCursorPos(int X,int Y); [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint x,uint y,uint d,UIntPtr e); }
'@
    [Mouse]::SetCursorPos([int]$env:MILLS_DEVICE_X,[int]$env:MILLS_DEVICE_Y)
    [Mouse]::mouse_event(2,0,0,0,[UIntPtr]::Zero); [Mouse]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
    Write-Output 'clicked'
  }
  'type' { [System.Windows.Forms.SendKeys]::SendWait($env:MILLS_DEVICE_TEXT); Write-Output 'typed' }
  'key' {
    $map = @{enter='{ENTER}'; tab='{TAB}'; esc='{ESC}'; escape='{ESC}'; backspace='{BACKSPACE}'; delete='{DELETE}'; up='{UP}'; down='{DOWN}'; left='{LEFT}'; right='{RIGHT}'; ctrl_l='^a'; ctrl_c='^c'; ctrl_v='^v'; alt_f4='%{F4}'; win_d='^{ESC}'}
    $k = $env:MILLS_DEVICE_KEY.ToLower(); if (!$map.ContainsKey($k)) { throw 'unsupported key' }
    [System.Windows.Forms.SendKeys]::SendWait($map[$k]); Write-Output 'key sent'
  }
  'launch' {
    $target = $env:MILLS_DEVICE_TARGET
    if ($target -notmatch '^[A-Za-z0-9 _.:\\/-]{1,240}$') { throw 'invalid application target' }
    Start-Process -FilePath $target -ErrorAction Stop; Write-Output 'launch requested'
  }
  'download' {
    $url = [uri]$env:MILLS_DEVICE_URL
    if ($url.Scheme -ne 'https') { throw 'App downloads require HTTPS.' }
    $publisherDomain = ([string]$env:MILLS_DEVICE_PUBLISHER_DOMAIN).ToLowerInvariant().Trim()
    if ($publisherDomain.StartsWith('www.')) { $publisherDomain = $publisherDomain.Substring(4) }
    $downloadHost = $url.Host.ToLowerInvariant()
    if ([string]::IsNullOrWhiteSpace($publisherDomain) -or !($downloadHost -eq $publisherDomain -or $downloadHost.EndsWith('.' + $publisherDomain))) { throw 'Installer URL must be hosted on the verified publisher_domain; third-party mirrors are not accepted.' }
    $extension = [System.IO.Path]::GetExtension($url.AbsolutePath).ToLowerInvariant()
    if ($extension -notin @('.exe','.msi','.msix','.appx')) { throw 'Windows app download must be an .exe, .msi, .msix or .appx installer.' }
    Invoke-WebRequest -Uri $url.AbsoluteUri -OutFile $env:MILLS_DEVICE_FILE -MaximumRedirection 5 -TimeoutSec 180
    $download = Get-Item -LiteralPath $env:MILLS_DEVICE_FILE
    if ($download.Length -le 0 -or $download.Length -gt 314572800) { Remove-Item -LiteralPath $env:MILLS_DEVICE_FILE -Force -ErrorAction SilentlyContinue; throw 'Downloaded installer is empty or exceeds 300 MB.' }
    Write-Output ('WINDOWS_APP_DOWNLOAD_VERIFIED: file=' + $download.FullName + '; bytes=' + $download.Length + '; source=' + $url.Host)
  }
  'install_file' {
    $installer = $env:MILLS_DEVICE_TARGET
    if (!(Test-Path -LiteralPath $installer -PathType Leaf)) { throw 'Installer file does not exist in the Windows worker workspace.' }
    $extension = [System.IO.Path]::GetExtension($installer).ToLowerInvariant()
    if ($extension -eq '.msi') {
      $process = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', ('"' + $installer + '"'), '/qn', '/norestart') -Wait -PassThru
    } elseif ($extension -in @('.msix','.appx')) {
      Add-AppxPackage -Path $installer -ErrorAction Stop
      Write-Output ('WINDOWS_APP_INSTALL_VERIFIED: ' + $installer)
      break
    } elseif ($extension -eq '.exe') {
      $process = Start-Process -FilePath $installer -Wait -PassThru
    } else { throw 'Unsupported Windows installer extension.' }
    if ($process.ExitCode -ne 0) { throw ('Installer exited with code ' + $process.ExitCode) }
    Write-Output ('WINDOWS_APP_INSTALL_VERIFIED: file=' + $installer + '; exit=' + $process.ExitCode)
  }
  'install' {
    $id = $env:MILLS_DEVICE_TARGET
    if ($id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{1,120}$') { throw 'provide an exact winget package ID' }
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) {
      $installOutput = & winget install --id $id --exact --silent --accept-package-agreements --accept-source-agreements 2>&1 | Out-String
      $installExit = $LASTEXITCODE
      if ($installExit -ne 0 -and $installOutput -match 'already installed|No available upgrade found') {
        Write-Output "$id is already installed; winget confirmed the package."
      } elseif ($installExit -ne 0) {
        throw "winget installation failed with exit code $installExit. $installOutput"
      } else {
        Write-Output "Successfully installed $id with winget."
      }
    } else {
      $choco = Get-Command choco -ErrorAction SilentlyContinue
      if (!$choco) { throw 'No supported Windows package manager (winget or choco) is installed.' }
      $chocoId = switch ($id) { '7zip.7zip' { '7zip' } 'SumatraPDF.SumatraPDF' { 'sumatrapdf' } default { $id } }
      & choco install $chocoId -y --no-progress
      if ($LASTEXITCODE -ne 0) { throw "Chocolatey installation failed with exit code $LASTEXITCODE" }
      Write-Output "Successfully installed $id with Chocolatey."
    }
  }
  'search_apps' {
    $query = [string]$env:MILLS_DEVICE_QUERY
    if ([string]::IsNullOrWhiteSpace($query)) { throw 'provide an app name to search for' }
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if (!$winget) { throw 'winget is not installed on this Windows worker; use the Microsoft Store search link.' }
    $searchOutput = & winget search --query $query --accept-source-agreements 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { throw "winget search failed with exit code $LASTEXITCODE. $searchOutput" }
    Write-Output $searchOutput
  }
  'apps' {
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) { & winget list --accept-source-agreements; if ($LASTEXITCODE -ne 0) { throw "winget list failed with exit code $LASTEXITCODE" } }
    else { Get-ItemProperty HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*,HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\* | Where-Object DisplayName | Select-Object -ExpandProperty DisplayName }
  }
  'processes' { Get-Process | Where-Object {$_.MainWindowHandle -ne 0} | Select-Object ProcessName,Id,MainWindowTitle | Format-Table -AutoSize | Out-String }
  default { throw 'unknown Windows desktop action' }
}
`;

async function windows(userId, args = {}) {
  const action = String(args.action || "status").toLowerCase();
  const allowed = ["status", "network", "screenshot", "open_url", "click", "type", "key", "launch", "install", "install_file", "download", "search_apps", "apps", "processes"];
  if (!allowed.includes(action)) return `unknown Windows action. use ${allowed.join(", ")}`;
  const { dir } = workspace(userId);
  const file = path.join(dir, safeName(args.filename, action === "download" ? "installer.exe" : `windows-${Date.now()}.png`));
  const env = { ...process.env, MILLS_DEVICE_ACTION: action, MILLS_DEVICE_FILE: file };
  if (action === "open_url" || action === "download") {
    let url;
    try { url = new URL(String(args.url || "")); } catch { return "error: provide a valid website URL"; }
    if (!["http:", "https:"].includes(url.protocol)) return "error: website URL must use HTTP or HTTPS";
    env.MILLS_DEVICE_URL = url.href;
  }
  if (action === "click") { env.MILLS_DEVICE_X = number(args.x, "x"); env.MILLS_DEVICE_Y = number(args.y, "y"); }
  if (action === "type") env.MILLS_DEVICE_TEXT = String(args.text || "").slice(0, 1500);
  if (action === "key") env.MILLS_DEVICE_KEY = String(args.key || "");
  if (action === "launch") env.MILLS_DEVICE_TARGET = String(args.app || args.executable || (["windows", "pc", "android", "auto"].includes(String(args.target || "").toLowerCase()) ? "" : args.target) || "");
  if (action === "install") env.MILLS_DEVICE_TARGET = String(args.package || args.id || "");
  if (action === "install_file") env.MILLS_DEVICE_TARGET = localFile(userId, args.file || args.path, [".exe",".msi",".msix",".appx"].includes(path.extname(String(args.file || args.path || "")).toLowerCase()) ? path.extname(String(args.file || args.path || "")).toLowerCase() : null);

  if (action === "search_apps") env.MILLS_DEVICE_QUERY = String(args.query || "").slice(0, 120);
  if (action === "download") env.MILLS_DEVICE_PUBLISHER_DOMAIN = String(args.publisher_domain || "");
  const result = await new Promise((resolve) => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PS], {
    env, windowsHide: true, timeout: ["install","install_file"].includes(action) ? 300000 : action === "download" ? 180000 : action === "open_url" ? 90000 : TIMEOUT, maxBuffer: 12 * 1024 * 1024, encoding: "utf8",
  }, (err, stdout, stderr) => {
    const out = [stdout, stderr].filter(Boolean).join("\n").trim();
    if (err) return resolve(`error: ${err.message}${out ? `\n${out}` : ""}`);
    resolve(out || "(command completed with no output)");
  }));
  if (["screenshot", "open_url"].includes(action) && fs.existsSync(file)) {
    if (args.chat_id) {
      const delivery = await sendTelegramPhoto(file, { ...args, target: "windows" });
      return String(result) + "\n" + delivery;
    }
    return String(result) + "\nWindows desktop screenshot saved: " + path.relative(config.userWorkspace(userId), file);
  }
  return result;
}

async function remoteDeviceTask(userId, target, args = {}) {
  const base = String(process.env.MCP_URL || "").replace(/\/+$/, "");
  const token = String(process.env.MCP_TOKEN || "");
  if (!base || !token) return "error: the remote device worker queue is not configured";
  const identity = String(userId || "");
  const chatMatch = identity.match(/:chat:(.+)$/);
  const botMatch = identity.match(/:tg:(mills|favour)(?::chat:|$)/i);
  const chatId = chatMatch ? chatMatch[1] : "";
  const botName = botMatch ? botMatch[1].toLowerCase() : "mills";
  if (String(args.action || "").toLowerCase() === "screenshot" && !chatId) {
    return "error: screenshot delivery needs an active Telegram chat";
  }
  const payloadArgs = { ...args, target, bot_name: botName, ...(chatId ? { chat_id: chatId } : {}) };
  if (String(args.action || "").toLowerCase() === "launch" && args.target && !["android", "windows", "pc", "auto"].includes(String(args.target).toLowerCase())) payloadArgs.app = args.app || args.executable || args.target;
  const payload = { target, args: payloadArgs };
  const taskText = "DEVICE_TASK_JSON:" + JSON.stringify(payload);
  async function call(name, argumentsValue) {
    const response = await fetch(base + "/mcp", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: require("crypto").randomUUID(), method: "tools/call", params: { name, arguments: argumentsValue } }),
      signal: AbortSignal.timeout(20000)
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.error) throw new Error(body.error?.message || "MCP queue returned HTTP " + response.status);
    const result = body.result || {};
    if (result.isError) throw new Error(result.content?.[0]?.text || "MCP device task request failed");
    const raw = result.content?.[0]?.text;
    if (typeof raw !== "string") throw new Error("MCP queue returned an invalid task response");
    return JSON.parse(raw);
  }
  try {
    const submitted = await call("submit_task", { task: taskText, assigned_worker: target, agent: botName });
    const taskId = submitted.id;
    if (!taskId) return "error: remote device worker did not return a task ID";
    const remoteAction = String(args.action || "").toLowerCase();
    const waitMs = ["install", "install_file"].includes(remoteAction) ? 360000 : remoteAction === "download" ? 240000 : 120000;
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      const state = await call("get_task", { id: taskId });
      if (state.status === "completed") return String(state.result || "Device action completed.");
      if (state.status === "failed") return "error: device worker failed: " + String(state.error || "unknown error");
    }
    return "Device worker is still processing task " + taskId + ". The task remains queued/running and can be checked without repeating it.";
  } catch (error) {
    return "error: remote " + target + " worker request failed: " + String(error.message || error);
  }
}

async function device(userId, args = {}) {
  const requested = String(args.target || process.env.MILLS_DEVICE_TARGET || "auto").toLowerCase();
  const target = requested === "pc" ? "windows" : requested === "auto" ? (process.platform === "win32" ? "windows" : "android") : requested;
  if (!["android", "windows"].includes(target)) return "target must be android or windows";
  if (String(process.env.MILLS_ROLE || "controller").toLowerCase() === "controller") {
    return remoteDeviceTask(userId, target, args);
  }
  if (target === "android") return android(userId, args);
  return windows(userId, args);
}

module.exports = { device, android, windows };