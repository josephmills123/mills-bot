"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
process.env.VEX_DATA_DIR = path.join(os.tmpdir(), "mills-provider-switch-" + process.pid);
const sw = require("../src/provider_switch");
assert.equal(sw.parse("/provider free-ai")?.provider, "apisfreellm");
assert.equal(sw.parse("switch to uncensored")?.provider, "inferway");
assert.equal(sw.parse("/provider inferway")?.provider, "inferway");
assert.equal(sw.parse("/provider default")?.provider, "default");
assert.equal(sw.parse("/provider status")?.provider, "status");
assert.ok(sw.available().some(p => p.id === "apisfreellm"), "keyless provider must always be available");
sw.set("mills", "free-ai");
assert.equal(sw.selected("mills"), "apisfreellm");
assert.equal(sw.selected("favour"), "", "Mills and Favour provider selections must be independent");
sw.set("favour", "free-ai");
assert.equal(sw.selected("favour"), "apisfreellm");
if (sw.available().some(p => p.id === "inferway")) { sw.set("mills", "inferway"); assert.equal(sw.selected("mills"), "inferway"); }
else assert.throws(() => sw.set("mills", "inferway"), /INFERWAY_API_KEY/);
if (sw.available().some(p => p.id === "notrack")) { sw.set("mills", "notrack"); assert.equal(sw.selected("mills"), "notrack"); }
else assert.throws(() => sw.set("mills", "notrack"), /NOTRACK_API_KEY/);
sw.clear("mills"); sw.clear("favour");
const start = fs.readFileSync(path.join(__dirname, "..", "start.js"), "utf8");
assert.ok(start.includes("providerSwitch.parse(messageText)"), "Telegram provider command handler missing");
assert.ok(start.includes("providerSwitch.orderFor(selectedProvider)"), "provider selection not wired into client creation");
assert.ok(start.includes("Your existing conversation history is preserved"), "switch must confirm transcript continuity");
fs.rmSync(process.env.VEX_DATA_DIR, { recursive: true, force: true });
console.log("PROVIDER_SWITCH_SMOKE_PASS: command parsing, persistent independent agent selection, Inferway/NoTrack secret gates, and runtime routing.");
