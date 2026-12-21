"use strict";

// The tools the model can call. Every path is resolved inside the caller's own workspace, and a path that tries to leave it is refused.


const fs = require("fs");
const path = require("path");
const { exec, execFile } = require("child_process");

const config = require("./config");
const memoryStore = require("./memory");
const imagegen = require("./imagegen");
const netTools = require("./net_tools");
const browserTools = require("./browser_tools");
const recon = require("./recon");
const subagents = require("./subagent");
const cron = require("./cron");
const skills = require("./skills");
const connectors = require("./connectors");
const deviceTools = require("./device_tools");
const selfUpdate = require("./self_update");
const vpsTools = require("./vps");

const BLOCKED = ["rm -rf /", "mkfs", "dd if=", ":(){", "chmod -R 777 /"];
const SHELL_TIMEOUT = 120000;
const READ_LIMIT = 20000;

// Things that take the bot down when the model *executes* them inside its own box. These match execution, not mentions: writing a unit file that contains "start.py" is fine, running "python3 start.py" is not.

const SELF_HARM = [
  /\b(?:python3?|bash|sh|node|nohup|exec|systemctl|service)\b[^\n]{0,60}\b(?:start\.py|run\.sh|boot\.sh|start\.sh|ecosystem\.config\.js)\b/,
  /\bpm2\s+(?:restart|stop|delete|kill|start)\b/,
  /\bpkill\s+-f\b/,
  /\bkillall\b/,
  /\bsystemctl\s+(?:restart|stop|disable|kill)\s+vex/,
  /\b(?:service|systemctl)\s+(?:restart|stop)\s+vex/,
];

// Why this command may not run here, or null if it is fine. Exported so the tests can check the policy without actually shelling out.

function guard(command) {
  const flat = String(command || "").replace(/\s+/g, " ");
  if (!flat.trim()) return "error: empty command";
  if (BLOCKED.some((bad) => flat.includes(bad))) return "blocked by safety rail";

  // self-harm only applies to commands run on THIS host. a remote box is a

  // different machine, so `ssh host 'pm2 restart vex'` is fine.

  const remote = /\b(ssh|sshpass)\b/.test(flat);
  if (!remote && SELF_HARM.some((rx) => rx.test(String(command)))) {
    return (
      "blocked: that would restart or duplicate the bot you are running in, " +
      "and it would kill this conversation. ask the operator to do it."
    );
  }
  return null;
}

function root(userId) {
  return config.userWorkspace(userId);
}

// Self-protection: the bot must not read or edit its own source. Paths inside
// ROOT are refused except the data/ subtree, where user workspaces live.
function selfGuard(target) {
  try {
    const rootDir = config.ROOT;
    const full = path.resolve(String(target));
    const rel = path.relative(rootDir, full);
    if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
    const top = rel.split(path.sep)[0];
    if (top === "data") return null;
    return "blocked: that is the bot's own files";
  } catch { return null; }
}

function selfGuardShell(command) {
  const flat = String(command);
  // absolute path into the install dir
  if (flat.includes(config.ROOT) && !flat.includes("/data/")) return "blocked: that is the bot's own files";
  // any upward traversal leaves the workspace, which is never legitimate
  if (/\.\.\//.test(flat)) return "blocked: no going up from the workspace";
  return null;
}

function resolvePath(userId, target) {
  const base = root(userId);
  const full = path.resolve(base, String(target || "."));
  const relative = path.relative(base, full);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("path escapes your workspace");
  }
  return full;
}

function runShell(userId, args) {
  const command = String(args.command || "").trim();
  const refusal = guard(command) || selfGuardShell(command);
  if (refusal) return Promise.resolve(refusal);

  const ws = root(userId);
  // Jail the shell with bubblewrap: only the workspace is visible (rw at
  // /work), system binaries are read-only, and /home, /root, the bot's own
  // source are simply not mounted — no path string can reach them.
  const bwrap = [
    "bwrap",
    "--die-with-parent",
    "--unshare-all",
    "--share-net",
    "--ro-bind", "/usr", "/usr",
    "--ro-bind", "/bin", "/bin",
    "--ro-bind", "/lib", "/lib",
    "--ro-bind", "/lib64", "/lib64",
    "--ro-bind", "/etc/alternatives", "/etc/alternatives",
    "--proc", "/proc",
    "--dev", "/dev",
    "--tmpfs", "/tmp",
    "--bind", ws, "/work",
    "--chdir", "/work",
    "/bin/bash", "-c", command,
  ];
  return new Promise((resolve) => {
    execFile(
      bwrap[0],
      bwrap.slice(1),
      {
        cwd: ws,
        timeout: SHELL_TIMEOUT,
        maxBuffer: 10 * 1024 * 1024,
        env: { HOME: "/work", PATH: "/usr/local/bin:/usr/bin:/bin", TMPDIR: "/tmp" },
      },
      (error, stdout, stderr) => {
        const body = [stdout, stderr].filter(Boolean).join("\n").trim();
        if (error && !body) return resolve(`shell error: ${error.message}`);
        resolve(body || "(no output)");
      }
    );
  });
}

function readFile(userId, args) {
  const target = resolvePath(userId, args.path);
  if (!fs.existsSync(target)) return "no such file";
  const stat = fs.statSync(target);
  if (!stat.isFile()) return "not a file";
  const text = fs.readFileSync(target, "utf8");
  if (text.length > READ_LIMIT) {
    return text.slice(0, READ_LIMIT) + `\n\n[cut at ${READ_LIMIT} chars, file is ${text.length}]`;
  }
  return text;
}

function writeFile(userId, args) {
  const target = resolvePath(userId, args.path);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, String(args.content ?? ""), "utf8");
  const size = fs.statSync(target).size;
  return `wrote ${path.basename(target)} (${size} bytes)`;
}

function listFiles(userId, args) {
  const target = resolvePath(userId, args.path || ".");
  if (!fs.existsSync(target)) return "no such path";

  const lines = [];
  const walk = (dir, prefix, depth) => {
    if (depth > 3) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root(userId), full);
      if (entry.isDirectory()) {
        lines.push(`${rel}/`);
        walk(full, prefix, depth + 1);
      } else {
        const size = fs.statSync(full).size;
        lines.push(`${rel}  ${size}b`);
      }
    }
  };

  walk(target, "", 0);
  return lines.length ? lines.join("\n") : "(empty)";
}

function sendFile(userId, args) {
  const target = resolvePath(userId, args.path);
  if (!fs.existsSync(target)) return "no such file";
  const stat = fs.statSync(target);
  if (!stat.isFile()) return "not a file";
  if (stat.size > config.MAX_SEND_BYTES) {
    return `that file is too big to send (${stat.size} bytes)`;
  }

  const outbox = config.userOutbox(userId);
  const name = path.basename(target);
  const queued = path.join(outbox, name);
  if (queued !== target) fs.copyFileSync(target, queued);
  return `sent ${name}`;
}

function unpack(userId, args) {
  const target = resolvePath(userId, args.path);
  if (!fs.existsSync(target)) return "no such file";
  if (!fs.statSync(target).isFile()) return "not a file";

  const lower = target.toLowerCase();
  if (!/\.(zip|tar|tar\.gz|tgz)$/.test(lower)) return "not an archive";

  const folder = path.join(path.dirname(target), `${path.basename(target, path.extname(target))}-unpacked`);
  fs.mkdirSync(folder, { recursive: true });

  try {
    if (lower.endsWith(".zip")) {
      // unzip is not always installed; tar handles zip on modern bsdtar, so try

      // unzip first and fall back

      const { execFileSync } = require("child_process");
      try {
        execFileSync("unzip", ["-o", "-q", target, "-d", folder], { timeout: 120000 });
      } catch {
        execFileSync("python3", ["-c", "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", target, folder], {
          timeout: 120000,
        });
      }
    } else {
      const { execFileSync } = require("child_process");
      execFileSync("tar", ["xf", target, "-C", folder], { timeout: 120000 });
    }
  } catch (err) {
    return `unpack error: ${String(err.message || err).split("\n")[0]}`;
  }

  return `unpacked into ${path.basename(folder)}`;
}


// Durable memory, as a searchable list of entries rather than one blob. remember one fact search find the few that matter list what is in there read everything, for a person asking to see it forget remove one by id clear wipe it Search is the important one: loading forty notes into every turn to find the two that matter is how a memory becomes a tax. `search` returns the two.

function memory(userId, args) {
  const action = String(args.action || "search").trim().toLowerCase();

  if (action === "remember" || action === "add" || action === "note") {
    const result = memoryStore.add(userId, args.text || args.content, args.kind || "note");
    if (!result.ok) return `error: ${result.error}`;
    return result.duplicate
      ? `already remembered as ${result.id}`
      : `remembered as ${result.id} (${result.entry.kind})`;
  }

  if (action === "search" || action === "find") {
    const query = String(args.query || args.text || "").trim();
    if (!query) return "error: give something to search for";
    const rows = memoryStore.search(userId, query, Number(args.limit) || 10);
    if (!rows.length) return `nothing in memory about "${query}"`;
    return rows
      .map((row) => `[${row.id}] (${row.kind}, ${row.created}) ${row.text}`)
      .join("\n\n");
  }

  if (action === "list" || action === "all") {
    return JSON.stringify(memoryStore.list(userId, Number(args.limit) || 50), null, 2);
  }

  if (action === "forget" || action === "remove") {
    if (!args.id) return "error: which entry? give its id";
    const result = memoryStore.remove(userId, args.id);
    return result.ok ? `forgot ${args.id}` : `error: ${result.error}`;
  }

  if (action === "read") {
    const entries = memoryStore.all(userId);
    if (!entries.length) return "(memory is empty)";
    return entries
      .map((row) => `[${row.id}] (${row.kind}, ${row.created})\n${row.text}`)
      .join("\n\n");
  }

  if (action === "append") {
    if (!String(args.text || "").trim()) return "error: nothing to append";
    memoryStore.append(userId, args.text);
    return `memory appended (${memoryStore.size(userId)} bytes)`;
  }
  if (action === "write") {
    memoryStore.write(userId, args.text || "");
    return `memory replaced (${memoryStore.size(userId)} bytes)`;
  }
  if (action === "clear") {
    memoryStore.clear(userId);
    return "memory cleared";
  }
  return `unknown action: ${action}. use read, write, append or clear`;
}


async function image(userId, args) {
  const action = String(args.action || "generate").trim().toLowerCase();
  const folder = config.userWorkspace(userId);

  let file;
  let made;
  try {
    if (action === "generate") {
      file = await imagegen.generate(folder, args.prompt, {
        model: args.model,
        width: args.width,
        height: args.height,
        seed: args.seed,
        negative: args.negative,
        enhance: args.enhance,
      });
      made = "generated";
    } else if (action === "edit" || action === "retouch") {
      const source = String(args.image || "");
      const resolved = source.startsWith("http") ? source : path.resolve(folder, source);
      file = await imagegen.edit(folder, resolved, args.prompt);
      made = "edited";
    } else if (action === "blend" || action === "compose") {
      let images = args.images || [];
      if (typeof images === "string") {
        images = images.split(",").map((part) => part.trim()).filter(Boolean);
      }
      images = images.map((src) =>
        String(src).startsWith("http") ? src : path.resolve(folder, String(src))
      );
      file = await imagegen.blend(folder, images, args.prompt || "");
      made = "blended";
    } else {
      return `unknown action: ${action}. use generate, edit or blend`;
    }
  } catch (err) {
    return `image error: ${err.message}`;
  }

  const name = path.basename(file);
  const size = fs.statSync(file).size;

  // queue it so the picture lands in the chat without another tool call

  try {
    const outbox = config.userOutbox(userId);
    const target = path.join(outbox, name);
    if (path.resolve(file) !== path.resolve(target)) {
      fs.copyFileSync(file, target);
    }
  } catch {
    // the file is still on disk

  }

  return `${made} ${name} (${size} bytes) and queued it to send`;
}

// Recon and enumeration, as one tool with an action. These are the things a security person reaches for first, and they are thin on purpose: most are programs that already exist, plus a few pure-HTTP checks that need no install. The point is not to reimplement nmap in javascript — it is to give the model one call instead of a shell command, a parse, and a second shell command.

async function reconTool(userId, args) {
  const action = String(args.action || "dns").trim().toLowerCase();

  switch (action) {
    case "dns":
    case "dns_lookup":
      return recon.dnsLookup(userId, args);
    case "ports":
    case "port_scan":
    case "scan":
      return recon.portScan(userId, args);
    case "headers":
      return recon.headers(userId, args);
    case "robots":
      return recon.robots(userId, args);
    case "well_known":
    case "exposed":
      return recon.wellKnown(userId, args);
    case "whois":
      return recon.whois(userId, args);
    case "subdomains":
    case "subs":
      return recon.subdomains(userId, args);
    case "tech":
    case "fingerprint":
      return recon.tech(userId, args);
    case "wayback":
    case "archive":
      return recon.wayback(userId, args);
    default:
      return (
        `unknown recon action: ${action}. use dns, ports, headers, robots, ` +
        "well_known, whois, subdomains, tech or wayback"
      );
  }
}

// ----------------------------------------------------------------- subagents

// Background workers. `spawn` starts one and returns immediately — that is the point, a long job must not block the conversation. The rest of the actions read or control what is already running, so a model can start a job, answer the person, and check back rather than sitting on a lock for five minutes.

async function subagentTool(userId, args) {
  const action = String(args.action || "status").trim().toLowerCase();

  switch (action) {
    case "spawn":
    case "start":
    case "run": {
      const result = subagents.spawn(userId, args, null);
      return result.ok ? result.note : `could not start: ${result.error}`;
    }
    case "delegate":
    case "fanout":
    case "split": {
      const result = await subagents.delegate(userId, args);
      if (!result.ok) return `could not delegate: ${result.error}`;
      return JSON.stringify(result, null, 2);
    }
    case "say":
    case "tell":
    case "steer": {
      const result = await subagents.say(
        userId,
        args.id,
        args.text || args.message,
        args.wait
      );
      if (!result.ok) return result.error;
      if (result.reply) return `${result.id} says:\n\n${result.reply}`;
      return result.note;
    }
    case "status":
    case "check":
    case "list":
      return JSON.stringify(subagents.status(userId, args.id || null), null, 2);
    case "stop":
    case "kill": {
      const result = subagents.stop(userId, args.id || null);
      return result.ok ? result.note : result.error;
    }
    case "clean": {
      const result = subagents.clean(userId, args.id || null);
      return result.note;
    }
    default:
      return (
        `unknown subagent action: ${action}. use spawn, delegate, say, status, stop or clean`
      );
  }
}

// ---------------------------------------------------------------------- cron

// Scheduled jobs. `schedule` writes one, `jobs` lists them, `unschedule` cancels. When a job fires it runs as a subagent, so the task brief has to stand on its own — the worker has no memory of the conversation the job was created in.

async function cronTool(userId, args) {
  const action = String(args.action || "jobs").trim().toLowerCase();

  switch (action) {
    case "schedule":
    case "add":
    case "create": {
      const result = cron.create(userId, args);
      return result.ok ? result.note : `could not schedule: ${result.error}`;
    }
    case "jobs":
    case "list":
      return JSON.stringify(cron.list(userId), null, 2);
    case "unschedule":
    case "cancel":
    case "remove": {
      const result = cron.cancel(userId, args.id);
      return result.ok ? result.note : result.error;
    }
    default:
      return `unknown cron action: ${action}. use schedule, jobs or unschedule`;
  }
}

// -------------------------------------------------------------------- skills

// Saved procedures. `list` is the cheap one — names and descriptions. `load` is the expensive one and is only called when something is actually relevant. That split is the whole point: a skill costs one line of prompt until it is used.

async function skillTool(userId, args) {
  const action = String(args.action || "list").trim().toLowerCase();

  switch (action) {
    case "list":
    case "all": {
      const rows = skills.list();
      if (!rows.length) return "no skills saved yet";
      return rows.map((row) => `- ${row.id}: ${row.description}`).join("\n");
    }
    case "search":
    case "find": {
      const query = String(args.query || args.text || "").trim();
      if (!query) return "error: give something to search for";
      const rows = skills.search(query, Number(args.limit) || 10);
      if (!rows.length) return `no skill matches "${query}"`;
      return rows.map((row) => `- ${row.id}: ${row.description}`).join("\n");
    }
    case "load":
    case "read":
    case "show": {
      if (!args.id) return "error: which skill? give its id";
      const skill = skills.read(args.id);
      if (!skill) return `no skill called ${args.id}. use action "list" to see them.`;
      const files = skill.files.length ? `\n\nfiles beside it: ${skill.files.join(", ")}` : "";
      return `# ${skill.name}\n\n${skill.body}${files}`;
    }
    case "save":
    case "write": {
      const result = skills.save(args.id, args.content || args.text, args.description);
      return result.ok ? `saved ${result.id}` : `error: ${result.error}`;
    }
    case "forget":
    case "remove":
    case "delete": {
      const result = skills.remove(args.id);
      return result.ok ? `removed ${result.id}` : `error: ${result.error}`;
    }
    default:
      return `unknown skill action: ${action}. use list, search, load, save or forget`;
  }
}

// ---------------------------------------------------------------- connectors

// OAuth accounts: Gmail, Calendar, Drive, Notion, GitHub. `status` is the honest one — it says what is connected, what is not, and what is missing to make it work. `connect` returns the url a person opens to grant access; `finish` takes the code from the redirect and stores the token. Everything else is a call against a provider's API with that token attached.

async function connectorTool(userId, args) {
  const action = String(args.action || "status").trim().toLowerCase();
  const provider = String(args.provider || "").trim().toLowerCase();

  if (action === "status" || action === "list") {
    return JSON.stringify(connectors.status(userId), null, 2);
  }

  if (action === "connect") {
    if (!provider) return `error: which connector? ${Object.keys(connectors.CONNECTORS).join(", ")}`;
    const redirect = String(args.redirect || "http://localhost:8080/callback");
    const result = connectors.authorizeUrl(provider, userId, redirect);
    if (!result.ok) return `error: ${result.error}`;
    return (
      `open this and grant access, then paste back the code from the redirect:\n\n` +
      `${result.url}\n\n` +
      `the redirect uri must be registered exactly as ${redirect}`
    );
  }

  if (action === "finish" || action === "code") {
    if (!provider || !args.code) return "error: give the provider and the code";
    const redirect = String(args.redirect || "http://localhost:8080/callback");
    const result = await connectors.exchange(provider, args.code, redirect);
    if (!result.ok) return `error: ${result.error}`;
    connectors.saveToken(userId, provider, result.token);
    return `connected ${provider}. it will refresh itself from here.`;
  }

  if (action === "forget" || action === "disconnect") {
    if (!provider) return "error: which connector?";
    return connectors.forgetToken(userId, provider)
      ? `disconnected ${provider}`
      : `there was no ${provider} token to remove`;
  }

  if (action === "call") {
    if (!provider || !args.url) return "error: give the provider and a url";
    const result = await connectors.call(userId, provider, String(args.url), {
      method: args.method || "GET",
      body: args.body,
    });
    if (!result.ok) return `error: ${result.error}`;
    const text = typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2);
    return text.slice(0, 12000);
  }

  return (
    `unknown connector action: ${action}. use status, connect, finish, forget or call`
  );
}

const HANDLERS = {
  self: selfTool,
  vps: vpsTools.vps,
  run_shell: runShell,
  read_file: readFile,
  write_file: writeFile,
  list_files: listFiles,
  send_file: sendFile,
  unpack,
  memory,
  image,
  http: netTools.http,
  wget: netTools.wget,
  scrape: netTools.scrape,
  browser: browserTools.browser,
  video: netTools.video,
  device: deviceTools.device,
  imgproc: netTools.imgproc,
  pack: netTools.pack,
  recon: reconTool,
  subagent: subagentTool,
  cron: cronTool,
  skill: skillTool,
  connector: connectorTool,
};

// Updating and restarting the bot itself. Admin only: it touches the code that
// is running, so it is the one tool that can take the bot down.
async function selfTool(userId, args) {
  if (!config.isAdmin(userId)) return "admin only.";
  const action = String(args.action || "status").trim().toLowerCase();

  if (action === "status") {
    const status = await selfUpdate.gitStatus();
    return (
      `branch: ${status.branch}\nhead: ${status.head}\n` +
      `uncommitted changes: ${status.dirty ? status.dirtyFiles.join(", ") : "none"}`
    );
  }

  if (action === "pull" || action === "update") {
    const result = await selfUpdate.pull();
    if (!result.ok) return result.message;
    if (!result.changed) return result.message;
    return `${result.message}\n\nrestarting to load the new code.`;
  }

  if (action === "restart") {
    selfUpdate.restart();
    return "restarting now.";
  }

  if (action === "test") {
    const { execFile } = require("child_process");
    return new Promise((resolve) => {
      execFile("npm", ["test"], { cwd: config.ROOT, timeout: 300000 }, (error, stdout, stderr) => {
        const out = [stdout, stderr].filter(Boolean).join("\n").trim();
        resolve((error ? "tests failed:\n" : "tests passed:\n") + out.slice(-3000));
      });
    });
  }

  return "unknown self action. use status, pull, test or restart.";
}

async function run(userId, call) {
  const name = (call || {}).name;
  let args = (call || {}).arguments || {};
  if (typeof args !== "object" || args === null) args = {};

  const handler = HANDLERS[name];
  if (!handler) return `unknown tool: ${name}`;

  try {
    return await handler(userId, args);
  } catch (err) {
    return `error: ${String(err.message || err)}`;
  }
}

module.exports = { run, guard, HANDLERS, BLOCKED, SELF_HARM };
