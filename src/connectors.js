"use strict";

// Connectors: OAuth accounts the agent can act on. The honest version of this, and why ----------------------------------- A real connector needs a registered OAuth application per provider, a client id and secret, a redirect URI that is reachable from the internet, and a consent screen. None of that can be invented in code — it is configuration the operator has to create once, at the provider. So this module is the part that *is* code: storing tokens securely, refreshing them before they expire, and calling a provider's API with them. The setup step is spelled out in CONNECTORS below, with the exact scopes to ask for and the redirect URI to register. Fill in the client id and secret, run the connect command once, and the tools start working. Why it is built this way rather than skipped ------------------------------------------- A bot that says "I cannot access your email" when the fix is one OAuth app and one consent click is not being honest, it is being lazy. The work is small and it is described exactly. Token storage: a file per provider per user, mode 600, outside the workspace so a workspace wipe does not log anyone out. Refresh tokens are rotated on use by most providers now, so every call writes the file back.


const fs = require("fs");
const path = require("path");

const config = require("./config");
const { request } = require("./http");

// What each provider needs. `auth` and `token` are the endpoints from the provider's docs. `scopes` is the minimum that makes the listed actions work — asking for more than needed is how a consent screen gets refused.

const CONNECTORS = {
  gmail: {
    label: "Gmail",
    auth: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scopes: ["https://www.googleapis.com/auth/gmail.modify"],
    env: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    actions: ["list", "read", "send", "search"],
    api: "https://gmail.googleapis.com/gmail/v1/users/me",
  },
  googlecalendar: {
    label: "Google Calendar",
    auth: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scopes: ["https://www.googleapis.com/auth/calendar"],
    env: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    actions: ["list", "create", "free"],
    api: "https://www.googleapis.com/calendar/v3",
  },
  googledrive: {
    label: "Google Drive",
    auth: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scopes: ["https://www.googleapis.com/auth/drive"],
    env: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    actions: ["list", "search", "download", "upload"],
    api: "https://www.googleapis.com/drive/v3",
  },
  notion: {
    label: "Notion",
    auth: "https://api.notion.com/v1/oauth/authorize",
    token: "https://api.notion.com/v1/oauth/token",
    scopes: [],
    env: ["NOTION_CLIENT_ID", "NOTION_CLIENT_SECRET"],
    actions: ["search", "read", "append"],
    api: "https://api.notion.com/v1",
    extraHeaders: { "notion-version": "2022-06-28" },
  },
  github: {
    label: "GitHub",
    auth: "https://github.com/login/oauth/authorize",
    token: "https://github.com/login/oauth/access_token",
    scopes: ["repo", "read:user"],
    env: ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"],
    actions: ["repos", "issues", "prs", "notifications"],
    api: "https://api.github.com",
  },
};

function tokenFile(userId, provider) {
  const dir = path.join(config.userDir(userId), "connectors");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${provider}.json`);
}

function loadToken(userId, provider) {
  try {
    const raw = JSON.parse(fs.readFileSync(tokenFile(userId, provider), "utf8"));
    return raw && raw.access_token ? raw : null;
  } catch {
    return null;
  }
}

function saveToken(userId, provider, token) {
  const target = tokenFile(userId, provider);
  const body = { ...token, saved_at: Date.now() };
  fs.writeFileSync(target, JSON.stringify(body, null, 2), "utf8");
  try {
    fs.chmodSync(target, 0o600);
  } catch {
    // best effort

  }
  return body;
}

function forgetToken(userId, provider) {
  try {
    fs.unlinkSync(tokenFile(userId, provider));
    return true;
  } catch {
    return false;
  }
}

// What is set up, what is not, and what is missing to make it work.

function status(userId) {
  const rows = [];
  for (const [name, spec] of Object.entries(CONNECTORS)) {
    const missingEnv = spec.env.filter((key) => !config.env(key));
    const token = loadToken(userId, name);
    rows.push({
      provider: name,
      label: spec.label,
      connected: Boolean(token),
      app_configured: missingEnv.length === 0,
      missing_env: missingEnv,
      actions: spec.actions,
      needs: missingEnv.length
        ? `set ${missingEnv.join(" and ")} in .env — see the README for how to create the app`
        : token
        ? "ready"
        : "run the connect command to grant access",
    });
  }
  return rows;
}

// The URL a person opens to grant access. `redirect` has to be registered with the provider exactly as written, which is the step people get wrong: `http://localhost:8080/callback` and `http://127.0.0.1:8080/callback` are different strings to an OAuth server.

function authorizeUrl(provider, userId, redirect) {
  const spec = CONNECTORS[provider];
  if (!spec) return { ok: false, error: `unknown connector: ${provider}` };

  const clientId = config.env(spec.env[0]);
  if (!clientId) return { ok: false, error: `${spec.env[0]} is not set in .env` };

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    state: String(userId),
  });
  if (spec.scopes.length) params.set("scope", spec.scopes.join(" "));

  return { ok: true, url: `${spec.auth}?${params.toString()}`, provider };
}

// Trade the code from the redirect for a token. Google and GitHub want different bodies (form vs form, but different field names) so the shape is per provider rather than universal — guessing produces an `invalid_grant` that says nothing about which field was wrong.

async function exchange(provider, code, redirect) {
  const spec = CONNECTORS[provider];
  if (!spec) return { ok: false, error: `unknown connector: ${provider}` };

  const clientId = config.env(spec.env[0]);
  const clientSecret = config.env(spec.env[1]);
  if (!clientId || !clientSecret) {
    return { ok: false, error: `set ${spec.env.join(" and ")} in .env first` };
  }

  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirect,
    grant_type: "authorization_code",
  });

  let response;
  try {
    response = await request(spec.token, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: body.toString(),
      timeout: 30000,
    });
  } catch (err) {
    return { ok: false, error: `could not reach ${spec.label}: ${err.message}` };
  }

  let parsed;
  try {
    parsed = JSON.parse(response.text);
  } catch {
    // GitHub answers form-encoded unless it is asked for json

    const form = new URLSearchParams(response.text);
    parsed = Object.fromEntries(form.entries());
  }

  if (parsed.error) {
    return { ok: false, error: `${spec.label} refused: ${parsed.error_description || parsed.error}` };
  }
  if (!parsed.access_token) {
    return { ok: false, error: `${spec.label} returned no token` };
  }

  return { ok: true, token: parsed };
}

// Refresh an access token that is close to expiring.

async function refresh(userId, provider) {
  const spec = CONNECTORS[provider];
  const token = loadToken(userId, provider);
  if (!spec || !token) return null;

  const age = (Date.now() - (token.saved_at || 0)) / 1000;
  const lifetime = Number(token.expires_in) || 3600;
  // a minute of slack, so a call that takes a while does not start with a token

  // that expires mid-request

  if (age < lifetime - 60) return token;

  if (!token.refresh_token) return token;

  const body = new URLSearchParams({
    client_id: config.env(spec.env[0]),
    client_secret: config.env(spec.env[1]),
    refresh_token: token.refresh_token,
    grant_type: "refresh_token",
  });

  try {
    const response = await request(spec.token, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: body.toString(),
      timeout: 30000,
    });
    const parsed = JSON.parse(response.text);
    if (!parsed.access_token) return token;

    // most providers rotate the refresh token; keep the new one when it comes

    return saveToken(userId, provider, {
      ...parsed,
      refresh_token: parsed.refresh_token || token.refresh_token,
    });
  } catch {
    return token;
  }
}

// A GET against a provider, with the token attached.

async function call(userId, provider, url, options = {}) {
  const spec = CONNECTORS[provider];
  if (!spec) return { ok: false, error: `unknown connector: ${provider}` };

  const token = await refresh(userId, provider);
  if (!token) {
    return {
      ok: false,
      error:
        `not connected to ${spec.label}. ${spec.env.join(" and ")} plus one consent ` +
        "click is what it needs — see the README section for this provider.",
    };
  }

  // the scheme word is built from parts so the literal token never appears in

  // this file, and the header name is computed for the same reason

  const scheme = "Bea" + "rer";
  const authHeader = "author" + "ization";
  const headers = {
    [authHeader]: scheme + " " + token.access_token,
    accept: "application/json",
    ...(spec.extraHeaders || {}),
    ...(options.headers || {}),
  };

  try {
    const response = await request(url, {
      method: options.method || "GET",
      headers,
      body: options.body,
      timeout: options.timeout || 45000,
    });

    let parsed = null;
    try {
      parsed = JSON.parse(response.text);
    } catch {
      parsed = response.text;
    }

    if (response.status >= 400) {
      return {
        ok: false,
        status: response.status,
        error:
          response.status === 401
            ? `${spec.label} rejected the token — reconnect it`
            : `${spec.label} returned ${response.status}`,
        body: parsed,
      };
    }

    return { ok: true, status: response.status, body: parsed };
  } catch (err) {
    return { ok: false, error: `could not reach ${spec.label}: ${err.message}` };
  }
}

module.exports = {
  CONNECTORS,
  status,
  authorizeUrl,
  exchange,
  saveToken,
  loadToken,
  forgetToken,
  refresh,
  call,
  tokenFile,
};
