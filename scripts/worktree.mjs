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
 * Create a worktree and make it runnable.
 *
 * The bootstrap is the part that was broken for months: a fresh checkout has no
 * node_modules, and `test/setup.sh` linked three pi packages while the repo imports
 * four, so every suite died with `Cannot find module '@earendil-works/pi-ai'`. This
 * checkout hid it behind an old `npm install`. `npm ci` is the reproducible install
 * and it needs a lockfile in sync with the manifest.
 */
function create(root, id, { bootstrap = true, ref = "HEAD" } = {}) {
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

  const record = { dir, ref, createdAt: new Date().toISOString(), bootstrapped: false };
  registry.worktrees[id] = record;
  saveRegistry(root, registry);

  if (!bootstrap) return record;

  try {
    execFileSync("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: BOOTSTRAP_TIMEOUT_MS,
    });
    execFileSync("bash", ["test/setup.sh"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"], timeout: BOOTSTRAP_TIMEOUT_MS });
  } catch (e) {
    // A half-bootstrapped worktree is worse than none: it looks runnable and is not.
    remove(root, id);
    throw new Error(`bootstrap failed in ${dir}: ${String((e && e.stderr) || (e && e.message) || e).slice(0, 300)}`);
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
function test(root, id, opts = {}) {
  const registry = loadRegistry(root);
  const record = registry.worktrees[id];
  if (!record) throw new Error(`no worktree ${id} — create it first`);
  if (!dirExists(record.dir)) throw new Error(`worktree ${id} is registered at ${record.dir} but the directory is gone — run prune`);
  if (!record.bootstrapped) throw new Error(`worktree ${id} was created with --no-bootstrap, so it has no node_modules`);
  return runSandboxed(record.dir, id, opts);
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function arg(name, fallback = null) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

/** Each verb is its own function: a dispatcher that also does the work is where the
 *  cognitive complexity lives, and the verbs share nothing but the root. */
const VERBS = {
  create(root, id) {
    if (!id) throw new Error("usage: worktree.mjs create <id>");
    const record = create(root, id, { bootstrap: !process.argv.includes("--no-bootstrap"), ref: arg("--ref", "HEAD") });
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
    if (!id) throw new Error("usage: worktree.mjs test <id> [--command <cmd>] [--memory <mb>] [--image <img>]");
    const memoryAt = process.argv.indexOf("--memory");
    const result = test(root, id, {
      backend: arg("--backend", "auto"),
      image: arg("--image", null),
      command: arg("--command", "bash test/run-all.sh"),
      memoryMb: memoryAt >= 0 ? Number(process.argv[memoryAt + 1]) : null,
      piRoot: arg("--pi-root", null),
    });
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
      "usage: worktree.mjs <create|list|remove|prune|test> [id] [--root <dir>] [--no-bootstrap] [--ref <rev>] " +
        "[--backend bwrap|docker|auto] [--command <cmd>] [--memory <mb>] [--image <img>] [--pi-root <dir>]",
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
