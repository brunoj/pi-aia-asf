/**
 * Run a flow's tests in a self-contained sandbox.
 *
 * ADR-0016: every parallel flow runs in a sandbox that owns its /tmp, network and
 * memory. A worktree isolates files; it does not isolate anything else.
 *
 * A worktree isolates files. It does not isolate `/tmp`, ports, the npm cache, the leak
 * check, or anything else the suite touches — and a list of the resources I remembered
 * to isolate is a hypothesis that I enumerated them all. A sandbox makes it structural:
 * its own filesystem view, its own `/tmp`, no network, a memory cap.
 *
 * Two flows in two sandboxes cannot see each other's temp files, so the leak check stops
 * colliding — which is the specific thing that made flow parallelism impossible.
 *
 * **bwrap, not Docker.** Docker costs a 329 MB image, a 153 MB daemon, and 500ms-2s of
 * startup per flow. bubblewrap is a 1.2 MB binary with no daemon and no image: it uses
 * the host's own node, git and toolchain through read-only bind mounts, and starts in
 * ~50ms. Measured here: the same suite runs green in both, and bwrap adds about 0.8s of
 * startup over running on the host. Docker is kept as an option for the case where a
 * different userland is genuinely needed.
 *
 * **bwrap has no cgroups.** Resource limits come from `systemd-run --user --scope`, which
 * needs `Delegate=yes` on the user slice — without it the properties are silently
 * ignored, which is worse than no limit because it looks like one.
 *
 * **The jiti cache must persist.** The harness compiles the extension's TypeScript with
 * jiti, and jiti caches into `/tmp/jiti`. A private `/tmp` therefore recompiles every
 * module on every run: the suite went from 1.6s to 18.5s. Each flow gets its own
 * persistent cache directory bound at `/tmp/jiti` — isolated from other flows, warm
 * across its own runs.
 *
 * **The measurement runs inside.** A host-side sampler sees the sandbox launcher, not
 * the flow, so a sandboxed flow measured from outside looks free and the capacity probe
 * would over-subscribe the machine.
 *
 * The split matters: `create` installs on the host (network, once), and this runs the
 * tests with no network at all. `setup.sh` runs inside because it links the pi packages
 * into the worktree's node_modules, and those links must resolve in the sandbox.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

/**
 * Where the pi install lives, so the sandbox can bind it read-only.
 *
 * The GLOBAL install, not the worktree's own `node_modules/@earendil-works/pi-coding-agent`:
 * after `npm ci` that path is a real registry copy with no nested `node_modules/jiti`, and
 * `setup.sh` fails with `.../pi-coding-agent/node_modules/jiti not found`. The worktree's
 * copy is only a symlink to the global install when setup.sh made it, which is exactly the
 * case that does not hold after a fresh install.
 */
export function defaultPiRoot() {
  const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf-8" }).trim();
  return path.join(globalRoot, "@earendil-works", "pi-coding-agent");
}

export function have(bin) {
  try {
    execFileSync("which", [bin], { stdio: ["ignore", "ignore", "ignore"] });
    return true;
  } catch {
    return false;
  }
}

/** Which sandbox this machine can actually run. */
export function pickBackend(requested) {
  if (requested && requested !== "auto") return requested;
  if (have("bwrap")) return "bwrap";
  if (have("docker")) return "docker";
  return "none";
}

/**
 * The per-flow cache directory — persistent, and never shared between flows.
 *
 * Two caches, for two reasons:
 *   jiti  the harness compiles the extension's TypeScript with jiti, which caches into
 *         /tmp/jiti. A private /tmp recompiles every module on every run (1.6s -> 18.5s).
 *   npm   the suite itself calls npm (`npm root -g` in test-setup, `npm pack` in
 *         test-packaging), and npm writes its cache into ~/.npm — read-only in the
 *         sandbox, so the suite dies with EROFS. Each flow gets its own.
 */
export function flowCacheDir(id) {
  const dir = path.join(os.homedir(), ".cache", "asf", "flows", id);
  fs.mkdirSync(path.join(dir, "jiti"), { recursive: true });
  fs.mkdirSync(path.join(dir, "npm"), { recursive: true });
  return dir;
}

/** The pi install to bind, or a refusal that names the flag that fixes it. */
function piInstall(piRoot, verb) {
  const pi = piRoot || defaultPiRoot();
  if (!dirExists(pi)) throw new Error(`cannot find the pi install to ${verb} (${pi}) — pass --pi-root`);
  return pi;
}

/**
 * bwrap's argument list.
 *
 * `--ro-bind / /` gives a read-only view of the host, then the worktree and the flow's
 * caches are bound back as writable. Everything else — the rest of the home directory,
 * other checkouts, the live run state — is visible but not writable, and `/tmp` is a
 * fresh tmpfs so no two flows can see each other's temp files.
 *
 * PI_ROOT must be set explicitly: setup.sh falls back to `npm root -g`, and npm writes
 * its cache into ~/.npm, which is read-only here (EROFS). The host path is visible
 * through the read-only bind, so the links resolve.
 */
function bwrapArgs({ dir, cache, pi, inner }) {
  return [
    "--ro-bind", "/", "/",
    "--bind", dir, dir,
    "--tmpfs", "/tmp",
    "--bind", path.join(cache, "jiti"), "/tmp/jiti",
    "--bind", path.join(cache, "npm"), "/tmp/npm-cache",
    "--dev", "/dev",
    "--proc", "/proc",
    "--setenv", "PI_ROOT", pi,
    "--setenv", "npm_config_cache", "/tmp/npm-cache",
    "--setenv", "ASF_IMPACT", process.env.ASF_IMPACT || "flow",
    "--setenv", "ASF_RESUME", "0",
    "--unshare-net",
    "--unshare-pid",
    "--die-with-parent",
    "--chdir", dir,
    "bash", "-c", inner,
  ];
}

/**
 * Wrap bwrap in a cgroup, because bwrap has no cgroups of its own.
 *
 * `systemd-run --user --scope` needs `Delegate=yes` on the user slice; without it the
 * properties are silently ignored, which is worse than no limit because it looks like
 * one.
 */
function withMemoryLimit(args, memoryMb) {
  if (!memoryMb) return { cmd: "bwrap", args };
  return {
    cmd: "systemd-run",
    args: ["--user", "--scope", "-p", `MemoryMax=${memoryMb}M`, "-p", "CPUQuota=200%", "--", "bwrap", ...args],
  };
}

/** docker's argument list — the option for when a different userland is needed. */
function dockerArgs({ dir, cache, pi, inner, image, memoryMb }) {
  const args = [
    "run", "--rm",
    "-v", `${dir}:/workspace`,
    "-v", `${pi}:/pi:ro`,
    "-v", `${path.join(cache, "jiti")}:/tmp/jiti`,
    "-e", "PI_ROOT=/pi",
    "-e", `ASF_IMPACT=${process.env.ASF_IMPACT || "flow"}`,
    "-e", "ASF_RESUME=0",
    "-w", "/workspace",
    "--network", "none",
    "--tmpfs", "/tmp:rw,size=512m",
  ];
  if (memoryMb) args.push("--memory", `${memoryMb}m`, "--memory-swap", `${memoryMb}m`);
  args.push(image || "node:22-slim", "bash", "-c", inner);
  return { cmd: "docker", args };
}

/**
 * The instrument, resolved from THIS module rather than the repo under test.
 *
 * ADR-0016: every parallel flow runs in a sandbox, and the measurement runs inside it.
 * The sandbox runs `measure-flow.mjs` inside the worktree, and the worktree is the
 * user's project — which has no `scripts/measure-flow.mjs` unless it happens to be this
 * repo. Resolving it next to this module means it is the copy that shipped with the
 * install, and it is visible through the read-only bind.
 */
function measureFlowPath() {
  return path.join(path.dirname(new URL(import.meta.url).pathname), "..", "scripts", "measure-flow.mjs");
}

/**
 * The command that runs inside the sandbox.
 *
 * `test/setup.sh` is this repo's bootstrap; a consumer project has none, so it runs only
 * when it is there. The measurement always runs, and always inside.
 */
function innerCommand(command) {
  return (
    "if [ -f test/setup.sh ]; then bash test/setup.sh >/dev/null || exit 1; fi; " +
    `node ${measureFlowPath()} flow -- ${command}`
  );
}

/** Build the sandboxed command line for the chosen backend. */
export function sandboxCommand({ dir, id, command, memoryMb, backend, piRoot, image }) {
  const inner = innerCommand(command);
  const cache = flowCacheDir(id);

  if (backend === "bwrap") {
    const pi = piInstall(piRoot, "bind");
    return withMemoryLimit(bwrapArgs({ dir, cache, pi, inner }), memoryMb);
  }
  if (backend === "docker") {
    const pi = piInstall(piRoot, "mount");
    return dockerArgs({ dir, cache, pi, inner, image, memoryMb });
  }

  throw new Error(
    "no sandbox available: install bubblewrap (1.2 MB, no daemon) or docker. " +
      "A flow that is not isolated contaminates every other flow's tests, so this refuses rather than running unsandboxed.",
  );
}

export function runSandboxed(dir, id, { backend = "auto", image = null, command = "bash test/run-all.sh", memoryMb = null, piRoot = null } = {}) {
  const chosen = pickBackend(backend);
  const { cmd, args } = sandboxCommand({ dir, id, command, memoryMb, backend: chosen, piRoot, image });

  // spawnSync, not execFileSync: a failing suite throws, and the throw loses the output.
  // A sandbox run that fails must say why, or the operator cannot tell a code defect from
  // a sandbox defect — which is the whole reason to run it in a sandbox.
  const run = spawnSync(cmd, args, { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 60 * 60 * 1000 });
  const out = `${run.stdout || ""}${run.stderr || ""}`;
  const measure = out
    .split("\n")
    .filter((l) => l.startsWith("MEASURE "))
    .map((l) => JSON.parse(l.slice("MEASURE ".length)))
    .pop();
  return {
    id,
    dir,
    backend: chosen,
    network: "none",
    tmpfs: "/tmp",
    memoryMb,
    code: run.status === null ? -1 : run.status,
    measure: measure || null,
    output: out,
  };
}


function dirExists(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}
