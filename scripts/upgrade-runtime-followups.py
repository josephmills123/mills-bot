"""Apply cross-platform shell, browser and deterministic device-task runtime fixes."""
from pathlib import Path
import json
import sys

root = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()


def patch_websocket_dependency():
    package_path = root / "package.json"
    lock_path = root / "package-lock.json"
    package = json.loads(package_path.read_text(encoding="utf-8"))
    lock = json.loads(lock_path.read_text(encoding="utf-8"))
    package.setdefault("dependencies", {})["ws"] = "^8.23.2"
    lock.setdefault("packages", {}).setdefault("", {}).setdefault("dependencies", {})["ws"] = "^8.23.2"
    if "node_modules/ws" not in lock.get("packages", {}):
        raise SystemExit("ws package is missing from package-lock; cannot enable Chrome DevTools WebSocket")
    package_path.write_text(json.dumps(package, indent=2) + "\n", encoding="utf-8")
    lock_path.write_text(json.dumps(lock, indent=2) + "\n", encoding="utf-8")


def replace_file(path, transform, label):
    target = root / path
    source = target.read_text(encoding="utf-8")
    updated = transform(source)
    if updated != source:
        target.write_text(updated, encoding="utf-8")


def patch_shell(source):
    start = source.index("function runShell(userId, args) {")
    end = source.index("\nfunction readFile", start)
    if "cross-platform isolated workspace shell" in source[start:end]:
        return source
    replacement = r'''function runShell(userId, args) {
  // cross-platform isolated workspace shell: bubblewrap on Linux, PowerShell on Windows.
  const command = String(args.command || "").trim();
  const refusal = guard(command) || selfGuardShell(command);
  if (refusal) return Promise.resolve(refusal);
  if (!command) return Promise.resolve("error: empty command");

  const ws = root(userId);
  const timeout = Math.min(Math.max(Number(args.timeout) || SHELL_TIMEOUT, 1000), SHELL_TIMEOUT);
  const maxBuffer = 10 * 1024 * 1024;

  // The Windows worker is the interactive desktop host. Run PowerShell in the
  // caller's workspace instead of invoking the Linux-only bubblewrap binary.
  if (process.platform === "win32") {
    const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    fs.mkdirSync(path.join(ws, ".tmp"), { recursive: true });
    const escaped = ws.replace(/'/g, "''");
    const script = "$ErrorActionPreference='Continue'; Set-Location -LiteralPath '" + escaped + "'; " + command;
    return new Promise((resolve) => execFile(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
      cwd: ws, timeout, maxBuffer, encoding: "utf8", windowsHide: true,
      env: { ...process.env, HOME: ws, USERPROFILE: ws, TEMP: path.join(ws, ".tmp"), TMP: path.join(ws, ".tmp") },
    }, (error, stdout, stderr) => {
      const body = [stdout, stderr].filter(Boolean).join("\n").trim();
      if (error) return resolve("shell error: " + error.message + (body ? "\n" + body : ""));
      resolve(body || "(no output)");
    }));
  }

  // Linux workers use bubblewrap. Only the per-user workspace is writable;
  // system binaries, certificates and toolchains are read-only. Never silently
  // fall back to an unrestricted host shell if the sandbox is unavailable.
  const bwrap = ["--die-with-parent", "--unshare-all", "--share-net"];
  for (const mount of ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc", "/opt"]) {
    try {
      if (!fs.existsSync(mount)) continue;
      bwrap.push("--ro-bind", fs.realpathSync(mount), mount);
    } catch { /* optional system mount */ }
  }
  const safePath = [...new Set((process.env.PATH || "").split(path.delimiter).filter(entry =>
    path.isAbsolute(entry) && (entry === "/usr" || entry.startsWith("/usr/") || entry === "/opt" || entry.startsWith("/opt/")) && fs.existsSync(entry)
  ))].join(":") || "/usr/local/bin:/usr/bin:/bin";
  bwrap.push(
    "--proc", "/proc",
    "--dev", "/dev",
    "--tmpfs", "/tmp",
    "--bind", ws, "/work",
    "--chdir", "/work",
    "--setenv", "HOME", "/work",
    "--setenv", "TMPDIR", "/tmp",
    "--setenv", "PATH", safePath,
    "--setenv", "LANG", "C.UTF-8",
    "/bin/bash", "-c", command
  );
  return new Promise((resolve) => execFile("bwrap", bwrap, {
    cwd: ws, timeout, maxBuffer, encoding: "utf8",
    env: { HOME: "/work", PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin", TMPDIR: "/tmp" },
  }, (error, stdout, stderr) => {
    const body = [stdout, stderr].filter(Boolean).join("\n").trim();
    if (error) return resolve("shell error: " + error.message + (body ? "\n" + body : ""));
    resolve(body || "(no output)");
  }));
}
'''
    return source[:start] + replacement + source[end:]


def patch_direct_device_route(source):
    marker = "        // A common device request should not depend on the LLM inventing a tool call."
    if "Complete common device navigation requests deterministically" in source:
        return source
    start = source.find(marker)
    if start < 0:
        raise SystemExit("direct device routing patch: source anchor missing")
    end_marker = "        const agent = new Agent(this.getAgentClient(botName), userId, {"
    end = source.find(end_marker, start)
    if end < 0:
        raise SystemExit("direct device routing patch: agent constructor anchor missing")
    replacement = r'''        // Complete common device navigation requests deterministically. The
        // device worker navigates, verifies the destination, captures the screen
        // and delivers the photo in one call. This prevents the local model from
        // stopping between opening Chrome and entering the requested website.
        const directScreenshot = /\b(?:screenshot|screen shot|screen capture)\b/i.test(messageText) &&
          /\b(?:send|take|get|show|capture|share)\b/i.test(messageText);
        const websiteMatch = messageText.match(/(?:https?:\/\/)?(?:www\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+(?:\/[^\s]*)?/i);
        const websiteIntent = /\b(?:open|visit|go to|navigate to|browse to)\b/i.test(messageText);
        if (directScreenshot || (websiteIntent && websiteMatch)) {
          const target = /\b(?:windows|pc|computer|laptop)\b/i.test(messageText) ? "windows" : "android";
          const url = (websiteIntent || (directScreenshot && websiteMatch)) && websiteMatch
            ? (/^https?:/i.test(websiteMatch[0]) ? websiteMatch[0] : "https://" + websiteMatch[0])
            : "";
          await telegram.sendText(chatId, url
            ? (target === "android"
              ? "Opening the requested website on Android, clearing first-run browser setup if needed, verifying the page and sending a screenshot."
              : "Opening the requested website on Windows, checking browser/network response and sending a desktop screenshot.")
            : "Capturing the " + target + " device screen and sending the image.");
          const deviceArgs = url
            ? { target, action: "open_url", url, filename: "website-task.png" }
            : { target, action: "screenshot", filename: "device-task.png" };
          const result = String(await require("./src/tools").run(userId, { name: "device", arguments: deviceArgs }) || "Device task submitted.");
          await telegram.sendText(chatId, result);
          return;
        }
'''
    return source[:start] + replacement + source[end:]


def patch_windows_self_guard(source):
    old = 'if (/\\.\\.\\//.test(flat)) return "blocked: no going up from the workspace";'
    new = 'if (/(?:^|[\\\\/])\\.\\.(?:[\\\\/]|$)/.test(flat)) return "blocked: no going up from the workspace";'
    if new in source:
        return source
    if old not in source:
        raise SystemExit("Windows path guard anchor missing")
    return source.replace(old, new, 1)


def patch_device_manual(source):
    old_android = "For website screenshots, call `device` with `target=android`, `action=open_url`, and the complete `url`. The tool must return `VERIFIED` before you describe the page as opened. If it returns an error or cannot verify the page, still capture a screenshot, inspect the visible blocker, and report the exact state; never claim success from the browser launch alone."
    new_android = "For website navigation, call `device` with `target=android`, `action=open_url`, and the complete `url`. This single action handles Chrome first-run account/sync setup without adding an account, reopens the requested URL, verifies the actual page, captures the screen, and sends the screenshot to the originating Telegram chat. Do not call screenshot separately unless another image is requested. If verification fails, inspect the attached screenshot and report the exact blocker; never claim success from a Chrome launch alone."
    old_windows = "For website screenshots, call `device` with `target=windows`, `action=open_url`, and the complete `url`; verify the browser actually displays the destination before reporting success. If verification fails, capture a screenshot and report the visible blocker."
    new_windows = "For website navigation, call `device` with `target=windows`, `action=open_url`, and the complete `url`. The action checks HTTP reachability and browser-window state, captures the desktop, and delivers the screenshot to Telegram. Report the HTTP/browser evidence accurately; do not claim the URL was visually verified unless the screenshot confirms it."
    if new_android in source and new_windows in source:
        return source
    if old_android not in source or old_windows not in source:
        raise SystemExit("device tool manual navigation instructions not found")
    return source.replace(old_android, new_android, 1).replace(old_windows, new_windows, 1)



def patch_favour_budget(source):
    if "client.maxTokens = 1200;" in source:
        return source
    if "client.maxTokens = 400;" not in source:
        raise SystemExit("Favour token budget anchor missing")
    return source.replace("client.maxTokens = 400;", "client.maxTokens = 1200;", 1)


def patch_windows_browser_session(source):
    old = "async function run(userId, command, options) {" + chr(10) + "  markUsed(userId);"
    new = "async function run(userId, command, options) {" + chr(10) + '  if (process.platform === "win32") throw Object.assign(new Error("Persistent browser daemon uses Unix sockets; use the one-shot browser runner on Windows."), { code: "ENOTSUP" });' + chr(10) + "  markUsed(userId);"
    if new in source:
        return source
    if old not in source:
        raise SystemExit("Windows browser daemon guard anchor missing")
    return source.replace(old, new, 1)


def patch_browser_libs(source):
    old = 'const LIBDIR = path.join(ROOT, ".libs", "usr", "lib", "aarch64-linux-gnu");'
    new = 'const LIBDIR = process.env.MILLS_BROWSER_LIBDIR && fs.existsSync(process.env.MILLS_BROWSER_LIBDIR) ? process.env.MILLS_BROWSER_LIBDIR : "";'
    if new in source:
        return source
    if old not in source:
        raise SystemExit("browser library path anchor missing")
    return source.replace(old, new, 1)


patch_websocket_dependency()
replace_file("src/tools.js", patch_shell, "cross-platform isolated workspace shell")
replace_file("start.js", patch_direct_device_route, "deterministic cross-agent website and screenshot execution")
replace_file("src/tools.js", patch_windows_self_guard, "Windows workspace traversal guard")
replace_file("start.js", patch_favour_budget, "Favour local model output budget")
replace_file("src/browser_tools.js", patch_browser_libs, "browser runtime library path")
replace_file("src/browser_session.js", patch_browser_libs, "browser daemon runtime library path")
replace_file("src/browser_session.js", patch_windows_browser_session, "Windows one-shot browser fallback")
replace_file("prompts/tool_manual.txt", patch_device_manual, "automatic website screenshot and onboarding instructions")

# Keep static tests aligned with the expanded local model budget and fast path.
test_path = root / "tests" / "run.js"
if test_path.exists():
    test = test_path.read_text(encoding="utf-8")
    test = test.replace('startSource.includes("client.maxTokens = 400;")', 'startSource.includes("client.maxTokens = 1200;")')
    test = test.replace('startConfigSource.includes("client.maxTokens = 400;")', 'startConfigSource.includes("client.maxTokens = 1200;")')
    test = test.replace('const deviceSource = fs.readFileSync(path.join(root, "src/device_tools.js"), "utf8");', 'const deviceSource = fs.readFileSync(path.join(root, "runtime-overrides/device_tools.js"), "utf8");')
    test = test.replace('if (!deviceSource.includes("uiautomator") || !deviceSource.includes("VERIFIED:") || !deviceSource.includes("Visible page text")) throw new Error("Android website navigation must verify rendered page content before reporting success");', 'if (!deviceSource.includes("chrome_devtools_remote") || !deviceSource.includes("VERIFIED:") || !deviceSource.includes("captureAndroidScreenshot")) throw new Error("Android website navigation must verify the actual Chrome tab and capture the resulting screen");')
    if 'Chrome first-run onboarding must be dismissed without adding an account' not in test:
        test += '\nif (!deviceSource.includes("onboardingButtons") || !deviceSource.includes("signin_fre_dismiss_button") || !deviceSource.includes("chromeFirstRun") || !deviceSource.includes("use without an? account") || !manual.includes("first-run account/sync setup")) throw new Error("Chrome first-run onboarding must be dismissed without adding an account");\n'
    if 'WebSocket package must be a direct dependency for Chrome DevTools on Node 20' not in test:
        test += chr(10) + 'const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));' + chr(10)
        test += 'if (!packageJson.dependencies || packageJson.dependencies.ws !== "^8.23.2") throw new Error("WebSocket package must be a direct dependency for Chrome DevTools on Node 20");' + chr(10)
    if 'Meta web sign-in interstitial must be dismissed without signing in' not in test:
        test += '\nif (!deviceSource.includes("evaluateChromePage") || !deviceSource.includes("Already logged in on another Meta app") || !deviceSource.includes("Dismissed the optional Meta app sign-in prompt")) throw new Error("Meta web sign-in interstitial must be dismissed without signing in");\n'
    test = test.replace('if (!startSource.includes("delivered to Telegram") || !startSource.includes("delivery was not confirmed")) throw new Error("Screenshot fast path must distinguish capture from verified Telegram delivery");', 'if (!startSource.includes("websiteIntent && websiteMatch") || !deviceSource.includes("sendTelegramPhoto") || !deviceSource.includes("captureAndroidScreenshot")) throw new Error("Website navigation must capture and deliver the device screenshot as one task");')
    if "Complete common device navigation requests deterministically" not in test:
        needle = 'if (!startSource.includes("huihui_ai/qwen3-vl-abliterated:4b-instruct") || !startSource.includes("fallbackClient")) throw new Error("Favour local brain or remote fallback missing");'
        if needle in test:
            test = test.replace(needle, needle + '\nif (!startSource.includes("Complete common device navigation requests deterministically") || !startSource.includes("websiteIntent && websiteMatch") || !startSource.includes("directScreenshot && websiteMatch")) throw new Error("direct website and screenshot navigation must not depend on local model tool chaining");', 1)
    if 'const shellSource = fs.readFileSync(path.join(root, "src/tools.js")' not in test:
        test += '\nconst shellSource = fs.readFileSync(path.join(root, "src/tools.js"), "utf8");\nif (!shellSource.includes("cross-platform isolated workspace shell") || !shellSource.includes("bubblewrap") || !shellSource.includes("win32")) throw new Error("Linux workspace sandbox and Windows shell execution must both be configured");\n'
    test_path.write_text(test, encoding="utf-8")

print("Applied cross-platform shell, browser runtime and deterministic device-navigation fixes.")
