"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mills-telegram-access-"));
  process.env.VEX_DATA_DIR = dataDir;
  process.env.ADMIN_ID = "999999999";
  const access = require("../src/telegram_access");
  const source = fs.readFileSync(path.join(__dirname, "..", "start.js"), "utf8");
  try {
    assert.equal(access.isAllowed("123456789"), true, "access remains backward-compatible until an admin activates the allowlist");
    const added = access.add("123456789", "7d");
    assert.equal(added.id, "123456789");
    assert.equal(access.isAllowed("123456789"), true, "granted Telegram ID must be allowed");
    assert.equal(access.isAllowed("555555555"), false, "unknown Telegram IDs must be blocked after allowlist activation");
    assert.equal(access.isAllowed("999999999"), true, "administrator must never be locked out");
    assert.equal(access.isAdmin("123456789"), false, "ordinary users must not receive admin privileges");
    const delegated = access.addAdmin("222222222", "7d");
    assert.equal(delegated.id, "222222222");
    assert.equal(access.isAdmin("222222222"), true, "delegated Telegram admin must be recognised");
    assert.equal(access.isAllowed("222222222"), true, "delegated admin must also have bot access");
    assert.equal(access.listAdmins().length, 1);
    assert.equal(access.removeAdmin("222222222"), true);
    assert.equal(access.isAdmin("222222222"), false, "removed delegated admin must lose admin privileges");
    assert.equal(access.list().length, 1);
    assert.equal(access.remove("123456789"), true);
    assert.equal(access.isAllowed("123456789"), false, "removed Telegram ID must lose access");
    assert.equal(access.remove("123456789"), false);
    assert.throws(() => access.add("not-an-id", "7d"), /numeric user ID/);
    assert.throws(() => access.add("123456789", "tomorrow"), /Duration must be/);
    access.add("123456789", "forever");
    assert.equal(access.list()[0].expiresAt, null, "forever grants must not expire");
    assert.match(source, /handleTelegramAccessCommand/);
    assert.match(source, /telegramAccess\.isAllowed\(telegramUserId\)/);
    assert.match(source, /handleTelegramAccessCommand\(String\(message\.text/);
    assert.match(source, /Only the administrator can manage Telegram users/);
    assert.match(source, /addadmin/);
    assert.match(source, /removeadmin/);
    assert.match(source, /listadmins/);
    console.log("TELEGRAM_ACCESS_SMOKE_PASS: WhatsApp admin grants, Telegram numeric IDs, expiry, removal, list, and admin lockout protection.");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
})().catch(error => {
  console.error("TELEGRAM_ACCESS_SMOKE_FAIL:", error.stack || error.message);
  process.exitCode = 1;
});
