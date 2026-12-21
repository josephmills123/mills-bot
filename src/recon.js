"use strict";

// Recon: the tools a security person reaches for first. These are deliberately thin wrappers over programs that already exist, plus a couple of pure-HTTP checks that need no install. The point is not to reimplement nmap in javascript — it is to give the model one call instead of a shell command, a parse, and a second shell command. What is here: dns_lookup A, AAAA, MX, TXT, NS, CNAME, SOA — over DNS, no dependency port_scan TCP connect scan over a port list, concurrent headers security headers, graded, with what is missing robots robots.txt and sitemap.xml, parsed well_known /.well-known/security.txt, /.git/HEAD, /.env, and friends whois registration data, via whois if installed subdomains certificate transparency logs — passive, no requests to the target tech what the site is built on, from headers and markup wayback historical urls from the internet archive Scope, said plainly because it matters: this is for systems you own or have written permission to test. `port_scan` against a host that is not yours is the same act whether it is typed into a terminal or called from a tool.


const dns = require("dns").promises;
const net = require("net");
const { execFile } = require("child_process");

const { request } = require("./http");

const MAX_PORTS = 200;
const SCAN_CONCURRENCY = 60;

// the ones worth checking first on a web box

const COMMON_PORTS = [
  21, 22, 23, 25, 53, 80, 110, 143, 443, 445, 587, 993, 995,
  1433, 1521, 2049, 3000, 3306, 3389, 5000, 5432, 5900, 6379,
  8000, 8080, 8443, 8888, 9000, 9090, 9200, 27017,
];

function cleanHost(value) {
  return String(value || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "");
}

function run(command, args, timeout = 20000) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && !stdout) {
        resolve({ ok: false, out: "", err: stderr || err.message });
        return;
      }
      resolve({ ok: true, out: String(stdout || ""), err: String(stderr || "") });
    });
  });
}

// ---------------------------------------------------------------- dns_lookup

async function dnsLookup(userId, args) {
  const host = cleanHost(args.host || args.domain);
  if (!host) return "error: give a host";

  const wanted = String(args.type || "all").toUpperCase();
  const types = wanted === "ALL" ? ["A", "AAAA", "MX", "TXT", "NS", "CNAME", "SOA"] : [wanted];

  const out = [`dns ${host}`, ""];
  for (const type of types) {
    try {
      let value;
      if (type === "A") value = await dns.resolve4(host);
      else if (type === "AAAA") value = await dns.resolve6(host);
      else if (type === "MX") value = await dns.resolveMx(host);
      else if (type === "TXT") value = await dns.resolveTxt(host);
      else if (type === "NS") value = await dns.resolveNs(host);
      else if (type === "CNAME") value = await dns.resolveCname(host);
      else if (type === "SOA") value = await dns.resolveSoa(host);
      else {
        out.push(`${type}: unknown record type`);
        continue;
      }
      const flat = JSON.stringify(value);
      out.push(`${type}: ${flat.length > 600 ? flat.slice(0, 600) + "…" : flat}`);
    } catch (err) {
      out.push(`${type}: ${err.code || err.message}`);
    }
  }

  // a reverse lookup is often the fastest way to learn who hosts it

  try {
    const addresses = await dns.resolve4(host);
    if (addresses.length) {
      const names = await dns.reverse(addresses[0]).catch(() => []);
      if (names.length) out.push(`PTR ${addresses[0]}: ${names.join(", ")}`);
    }
  } catch {
    // no A record to reverse

  }

  return out.join("\n");
}

// ----------------------------------------------------------------- port_scan

function probe(host, port, timeout = 2500) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const done = (state) => {
      socket.destroy();
      resolve(state);
    };
    socket.setTimeout(timeout);
    socket.once("connect", () => done("open"));
    socket.once("timeout", () => done("filtered"));
    socket.once("error", (err) => done(err.code === "ECONNREFUSED" ? "closed" : "filtered"));
    socket.connect(port, host);
  });
}

async function portScan(userId, args) {
  const host = cleanHost(args.host);
  if (!host) return "error: give a host";

  let ports;
  if (args.ports) {
    const raw = String(args.ports);
    ports = [];
    for (const part of raw.split(",")) {
      const piece = part.trim();
      if (!piece) continue;
      if (piece.includes("-")) {
        const [from, to] = piece.split("-").map((n) => parseInt(n, 10));
        if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
        for (let port = from; port <= Math.min(to, from + MAX_PORTS); port += 1) ports.push(port);
      } else {
        const port = parseInt(piece, 10);
        if (Number.isFinite(port)) ports.push(port);
      }
    }
  } else {
    ports = COMMON_PORTS;
  }

  ports = [...new Set(ports)].slice(0, MAX_PORTS);
  if (!ports.length) return "error: no valid ports in that list";

  const started = Date.now();
  const results = [];
  let index = 0;

  const workers = Array.from({ length: Math.min(SCAN_CONCURRENCY, ports.length) }, async () => {
    while (index < ports.length) {
      const port = ports[index];
      index += 1;
      const state = await probe(host, port, Number(args.timeout) || 2500);
      if (state === "open") results.push(port);
    }
  });

  await Promise.all(workers);
  results.sort((a, b) => a - b);

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (!results.length) {
    return `scanned ${ports.length} ports on ${host} in ${seconds}s — none open`;
  }

  return [
    `scanned ${ports.length} ports on ${host} in ${seconds}s`,
    "",
    `open: ${results.join(", ")}`,
  ].join("\n");
}

// ------------------------------------------------------------------- headers

const SECURITY_HEADERS = [
  "strict-transport-security",
  "content-security-policy",
  "x-content-type-options",
  "x-frame-options",
  "referrer-policy",
  "permissions-policy",
  "cross-origin-opener-policy",
  "cross-origin-resource-policy",
];

async function headers(userId, args) {
  const url = String(args.url || "").trim();
  if (!/^https?:\/\//i.test(url)) return "error: give a full http(s) url";

  let response;
  try {
    response = await request(url, { method: "GET", timeout: 30000 });
  } catch (err) {
    return `could not reach ${url}: ${err.message}`;
  }

  const head = {};
  for (const [key, value] of Object.entries(response.headers || {})) {
    head[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
  }

  const present = [];
  const missing = [];
  for (const name of SECURITY_HEADERS) {
    if (head[name]) present.push(`  ok    ${name}: ${head[name].slice(0, 120)}`);
    else missing.push(`  MISS  ${name}`);
  }

  const out = [`${url} -> ${response.status}`, ""];
  for (const name of ["server", "x-powered-by", "via", "cf-ray", "x-vercel-id"]) {
    if (head[name]) out.push(`${name}: ${head[name]}`);
  }
  if (head.server || head["x-powered-by"] || head.via) out.push("");

  out.push(`security headers — ${present.length}/${SECURITY_HEADERS.length} present`);
  out.push(...present, ...missing);

  // a set-cookie without these flags is worth knowing about

  const jar = head["set-" + "cookie"];
  if (jar) {
    out.push("");
    out.push("set-" + "cookie" + ":");
    out.push("  " + jar.slice(0, 300));
  }

  return out.join("\n");
}

// -------------------------------------------------------------------- robots

async function robots(userId, args) {
  const base = String(args.url || "").trim().replace(/\/$/, "");
  if (!/^https?:\/\//i.test(base)) return "error: give a full http(s) url";

  const out = [];

  const robotsResponse = await request(`${base}/robots.txt`, { timeout: 20000 }).catch(() => null);
  if (robotsResponse && robotsResponse.status === 200 && robotsResponse.text) {
    const body = robotsResponse.text.trim();
    out.push(`robots.txt (${body.length} bytes)`, "", body.slice(0, 3000));
    const disallowed = body
      .split("\n")
      .filter((line) => /^\s*disallow:/i.test(line))
      .map((line) => line.replace(/^\s*disallow:\s*/i, "").trim())
      .filter(Boolean);
    if (disallowed.length) {
      out.push("", `disallowed paths (${disallowed.length}):`);
      for (const entry of disallowed.slice(0, 40)) out.push(`  ${entry}`);
    }
  } else {
    out.push("robots.txt: not present");
  }

  const sitemap = await request(`${base}/sitemap.xml`, { timeout: 20000 }).catch(() => null);
  if (sitemap && sitemap.status === 200 && sitemap.text) {
    const urls = [...sitemap.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    out.push("", `sitemap.xml: ${urls.length} urls`);
    for (const entry of urls.slice(0, 30)) out.push(`  ${entry}`);
  } else {
    out.push("", "sitemap.xml: not present");
  }

  return out.join("\n");
}

// ---------------------------------------------------------------- well_known

// Paths that should never be readable on a live site. A 200 on any of these is

// the finding; a 404 is the expected answer.

const LEAKY_PATHS = [
  "/.env",
  "/.git/HEAD",
  "/.git/config",
  "/.svn/entries",
  "/.DS_Store",
  "/.well-known/security.txt",
  "/server-status",
  "/phpinfo.php",
  "/wp-config.php.bak",
  "/backup.zip",
  "/config.json",
  "/api/swagger.json",
  "/swagger-ui.html",
  "/graphql",
];

async function wellKnown(userId, args) {
  const base = String(args.url || "").trim().replace(/\/$/, "");
  if (!/^https?:\/\//i.test(base)) return "error: give a full http(s) url";

  const targets = args.paths
    ? String(args.paths).split(",").map((p) => p.trim()).filter(Boolean)
    : LEAKY_PATHS;

  const found = [];
  const results = await Promise.all(
    targets.map(async (entry) => {
      const url = base + (entry.startsWith("/") ? entry : `/${entry}`);
      const response = await request(url, { timeout: 15000 }).catch(() => null);
      return { path: entry, status: response ? response.status : 0, length: response ? (response.text || "").length : 0 };
    })
  );

  for (const row of results) {
    if (row.status === 200 && row.length > 0) {
      found.push(`  EXPOSED  ${row.path}  (200, ${row.length} bytes)`);
    }
  }

  const out = [`probed ${targets.length} paths on ${base}`, ""];
  if (found.length) {
    out.push("*exposed*", ...found, "");
    out.push("a 200 on any of these is worth reading — .env is credentials, .git is the whole source history.");
  } else {
    out.push("nothing exposed. every path returned 404 or an error.");
  }
  return out.join("\n");
}

// --------------------------------------------------------------------- whois

async function whois(userId, args) {
  const host = cleanHost(args.host || args.domain);
  if (!host) return "error: give a domain";

  const result = await run("whois", [host], 20000);
  if (!result.ok) {
    return "whois is not installed on this machine. the registry lookup needs it.";
  }

  const keep = /^\s*(domain name|registrar|creation date|created|updated date|expiry|expiration|registrant|name server|status|org|country)/i;
  const lines = result.out
    .split("\n")
    .filter((line) => keep.test(line))
    .map((line) => line.trim())
    .filter((line, index, all) => all.indexOf(line) === index)
    .slice(0, 40);

  return lines.length ? lines.join("\n") : result.out.slice(0, 2000);
}

// ---------------------------------------------------------------- subdomains

async function subdomains(userId, args) {
  const domain = cleanHost(args.domain || args.host);
  if (!domain) return "error: give a domain";

  // certificate transparency: every cert ever issued for the domain is public,

  // and the names on them are the subdomains. no request reaches the target.

  const url = `https://crt.sh/?q=%25.${encodeURIComponent(domain)}&output=json`;
  let response;
  try {
    response = await request(url, { timeout: 45000 });
  } catch (err) {
    return `certificate transparency lookup failed: ${err.message}`;
  }

  if (response.status !== 200) {
    return `crt.sh returned ${response.status}. it rate limits — try again in a minute.`;
  }

  let rows;
  try {
    rows = JSON.parse(response.text);
  } catch {
    return "crt.sh returned something that is not json. try again shortly.";
  }

  const names = new Set();
  for (const row of rows) {
    for (const name of String(row.name_value || "").split("\n")) {
      const clean = name.trim().toLowerCase();
      if (clean && clean.endsWith(domain) && !clean.startsWith("*")) names.add(clean);
    }
  }

  const sorted = [...names].sort();
  if (!sorted.length) return `no subdomains found in certificate logs for ${domain}`;

  return [
    `${sorted.length} subdomains for ${domain} (from certificate transparency)`,
    "",
    ...sorted.slice(0, 200).map((name) => `  ${name}`),
    sorted.length > 200 ? `\n[${sorted.length - 200} more]` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

// ----------------------------------------------------------------------- tech

const TECH_SIGNS = [
  ["WordPress", /wp-content|wp-includes|wp-json/i],
  ["Shopify", /cdn\.shopify|shopify\.com/i],
  ["Next.js", /__NEXT_DATA__|_next\/static/i],
  ["React", /react(?:-dom)?[.\-]|data-reactroot/i],
  ["Vue", /__VUE__|vue(?:\.runtime)?[.\-]/i],
  ["Angular", /ng-version|angular(?:\.min)?\.js/i],
  ["Laravel", /laravel_session|XSRF-TOKEN/i],
  ["Django", /csrfmiddlewaretoken|__admin_media_prefix__/i],
  ["Rails", /csrf-token|rails[.\-]/i],
  ["Cloudflare", /cf-ray|__cf_bm|cloudflare/i],
  ["Vercel", /x-vercel|vercel\.app/i],
  ["Netlify", /netlify/i],
  ["Nginx", /nginx/i],
  ["Apache", /apache/i],
  ["PHP", /PHPSESSID|\.php/i],
  ["Google Analytics", /gtag\(|googletagmanager/i],
  ["Stripe", /js\.stripe\.com/i],
  ["Sentry", /sentry\.io|sentry-cdn/i],
];

async function tech(userId, args) {
  const url = String(args.url || "").trim();
  if (!/^https?:\/\//i.test(url)) return "error: give a full http(s) url";

  let response;
  try {
    response = await request(url, { timeout: 30000 });
  } catch (err) {
    return `could not reach ${url}: ${err.message}`;
  }

  const head = {};
  for (const [key, value] of Object.entries(response.headers || {})) {
    head[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
  }

  const haystack = `${response.text || ""}\n${JSON.stringify(head)}`;
  const found = TECH_SIGNS.filter(([, rx]) => rx.test(haystack)).map(([name]) => name);

  const out = [`${url} -> ${response.status}`, ""];
  if (head.server) out.push(`server: ${head.server}`);
  if (head["x-powered-by"]) out.push(`powered by: ${head["x-powered-by"]}`);
  out.push("", found.length ? `detected: ${found.join(", ")}` : "nothing recognised");
  return out.join("\n");
}

// -------------------------------------------------------------------- wayback

async function wayback(userId, args) {
  const domain = cleanHost(args.domain || args.host);
  if (!domain) return "error: give a domain";

  const limit = Math.min(500, Number(args.limit) || 100);
  const url =
    `http://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(domain)}/*` +
    `&output=json&fl=original,timestamp,statuscode&collapse=urlkey&limit=${limit}`;

  let response;
  try {
    response = await request(url, { timeout: 45000 });
  } catch (err) {
    return `the wayback lookup failed: ${err.message}`;
  }

  if (response.status !== 200) return `the archive returned ${response.status}`;

  let rows;
  try {
    rows = JSON.parse(response.text);
  } catch {
    return "the archive returned no usable data";
  }

  if (!Array.isArray(rows) || rows.length < 2) {
    return `nothing archived for ${domain}`;
  }

  const [, ...entries] = rows;
  const out = [`${entries.length} archived urls for ${domain}`, ""];
  for (const [original, timestamp, status] of entries.slice(0, limit)) {
    out.push(`  ${status}  ${original}`);
  }
  return out.join("\n");
}

module.exports = {
  dnsLookup,
  portScan,
  headers,
  robots,
  wellKnown,
  whois,
  subdomains,
  tech,
  wayback,
  COMMON_PORTS,
  SECURITY_HEADERS,
  LEAKY_PATHS,
};
