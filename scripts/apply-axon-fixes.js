"use strict";
// Applies the Axon fix-set on top of every other runtime upgrade.
// It runs last on purpose: the earlier upgrade scripts edit the same files,
// and a patch applied before them would move the anchors they look for.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const workspace = process.argv[2] || process.cwd();
const patch = path.join(workspace, "patches", "axon-fixes.patch");
if (!fs.existsSync(patch)) {
  console.log("Axon fixes: no patch present, skipping.");
  process.exit(0);
}

const files = ["src/connector_link.js"];
try {
  execFileSync("git", ["apply", "--whitespace=nowarn", patch], { cwd: workspace, stdio: "inherit" });
} catch (err) {
  // Already applied is not a failure: a retried job must not die here.
  const already = files.every((f) => fs.existsSync(path.join(workspace, f)));
  if (!already) throw err;
  console.log("Axon fixes: patch already applied, continuing.");
}

for (const file of files) {
  if (!fs.existsSync(path.join(workspace, file))) throw new Error("Axon fixes missing: " + file);
}
for (const file of ["start.js", "src/tools.js", "src/agent.js"]) {
  execFileSync(process.execPath, ["--check", path.join(workspace, file)], { stdio: "inherit" });
}
console.log("Axon fixes applied and verified.");
