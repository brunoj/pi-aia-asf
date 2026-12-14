#!/usr/bin/env node
/**
 * Worktrees as a mechanism, not a paragraph.
 *
 * ADR-0016: every parallel flow runs in a worktree and a sandbox, and the orchestrator
 * owns the worktree's lifecycle.
 *
 * A flow needs an isolated checkout, and the orchestrator owns its lifecycle — because
 * a worker that dies must not leave a branch name nobody can reuse, and a checkout
 * nobody knows about.
 *
 * Usage:
 *   node scripts/worktree.mjs create <id> [--root <dir>] [--no-bootstrap] [--ref <rev>]
 *   node scripts/worktree.mjs list   [--root <dir>]
 *   node scripts/worktree.mjs remove <id> [--root <dir>]
 *   node scripts/worktree.mjs prune  [--root <dir>]
 *
 * Where the checkout lives: `~/.cache/asf/worktrees/<repo>/<id>`, NOT /tmp. /tmp on
 * this machine is a 3.6 GB tmpfs — RAM — and a worktree is 4 MB of source plus 332 MB
 * of node_modules. Putting that in tmpfs would spend the exact resource the capacity
 * probe is trying to conserve.
 *
 * The registry lives in `.asf/state/<project>/worktrees.json` (git-ignored, machine
 * local). It exists so a killed orchestrator can recover: `prune` reads it, clears the
 * registrations whose directory is gone, and reports the branch names still held.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { runSandboxed } from "../lib/sandbox.mjs";
import { homeStateDir } from "../lib/home.mjs";
import { projectKey } from "../lib/project.mjs";

const BOOTSTRAP_TIMEOUT_MS = 10 * 60 * 1000;

function git(root, args, opts = {}) {
  return execFileSync("git", args, { cwd: root, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], ...opts });
}

function tryGit(root, args) {
  try {
    return { ok: true, out: git(root, args).trim() };
  } catch (e) {
    return { ok: false, out: String((e && e.stderr) || (e && e.message) || e).trim() };
  }
}

/** The repo root, so the script works from anywhere inside the checkout. */
function repoRoot(start) {
  const r = tryGit(start, ["rev-parse", "--show-toplevel"]);
  if (!r.ok) throw new Error(`not a git checkout: ${start}`);
  return r.out;
}

/** Where worktrees for this repo live. Never tmpfs. */
function worktreeBase(root) {
  return path.join(os.homedir(), ".cache", "asf", "worktrees", projectKey(root));
}

function registryPath(root) {
  return path.join(homeStateDir(root, projectKey(root)), "worktrees.json");
}

function loadRegistry(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(registryPath(root), "utf-8"));
    return parsed && typeof parsed === "object" && parsed.worktrees ? parsed : { worktrees: {} };
  } catch {
    return { worktrees: {} };
  }
}

function saveRegistry(root, registry) {
  const file = registryPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(registry, null, 2)}\n`, "utf-8");
}

/** Is this directory a live checkout, or a registration pointing at nothing? */
function dirExists(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Create a worktree and run its bootstrap.
 *
 * The bootstrap is DECLARED, not assumed. `npm ci` is right for a Node project and wrong
 * for every other one — a Python flow needs `pip install -r requirements.txt`, a Go flow
 * `go mod download`, a Rust flow `cargo fetch`. Hardcoding one of them made this tool
 * work for exactly one repo, and pi-aia-asf is a factory for general software.
 *
 * The bootstrap runs on the HOST, once, with network. Installing dependencies is not the
 * test: it happens here, which is what lets the sandbox run with no network at all.
 */
function create(root, id, { bootstrap = null, ref = "HEAD" } = {}) {
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error(`invalid worktree id: ${id}`);
  const registry = loadRegistry(root);
  if (registry.worktrees[id] && dirExists(registry.worktrees[id].dir)) {
    throw new Error(`worktree ${id} already exists at ${registry.worktrees[id].dir}`);
  }
  const dir = path.join(worktreeBase(root), id);
  fs.mkdirSync(path.dirname(dir), { recursive: true });

  // A registration whose directory is gone blocks the path. Clear it first, or the
  // create fails with "missing but already registered worktree" and the operator has
  // to know the recovery sequence to get anywhere.
  tryGit(root, ["worktree", "prune"]);

  const added = tryGit(root, ["worktree", "add", "--detach", dir, ref]);
  if (!added.ok) throw new Error(`could not create a worktree at ${dir}: ${added.out.slice(0, 300)}`);

  const record = { dir, ref, createdAt: new Date().toISOString(), bootstrapped: false, bootstrap: bootstrap || [] };
  registry.worktrees[id] = record;
  saveRegistry(root, registry);

  const steps = Array.isArray(bootstrap) ? bootstrap : bootstrap ? [bootstrap] : [];
  if (!steps.length) return record;

  for (const step of steps) {
    try {
      execFileSync("bash", ["-c", step], { cwd: dir, stdio: ["ignore", "pipe", "pipe"], timeout: BOOTSTRAP_TIMEOUT_MS });
    } catch (e) {
      // A half-bootstrapped worktree is worse than none: it looks runnable and is not.
      remove(root, id);
      // Both streams: `python3 -m venv` reports its failure on STDOUT, so capturing only
      // stderr produced an empty error and the operator had nothing to act on.
      const detail = [e && e.stdout, e && e.stderr, e && e.message].filter(Boolean).join(" ").trim();
      throw new Error(`bootstrap step failed in ${dir} (${step}): ${String(detail || "no output").slice(0, 400)}`);
    }
  }

  record.bootstrapped = true;
  registry.worktrees[id] = record;
  saveRegistry(root, registry);
  return record;
}

/** Remove the worktree, its registration, and the branch name it held. */
function remove(root, id) {
  const registry = loadRegistry(root);
  const record = registry.worktrees[id];
  const dir = record ? record.dir : path.join(worktreeBase(root), id);

  tryGit(root, ["worktree", "remove", "--force", dir]);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort — the registration is what blocks the next create */
  }
  tryGit(root, ["worktree", "prune"]);

  // A branch the worktree created is still held after the directory is gone, and the
  // next create with that name fails with "a branch named X already exists". Detached
  // worktrees have no branch of their own, so this only fires for named ones.
  if (record && record.branch) tryGit(root, ["branch", "-D", record.branch]);

  delete registry.worktrees[id];
  saveRegistry(root, registry);
  return dir;
}

/**
 * Clear registrations whose directory is gone, and report what is still held.
 *
 * This is the recovery path after a killed orchestrator: `git worktree prune` clears
 * the git metadata, and the registry entries pointing at nothing are dropped. Branch
 * names held by those entries are reported, not deleted — a branch may hold work.
 */
function prune(root) {
  const registry = loadRegistry(root);
  const gone = [];
  for (const [id, record] of Object.entries(registry.worktrees)) {
    if (!dirExists(record.dir)) {
      gone.push({ id, dir: record.dir });
      delete registry.worktrees[id];
    }
  }
  const pruned = tryGit(root, ["worktree", "prune", "--verbose"]);
  saveRegistry(root, registry);

  const list = tryGit(root, ["worktree", "list", "--porcelain"]);
  const branches = list.ok
    ? list.out
        .split("\n")
        .filter((l) => l.startsWith("branch "))
        .map((l) => l.slice("branch refs/heads/".length))
    : [];

  return { dropped: gone, pruned: pruned.ok ? pruned.out : "", branches };
}

function list(root) {
  const registry = loadRegistry(root);
  return Object.entries(registry.worktrees).map(([id, record]) => ({
    id,
    dir: record.dir,
    exists: dirExists(record.dir),
    bootstrapped: Boolean(record.bootstrapped),
    createdAt: record.createdAt,
  }));
}

/**
 * Run a flow's tests in a sandbox — the worktree must exist and be bootstrapped first.
 *
 * The sandbox itself lives in lib/sandbox.mjs: it is a mechanism with cases worth
 * testing (which backend, which binds, which cache), not a CLI concern.
 */
function test({ root, id, spec, backend = "auto" }) {
  const registry = loadRegistry(root);
  const record = registry.worktrees[id];
  if (!record) throw new Error(`no worktree ${id} — create it first`);
  if (!dirExists(record.dir)) throw new Error(`worktree ${id} is registered at ${record.dir} but the directory is gone — run prune`);
  return runSandboxed({ dir: record.dir, id, spec, backend });
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function arg(name, fallback = null) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

/** Every occurrence of a repeatable flag, in order. */
function all(name) {
  const out = [];
  for (let i = 0; i < process.argv.length; i++) if (process.argv[i] === name && process.argv[i + 1]) out.push(process.argv[i + 1]);
  return out;
}

/** Each verb is its own function: a dispatcher that also does the work is where the
 *  cognitive complexity lives, and the verbs share nothing but the root. */
const VERBS = {
  create(root, id) {
    if (!id) throw new Error("usage: worktree.mjs create <id> --bootstrap <cmd> [--bootstrap <cmd>...]");
    const record = create(root, id, { bootstrap: all("--bootstrap"), ref: arg("--ref", "HEAD") });
    console.log(JSON.stringify({ created: id, ...record }, null, 2));
    return 0;
  },
  list(root) {
    console.log(JSON.stringify(list(root), null, 2));
    return 0;
  },
  remove(root, id) {
    if (!id) throw new Error("usage: worktree.mjs remove <id>");
    console.log(JSON.stringify({ removed: id, dir: remove(root, id) }, null, 2));
    return 0;
  },
  prune(root) {
    console.log(JSON.stringify(prune(root), null, 2));
    return 0;
  },
  test(root, id) {
    if (!id) throw new Error("usage: worktree.mjs test <id> --command <cmd> [--network none|host|isolated]");
    const memoryAt = process.argv.indexOf("--memory");
    const spec = {
      command: arg("--command", null),
      network: arg("--network", "none"),
      image: arg("--image", null),
      memoryMb: memoryAt >= 0 ? Number(process.argv[memoryAt + 1]) : null,
      mounts: all("--mount").map((m) => {
        const [host, guest, mode] = m.split(":");
        return { host, guest, mode };
      }),
      env: all("--env").map((e) => e.split("=")).reduce((acc, [k, ...v]) => ({ ...acc, [k]: v.join("=") }), {}),
    };
    const result = test({ root, id, spec, backend: arg("--backend", "auto") });
    console.log(JSON.stringify({ tested: id, ...result }, null, 2));
    return result.code === 0 ? 0 : 1;
  },
};

function main() {
  const verb = process.argv[2];
  const id = process.argv[3] && !process.argv[3].startsWith("--") ? process.argv[3] : null;
  const root = repoRoot(arg("--root", process.cwd()));
  const run = VERBS[verb];
  if (!run) {
    console.error(
      "usage: worktree.mjs <create|list|remove|prune|test> [id] [--root <dir>] [--ref <rev>]\n" +
        "  create <id> --bootstrap <cmd> [--bootstrap <cmd>...]\n" +
        "  test <id> --command <cmd> [--network none|host|isolated] [--backend bwrap|docker|auto]\n" +
        "            [--memory <mb>] [--image <img>] [--mount <host>:<guest>[:rw]] [--env K=V]",
    );
    return 2;
  }
  return run(root, id);
}

try {
  process.exit(main());
} catch (e) {
  console.error(`worktree: ${e && e.message ? e.message : e}`);
  process.exit(1);
}
