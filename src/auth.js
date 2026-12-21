"use strict";

// Credentials for the official DeepSeek API (https://platform.deepseek.com).
// Set DEEPSEEK_API_KEY. Optional: DEEPSEEK_MODEL (default deepseek-chat),
// DEEPSEEK_BASE_URL (default https://api.deepseek.com).

class Auth {
  constructor(source = process.env) {
    this.apiKey = (source.DEEPSEEK_API_KEY || "").trim();
    this.baseUrl = ((source.DEEPSEEK_BASE_URL || "https://api.deepseek.com").trim()).replace(/\/+$/, "");
    this.model = (source.DEEPSEEK_MODEL || "deepseek-chat").trim();
  }

  missing() {
    return this.apiKey ? [] : ["DEEPSEEK_API_KEY"];
  }

  get complete() {
    return this.missing().length === 0;
  }

  summary() {
    const k = this.apiKey;
    const masked = k.length > 10 ? `${k.slice(0, 4)}...${k.slice(-2)}` : k ? "(set)" : "(empty)";
    return `api key  ${masked}\nmodel    ${this.model}\nbase     ${this.baseUrl}`;
  }
}

function load() {
  const auth = new Auth();
  if (!auth.complete) {
    const error = new Error("missing credentials: " + auth.missing().join(", "));
    error.code = "NO_CREDENTIALS";
    throw error;
  }
  return auth;
}

module.exports = { Auth, load };
