"""Switch the Linux shell executor to the provisioned Docker sandbox."""
from pathlib import Path
import sys

root = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()
tools_path = root / "src" / "tools.js"
source = tools_path.read_text(encoding="utf-8")
start = source.index("function runShell(userId, args) {")
end = source.index("\nfunction readFile", start)
replacement = r'''function runShell(userId, args) {
  // cross-platform isolated workspace shell: Docker container on Linux, PowerShell on Windows.
  const command = String(args.command || "").trim();
  const refusal = guard(command) || selfGuardShell(command);
  if (refusal) return Promise.resolve(refusal);
  if (!command) return Promise.resolve("error: empty command");

  const ws = root(userId);
  const timeout = Math.min(Math.max(Number(args.timeout) || SHELL_TIMEOUT, 1000), SHELL_TIMEOUT);
  const maxBuffer = 10 * 1024 * 1024;

  // Windows is the interactive desktop host. Keep PowerShell native so it can
  // control the desktop; its working directory is the per-user workspace.
  if (process.platform === "win32") {
    const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    fs.mkdirSync(path.join(ws, ".tmp"), { recursive: true });
    const escaped = ws.replace(/'/g, "''");
    const script = "$ErrorActionPreference='Continue'; Set-Location -LiteralPath '" + escaped + "'; " + command;
    return new Promise((resolve) => execFile(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
      cwd: ws, timeout, maxBuffer, encoding: "utf8", windowsHide: true,
      env: { ...process.env, HOME: ws, USERPROFILE: ws, TEMP: path.join(ws, ".tmp"), TMP: path.join(ws, ".tmp") },
    }, (error, stdout, stderr) => {
      const body = [stdout, stderr].filter(Boolean).join("\n").trim();
      if (error) return resolve("shell error: " + error.message + (body ? "\n" + body : ""));
      resolve(body || "(no output)");
    }));
  }

  // Linux commands run in a disposable, read-only-root Docker container. The
  // only host mount is this user's workspace. No Docker socket or host home is
  // exposed to the command; network access is enabled for research and builds.
  const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
  const gid = typeof process.getgid === "function" ? process.getgid() : 1000;
  const image = process.env.MILLS_SHELL_IMAGE || "mills-shell-sandbox:latest";
  const dockerArgs = [
    "run", "--rm",
    "--network", "bridge",
    "--init",
    "--security-opt", "no-new-privileges",
    "--cap-drop", "ALL",
    "--pids-limit", "256",
    "--memory", "2g",
    "--cpus", "2",
    "--read-only",
    "--tmpfs", "/tmp:rw,nosuid,nodev,size=1g",
    "--user", String(uid) + ":" + String(gid),
    "--volume", ws + ":/work:rw",
    "--workdir", "/work",
    "--env", "HOME=/work",
    "--env", "PATH=/work/.local/bin:/work/.npm-global/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    "--env", "NPM_CONFIG_PREFIX=/work/.npm-global",
    "--env", "TMPDIR=/tmp",
    image,
    "/bin/bash", "-lc", command
  ];
  return new Promise((resolve) => execFile("docker", dockerArgs, {
    cwd: ws, timeout, maxBuffer, encoding: "utf8",
    env: { HOME: ws, PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin", TMPDIR: ws },
  }, (error, stdout, stderr) => {
    const body = [stdout, stderr].filter(Boolean).join("\n").trim();
    if (error) return resolve("shell error: " + error.message + (body ? "\n" + body : ""));
    resolve(body || "(no output)");
  }));
}
'''
tools_path.write_text(source[:start] + replacement + source[end:], encoding="utf-8")

# Fail the deployment patch stage if the extracted runtime did not receive the Docker executor.
patched = tools_path.read_text(encoding="utf-8")
patched_start = patched.index("function runShell(userId, args) {")
patched_end = patched.index("\\nfunction readFile", patched_start)
patched_shell = patched[patched_start:patched_end]
if "dockerArgs" not in patched_shell or '"run"' not in patched_shell or "bwrap" in patched_shell:
    raise SystemExit("Docker shell patch verification failed: extracted runtime still has the old executor")
print("Verified extracted Linux shell executor uses Docker, not Bubblewrap.")

test_path = root / "tests" / "run.js"
if test_path.exists():
    test = test_path.read_text(encoding="utf-8")
    old_test = 'if (!shellSource.includes("cross-platform isolated workspace shell") || !shellSource.includes("bubblewrap") || !shellSource.includes("win32")) throw new Error("Linux workspace sandbox and Windows shell execution must both be configured");'
    new_test = 'if (!shellSource.includes("cross-platform isolated workspace shell") || !shellSource.includes("docker") || !shellSource.includes("--cap-drop") || !shellSource.includes("win32")) throw new Error("Docker Linux sandbox and Windows shell execution must both be configured");'
    new_test += chr(10) + 'if (!shellSource.includes("\\"--volume\\"") || !shellSource.includes(\'ws + ":/work:rw"\') || !shellSource.includes("\\"--read-only\\"")) throw new Error("Docker container must expose only the writable workspace");'
    test = test.replace(old_test, new_test)
    test_path.write_text(test, encoding="utf-8")

print("Linux shell execution now uses the provisioned Docker sandbox.")
