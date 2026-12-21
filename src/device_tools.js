"use strict";

// On-demand device controls for GitHub-hosted Android emulators and Windows runners.
// Deliberately allow-listed: no arbitrary shell execution through this tool.
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const config = require("./config");

const TIMEOUT = 30000;
function run(file, args, timeout = TIMEOUT) {
  return new Promise((resolve) => execFile(file, args, { timeout, maxBuffer: 8 * 1024 * 1024, encoding: "utf8", windowsHide: true }, (err, stdout, stderr) => {
    const out = [stdout, stderr].filter(Boolean).join("\n").trim();
    resolve(err && !out ? `error: ${err.message}` : out || "(no output)");
  }));
}
function workspace(userId) {
  const base = config.userWorkspace(userId);
  const dir = path.join(base, "device");
  fs.mkdirSync(dir, { recursive: true });
  return { base, dir };
}
function safeName(value, fallback) {
  const s = String(value || fallback).replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80);
  return s || fallback;
}
function number(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 10000) throw new Error(`${name} must be a number from 0 to 10000`);
  return String(Math.round(n));
}

async function android(userId, a) {
  const action = String(a.action || "status").toLowerCase();
  const adb = process.env.ADB_PATH || "adb";
  const call = async (...args) => run(adb, args);
  const devices = await call("devices");
  if (/error:|not found|cannot/i.test(devices) || !/\tdevice\b/.test(devices)) return `Android emulator/device is not connected.\n${devices}`;
  const id = String(a.device || "emulator-5554");
  const cmd = async (...args) => call("-s", id, ...args);
  if (action === "status") {
    const [model, version, size, foreground] = await Promise.all([
      cmd("shell", "getprop", "ro.product.model"), cmd("shell", "getprop", "ro.build.version.release"),
      cmd("shell", "wm", "size"), cmd("shell", "dumpsys", "activity", "activities")
    ]);
    const top = String(foreground).match(/mResumedActivity[^\n]*/)?.[0] || "foreground app unavailable";
    return `Android ${String(model).trim()} / ${String(version).trim()}\n${String(size).trim()}\n${top}`;
  }
  if (action === "screenshot") {
    const { dir } = workspace(userId); const file = path.join(dir, safeName(a.filename, `android-${Date.now()}.png`));
    // execFile text output is unsuitable for binary; capture PNG bytes directly.
    const binary = await new Promise((resolve) => execFile(adb, ["-s", id, "exec-out", "screencap", "-p"], { encoding: "buffer", timeout: TIMEOUT, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => resolve(err ? `error: ${String(stderr || err.message)}` : stdout)));
    if (typeof binary === "string") return binary;
    fs.writeFileSync(file, binary);
    return `Android screenshot saved: ${path.relative(config.userWorkspace(userId), file)}`;
  }
  if (action === "tap") return cmd("shell", "input", "tap", number(a.x, "x"), number(a.y, "y"));
  if (action === "swipe") return cmd("shell", "input", "swipe", number(a.x1, "x1"), number(a.y1, "y1"), number(a.x2, "x2"), number(a.y2, "y2"), number(a.duration_ms || 350, "duration_ms"));
  if (action === "type") {
    const value = String(a.text || "");
    if (value.length > 2000) return "error: text is limited to 2000 characters";
    const encoded = value.replace(/%/g, "%25").replace(/ /g, "%s");
    return cmd("shell", "input", "text", encoded);
  }
  if (action === "key") {
    const keys = { enter: "66", back: "4", home: "3", recent: "187", menu: "82", volume_up: "24", volume_down: "25", power: "26", tab: "61", delete: "67" };
    const key = keys[String(a.key || "").toLowerCase()];
    if (!key) return `unsupported key. choose: ${Object.keys(keys).join(", ")}`;
    return cmd("shell", "input", "keyevent", key);
  }
  if (action === "launch") {
    const pkg = String(a.package || "").trim();
    if (!/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/.test(pkg)) return "error: provide an Android package name";
    return cmd("shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1");
  }
  if (action === "apps") return cmd("shell", "pm", "list", "packages", "-3");
  if (action === "back") return cmd("shell", "input", "keyevent", "4");
  if (action === "home") return cmd("shell", "input", "keyevent", "3");
  if (action === "notifications") return cmd("shell", "cmd", "statusbar", "expand-notifications");
  return "unknown Android action. use status, screenshot, tap, swipe, type, key, launch, apps, back, home, notifications";
}

const PS = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$action = $env:MILLS_DEVICE_ACTION
switch ($action) {
  'status' {
    $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $active = (Get-Process | Where-Object {$_.MainWindowHandle -ne 0} | Select-Object -First 15 ProcessName,Id,MainWindowTitle | ConvertTo-Json -Compress)
    Write-Output (("screen={0}x{1}" -f $screen.Width,$screen.Height) + [Environment]::NewLine + ("windows={0}" -f $active))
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
    Start-Process -FilePath $target; Write-Output 'launch requested'
  }
  'processes' { Get-Process | Where-Object {$_.MainWindowHandle -ne 0} | Select-Object ProcessName,Id,MainWindowTitle | Format-Table -AutoSize | Out-String }
  default { throw 'unknown Windows desktop action' }
}
`;

async function windows(userId, a) {
  const action = String(a.action || "status").toLowerCase();
  const allowed = ["status", "screenshot", "click", "type", "key", "launch", "processes"];
  if (!allowed.includes(action)) return `unknown Windows action. use ${allowed.join(", ")}`;
  const { dir } = workspace(userId);
  const file = path.join(dir, safeName(a.filename, `windows-${Date.now()}.png`));
  const env = { ...process.env, MILLS_DEVICE_ACTION: action, MILLS_DEVICE_FILE: file };
  if (action === "click") { env.MILLS_DEVICE_X = number(a.x, "x"); env.MILLS_DEVICE_Y = number(a.y, "y"); }
  if (action === "type") { env.MILLS_DEVICE_TEXT = String(a.text || "").slice(0, 1500); }
  if (action === "key") env.MILLS_DEVICE_KEY = String(a.key || "");
  if (action === "launch") env.MILLS_DEVICE_TARGET = String(a.target || "");
  const result = await new Promise((resolve) => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PS], { env, windowsHide: true, timeout: TIMEOUT, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" }, (err, stdout, stderr) => {
    const out = [stdout, stderr].filter(Boolean).join("\n").trim(); resolve(err && !out ? `error: ${err.message}` : out || "(no output)");
  }));
  if (action === "screenshot" && fs.existsSync(file)) return `Windows desktop screenshot saved: ${path.relative(config.userWorkspace(userId), file)}`;
  return result;
}

async function device(userId, args = {}) {
  const target = String(args.target || process.env.MILLS_DEVICE_TARGET || "auto").toLowerCase();
  if (target === "android") return android(userId, args);
  if (target === "windows" || target === "pc") return windows(userId, args);
  if (target === "auto") {
    if (process.platform === "win32") return windows(userId, args);
    return android(userId, args);
  }
  return "target must be android or windows";
}

module.exports = { device, android, windows };
