"use strict";

const fs = require("fs");
const path = require("path");
const config = require("../src/config");
const tools = require("../src/tools");

function parseResult(value, label) {
  try { return typeof value === "string" ? JSON.parse(value) : value; }
  catch { throw new Error(label + " returned an unreadable browser response: " + String(value).slice(0, 1200)); }
}

async function run() {
  const user = "mills-browser-smoke";
  const workspace = config.userWorkspace(user);
  const reports = [];
  try {
    const baseline = parseResult(await tools.run(user, {
      name: "browser",
      arguments: { action: "goto", url: "https://example.com/", timeout: 60000, waitUntil: "domcontentloaded" }
    }), "Example Domain navigation");
    if (baseline.url !== "https://example.com/" || !/Example Domain/i.test(baseline.title || "") || Number(baseline.status) < 200 || Number(baseline.status) >= 400) {
      throw new Error("baseline page did not render correctly: " + JSON.stringify(baseline));
    }
    const content = parseResult(await tools.run(user, { name: "browser", arguments: { action: "content" } }), "page inspection");
    if (!/Example Domain/.test(String(content.html || ""))) throw new Error("browser content did not contain the expected rendered page text");
    const shot = parseResult(await tools.run(user, { name: "browser", arguments: { action: "screenshot", screenshot: "browser-smoke.png", fullPage: true } }), "browser screenshot");
    const screenshot = path.join(workspace, "browser-smoke.png");
    if (!fs.existsSync(screenshot) || fs.statSync(screenshot).size < 1000 || !shot.screenshot) throw new Error("browser screenshot was not saved as a real image");
    reports.push("EXAMPLE_DOMAIN_NAVIGATION=PASS", "BROWSER_CONTENT_INSPECTION=PASS", "BROWSER_SCREENSHOT=PASS bytes=" + fs.statSync(screenshot).size);

    const facebook = parseResult(await tools.run(user, {
      name: "browser",
      arguments: { action: "goto", url: "https://www.facebook.com/", timeout: 60000, waitUntil: "domcontentloaded" }
    }), "Facebook navigation");
    const host = (() => { try { return new URL(facebook.url).hostname.toLowerCase(); } catch { return ""; } })();
    if (!(host === "facebook.com" || host.endsWith(".facebook.com"))) throw new Error("Facebook navigation did not reach a Facebook page: " + JSON.stringify(facebook));
    const fbContent = parseResult(await tools.run(user, { name: "browser", arguments: { action: "content" } }), "Facebook page inspection");
    if (String(fbContent.html || "").replace(/<[^>]*>/g, " ").trim().length < 20) throw new Error("Facebook page returned no meaningful rendered content");
    const fbShot = parseResult(await tools.run(user, { name: "browser", arguments: { action: "screenshot", screenshot: "facebook-browser-smoke.png", fullPage: false } }), "Facebook screenshot");
    const fbFile = path.join(workspace, "facebook-browser-smoke.png");
    if (!fs.existsSync(fbFile) || fs.statSync(fbFile).size < 1000 || !fbShot.screenshot) throw new Error("Facebook screenshot was not saved");
    reports.push("FACEBOOK_NAVIGATION=PASS url=" + facebook.url + " title=" + String(facebook.title || "").slice(0, 120), "FACEBOOK_SCREENSHOT=PASS bytes=" + fs.statSync(fbFile).size);
    console.log(reports.join("\n"));
  } finally {
    await tools.run(user, { name: "browser", arguments: { action: "close" } });
  }
}

run().catch((error) => {
  console.error("BROWSER_SMOKE_FAILED: " + (error && error.stack || error));
  process.exitCode = 1;
});
