"use strict";

// Unit-level checks for the turn-loop fixes that have no Telegram in them:
// stale images must not be attached to the model, and old tool output must be
// pruned instead of the turn being cut short.

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mills-unit-"));
process.env.VEX_DATA_DIR = tmp;

const config = require("../src/config");
const { imageRefsFrom, pruneOldToolResults } = require("../src/agent");
const models = require("../src/models");
const { Control } = require("../src/control");
const toolcalls = require("../src/toolcalls");
const tools = require("../src/tools");

(async () => {
  try {
    const userId = "unit-user";
    const workspace = config.userWorkspace(userId);

    // an image left over from an earlier run, and one written just now
    const stale = path.join(workspace, "old-shot.png");
    const fresh = path.join(workspace, "new-shot.png");
    fs.writeFileSync(stale, Buffer.from("old"));
    fs.writeFileSync(fresh, Buffer.from("new"));
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    fs.utimesSync(stale, hourAgo, hourAgo);

    const uploaded = [];
    const uploader = async (_client, file) => {
      uploaded.push(path.basename(file));
      return ["file-id-" + path.basename(file)];
    };
    const fakeClient = {};

    // a tool output that merely mentions both filenames (list_files, a log, ...)
    const seen = await imageRefsFrom(
      userId,
      "old-shot.png  120b\nnew-shot.png  90b",
      fakeClient,
      Date.now(),
      uploader
    );

    assert.deepStrictEqual(uploaded, ["new-shot.png"], "only the fresh image may be attached");
    assert.deepStrictEqual(seen.refs, ["file-id-new-shot.png"]);
    assert.deepStrictEqual(seen.blind, []);

    // a client that cannot carry images must not be told it got one
    uploaded.length = 0;
    const blind = await imageRefsFrom(
      userId,
      "new-shot.png",
      { supportsImages: false },
      Date.now(),
      uploader
    );
    assert.deepStrictEqual(blind.refs, [], "no image may be promised to a text-only client");
    assert.deepStrictEqual(blind.blind, ["new-shot.png"], "it should be reported as unviewable instead");

    // pruning: the newest results stay whole, older ones are shortened
    const big = (tag) => tag + "x".repeat(5000);
    const history = [];
    for (let i = 0; i < 12; i += 1) history.push({ role: "tool", content: big("r" + i) });
    pruneOldToolResults(history);
    const last = history[history.length - 1];
    const first = history[0];
    assert.ok(first.content.includes("trimmed to save context"), "oldest result should be pruned");
    assert.ok(first.content.length < 2000, "pruned result should be small");
    assert.strictEqual(last.content, big("r11"), "newest result must be untouched");

    // non-tool entries are never touched
    const mixed = [
      { role: "user", content: big("u") },
      ...Array.from({ length: 10 }, () => ({ role: "tool", content: big("t") })),
    ];
    pruneOldToolResults(mixed);
    assert.strictEqual(mixed[0].content, big("u"), "user messages must not be pruned");

    // model switching: the choice persists, and an unknown model is refused
    process.env.MILLS_MODELS = "deepseek-chat,deepseek-reasoner";
    const allowed = models.available();
    assert.deepStrictEqual(allowed, ["deepseek-chat", "deepseek-reasoner"]);
    assert.strictEqual(models.current(), "deepseek-chat");
    assert.strictEqual(models.set("deepseek-reasoner"), "deepseek-reasoner");
    assert.strictEqual(models.current(), "deepseek-reasoner", "the choice must survive a restart");
    assert.throws(() => models.set("gpt-5"), /unknown model/, "an unlisted model must be refused");

    // button taps: the admin's tap reaches the callback handler, and the tap is
    // always acknowledged (Telegram spins forever otherwise)
    process.env.ADMIN_ID = "12345";
    const control = new Control("test-token");
    const api = [];
    control.call = async (method, payload) => {
      api.push([method, payload]);
      return {};
    };
    let tapped = null;
    control.onCallback = (data, ctx) => {
      tapped = { data, ctx };
    };
    const tap = (userId, data) =>
      control.handle({
        callback_query: {
          id: "cb-" + data,
          from: { id: userId },
          data,
          message: { chat: { id: 999 }, message_id: 5 },
        },
      });

    await tap(12345, "model:deepseek-reasoner");
    assert.strictEqual(tapped.data, "model:deepseek-reasoner");
    assert.strictEqual(tapped.ctx.chatId, 999);
    assert.ok(api.some(([m]) => m === "answerCallbackQuery"), "the tap must be acknowledged");

    tapped = null;
    api.length = 0;
    await tap(999, "model:deepseek-reasoner");
    assert.strictEqual(tapped, null, "a stranger's tap must not run the action");

    // every registered tool must be parseable. This is the bug where `device`
    // was registered and documented but not in the parser's name list, so
    // every call to it was silently dropped.
    const unparseable = Object.keys(tools.HANDLERS).filter((name) => !toolcalls.TOOL_NAMES.includes(name));
    assert.deepStrictEqual(unparseable, [], "registered tools missing from the parser: " + unparseable.join(", "));

    console.log(
      "Unit tests passed: stale images are skipped, old tool output is pruned, the model choice persists, button taps are routed to admins only, and every registered tool is parseable."
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
