"use strict";

// Who a message belongs to, regardless of which app it arrived on. One person can reach this bot two ways: a WhatsApp number and a Telegram account. Those are two different ids, but they are one conversation. If the chat state were keyed on the raw id, the person would have two separate histories and two separate memories, and would notice immediately. So every incoming message is resolved to a single canonical id before it touches state. In single-tenant mode there is exactly one person, so every channel resolves to the same id and the conversation is genuinely shared.


const config = require("./config");

// Is this build serving one person?

function isSingleTenant() {
  return config.env("SINGLE_TENANT") === "1" || Boolean(config.env("OWNER_ID"));
}

// The one id everything collapses to in single-tenant mode.

function ownerId() {
  return config.env("OWNER_ID") || "owner";
}

// The canonical id for a message. `platform` is "whatsapp" or "telegram"; `rawId` is the number or the telegram user id. In single-tenant mode both return the same value, which is what makes the two apps share one conversation.

function resolve(platform, rawId) {
  if (isSingleTenant()) return ownerId();

  const id = String(rawId || "").replace(/[^\d]/g, "");
  if (!id) return null;
  // multi-user: keep the platform on the key so two people who happen to share

  // a number across apps never collide

  return `${platform}:${id}`;
}

// The platform part of a canonical id, when there is one.

function platformOf(userId) {
  const value = String(userId || "");
  const cut = value.indexOf(":");
  return cut === -1 ? "whatsapp" : value.slice(0, cut);
}

// The raw id part of a canonical id.

function rawOf(userId) {
  const value = String(userId || "");
  const cut = value.indexOf(":");
  return cut === -1 ? value : value.slice(cut + 1);
}

module.exports = { resolve, isSingleTenant, ownerId, platformOf, rawOf };
