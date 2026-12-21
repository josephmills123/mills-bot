"use strict";

// Skills: procedures the agent can load on demand instead of re-deriving. The problem ----------- A model that figures out a forty-step workflow once will figure it out again next week, differently, and worse. Worse, it will spend the whole conversation doing it — the derivation is in the context, so every turn pays for it. A skill is that workflow written down: a markdown file with a name, a one-line description, and the steps. The model sees the list of names and descriptions, and loads the body only when one is relevant. So the cost is a line of prompt for each skill, and the payoff is a procedure that is right the second time. Where they live --------------- skills/<id>/skill.md a skill with bundled files next to it skills/<id>.md a single-file skill Both forms are read, because both are natural to write and there is no reason to make someone choose. What makes a good one --------------------- A description that says when to use it, not what it is about. "Solving a Cloudflare challenge from a real browser session" gets loaded; "web stuff" does not. The body should be the steps, including the parts that went wrong the first time, because those are the parts worth keeping.



const fs = require("fs");
const path = require("path");

const config = require("./config");

const SKILLS_DIR = path.join(config.ROOT, "skills");
const MAX_BODY = 24000;
const MAX_SKILLS = 200;

function ensure() {
  fs.mkdirSync(SKILLS_DIR, { recursive: true });
  return SKILLS_DIR;
}

// Parse the little frontmatter block at the top of a skill file.


function frontmatter(text) {
  const body = String(text || "");
  if (!body.startsWith("---")) return { meta: {}, body };

  const end = body.indexOf("\n---", 3);
  if (end === -1) return { meta: {}, body };

  const raw = body.slice(3, end).trim();
  const meta = {};
  for (const line of raw.split("\n")) {
    const cut = line.indexOf(":");
    if (cut < 1) continue;
    const key = line.slice(0, cut).trim().toLowerCase();
    const value = line.slice(cut + 1).trim().replace(/^["']|["']$/g, "");
    if (key) meta[key] = value;
  }

  return { meta, body: body.slice(end + 4).replace(/^\s*\n/, "") };
}

function titleFrom(body, fallback) {
  const match = String(body || "").match(/^#\s+(.+)$/m);
  return match ? match[1].trim() : fallback;
}

// Every skill, with its description and where its file is. Descriptions come from frontmatter, or from the first non-heading line of the body if there is none — a skill without a description is still better than no skill, it is just harder to find.

function list() {
  ensure();
  const out = [];

  for (const entry of fs.readdirSync(SKILLS_DIR)) {
    if (entry.startsWith(".")) continue;

    let id = null;
    let file = null;

    if (entry.endsWith(".md")) {
      id = entry.slice(0, -3);
      file = path.join(SKILLS_DIR, entry);
    } else {
      const candidate = path.join(SKILLS_DIR, entry, "skill.md");
      if (fs.existsSync(candidate)) {
        id = entry;
        file = candidate;
      }
    }
    if (!id || !file) continue;

    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }

    const { meta, body } = frontmatter(text);
    const firstLine = body
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith("#") && !line.startsWith("```"));

    out.push({
      id,
      name: meta.name || titleFrom(body, id),
      description: meta.description || firstLine || "(no description)",
      file,
      folder: path.dirname(file),
      size: text.length,
    });
  }

  return out.sort((a, b) => a.id.localeCompare(b.id)).slice(0, MAX_SKILLS);
}

// One skill's full text, by id.

function read(id) {
  const wanted = String(id || "").trim();
  if (!wanted) return null;

  // an id is a filename stem, so anything with a slash or dot-dot is not one


  if (wanted.includes("/") || wanted.includes("..")) return null;

  const single = path.join(SKILLS_DIR, `${wanted}.md`);
  const bundled = path.join(SKILLS_DIR, wanted, "skill.md");
  const file = fs.existsSync(single) ? single : fs.existsSync(bundled) ? bundled : null;
  if (!file) return null;

  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }

  const { meta, body } = frontmatter(text);
  const folder = path.dirname(file);

  // bundled files are listed so the model knows what is on disk next to it


  let siblings = [];
  try {
    siblings = fs
      .readdirSync(folder)
      .filter((name) => name !== "skill.md" && !name.startsWith("."))
      .slice(0, 40);
  } catch {
    siblings = [];
  }

  return {
    id: wanted,
    name: meta.name || titleFrom(body, wanted),
    description: meta.description || "",
    body: body.slice(0, MAX_BODY),
    truncated: body.length > MAX_BODY,
    file,
    folder,
    files: siblings,
  };
}

// Search by description and body. Word matching, like memory search, for the same reason: it never fails, it needs no dependency, and a few hundred short files do not justify embeddings. Ranked so a hit in the description counts double — that is the field written to say when a skill applies.


function search(query, limit = 10) {
  const words = String(query || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2);

  const skills = list();
  if (!words.length) return skills.slice(0, limit);

  const scored = [];
  for (const skill of skills) {
    let body = "";
    try {
      body = fs.readFileSync(skill.file, "utf8").toLowerCase();
    } catch {
      body = "";
    }

    const heading = `${skill.id} ${skill.name} ${skill.description}`.toLowerCase();
    let score = 0;
    for (const word of words) {
      if (heading.includes(word)) score += 2;
      else if (body.includes(word)) score += 1;
    }
    if (score) scored.push({ skill, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((row) => row.skill);
}

// Save one. `content` is the whole file, frontmatter included or not.


function save(id, content, description) {
  const clean = String(id || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!clean) return { ok: false, error: "a skill needs an id: letters, numbers, dashes" };

  ensure();
  const file = path.join(SKILLS_DIR, `${clean}.md`);

  let text = String(content || "").trim();
  if (!text) return { ok: false, error: "a skill needs a body" };

  // add frontmatter when it is missing, so the list has something to show


  if (!text.startsWith("---")) {
    const title = titleFrom(text, clean);
    const summary = description || title;
    text = `---\nname: ${title}\ndescription: ${summary}\n---\n\n${text}`;
  }

  fs.writeFileSync(file, `${text}\n`, "utf8");
  return { ok: true, id: clean, file };
}

function remove(id) {
  const clean = String(id || "").trim();
  if (!clean || clean.includes("/") || clean.includes("..")) {
    return { ok: false, error: "that is not a skill id" };
  }

  const single = path.join(SKILLS_DIR, `${clean}.md`);
  const folder = path.join(SKILLS_DIR, clean);

  let removed = false;
  try {
    if (fs.existsSync(single)) {
      fs.unlinkSync(single);
      removed = true;
    }
  } catch {
    // nothing


  }
  try {
    if (fs.existsSync(folder)) {
      fs.rmSync(folder, { recursive: true, force: true });
      removed = true;
    }
  } catch {
    // nothing


  }

  return removed ? { ok: true, id: clean } : { ok: false, error: `no skill called ${clean}` };
}

// The block that goes in the system prompt. Names and descriptions only — that is the whole design. A model that sees forty of these knows what it could load; putting forty bodies in the prompt would cost more than the skills are worth.


function promptBlock(limit = 60) {
  const skills = list();
  if (!skills.length) return "";

  const lines = skills
    .slice(0, limit)
    .map((skill) => `- ${skill.id}: ${skill.description}`);

  return (
    "\n\n## skills\n\n" +
    "Procedures you can load instead of working them out again. When one fits what " +
    "you are doing, load it with the `skill` tool before you start — it will be " +
    "faster and it will be right.\n\n" +
    lines.join("\n") +
    (skills.length > limit ? `\n\n[${skills.length - limit} more]` : "")
  );
}

module.exports = {
  list,
  read,
  search,
  save,
  remove,
  promptBlock,
  frontmatter,
  SKILLS_DIR,
};
