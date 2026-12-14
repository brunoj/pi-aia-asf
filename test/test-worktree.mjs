/**
 * The worktree mechanism, tested.
 *
 * Worktrees are the thing that makes parallel flows possible at all: two agents cannot
 * share a working tree. But a worktree is not a checkout — it has 4 MB of source and no
 * `node_modules`, and for months that meant it could not run the suite: `test/setup.sh`
 * linked three pi packages while the repo imports four, so all 75 suites died with
 * `Cannot find module '@earendil-works/pi-ai'`. This checkout hid it behind an old
 * `npm install`.
 *
 * Risk derivation (06g §1):
 *   H×H  a created worktree cannot run the suite → every flow fails for a reason that
 *        looks like a code defect. This is the defect that actually happened.
 *   H×H  a killed orchestrator leaves a registration pointing at nothing → the next
 *        create fails with "missing but already registered worktree", and the operator
 *        needs the recovery sequence to get anywhere.
 *   H×H  a branch name stays held after removal → the next create with that name fails
 *        with "a branch named X already exists".
 *   M×M  a failed bootstrap leaves a half-built worktree → it looks runnable and is not.
 *   M×M  worktrees land in /tmp → tmpfs is RAM, and 332 MB of node_modules per worktree
 *        spends the exact resource the capacity probe is conserving.
 *
 * Determinism (06g §2): every fixture is a scratch git repo this test creates, and the
 * bootstrap is skipped except in the one case that must prove it works. No clock, no
 * network, no dependence on this repo's state.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { scratchDir, scratchRemove } from "../lib/scratch.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(REPO, "scripts", "worktree.mjs");

let pass = 0;
let fail = 0;

function chk(name, ok, detail = "") {
  if (ok) {
    pass++;
    console.log(`  PASS  ${name}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Run the script and return { code, stdout, stderr } without throwing. */
function cli(args, env = {}) {
  try {
    const stdout = execFileSync("node", [SCRIPT, ...args], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...env },
    });
    return { code: 0, stdout, stderr: "" };
  } catch (e) {
    return { code: e.status ?? 1, stdout: String(e.stdout || ""), stderr: String(e.stderr || "") };
  }
}

/** A scratch git repo with one commit — the smallest thing a worktree can attach to. */
function repo() {
  const dir = scratchDir("asf-wt-repo-");
  git(dir, ["init", "-q", "."]);
  git(dir, ["config", "user.email", "t@t"]);
  git(dir, ["config", "user.name", "t"]);
  fs.writeFileSync(path.join(dir, "a.txt"), "a\n", "utf-8");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-qm", "init"]);
  return dir;
}

export async function run() {
  const root = repo();
  const state = scratchDir("asf-wt-state-");
  const env = { ASF_STATE_ROOT: state };
  try {
    console.log("=== 1. create makes a checkout that git knows about ===");
    const made = cli(["create", "flow-a", "--root", root], env);
    chk("create exits 0", made.code === 0, made.stderr);
    const record = JSON.parse(made.stdout);
    chk("it reports the directory", typeof record.dir === "string" && record.dir.length > 0, record.dir);
    chk("the directory exists", fs.existsSync(record.dir), record.dir);
    chk("it is a real checkout", fs.existsSync(path.join(record.dir, "a.txt")));
    chk("git lists it as a worktree", git(root, ["worktree", "list"]).includes(record.dir), git(root, ["worktree", "list"]));

    console.log("=== 2. M×M: it does not land in /tmp ===");
    // /tmp is a 3.6 GB tmpfs on the development box — RAM. A worktree is 4 MB of source
    // plus 332 MB of node_modules, so putting it there spends the resource the capacity
    // probe exists to conserve.
    chk("the worktree is not under /tmp", !record.dir.startsWith("/tmp/"), record.dir);
    chk("it is under the cache dir", record.dir.includes(`${path.sep}.cache${path.sep}asf${path.sep}worktrees`), record.dir);

    console.log("=== 3. list reports what exists, not what was once created ===");
    const listed = JSON.parse(cli(["list", "--root", root], env).stdout);
    chk("the worktree is listed", listed.some((w) => w.id === "flow-a"), JSON.stringify(listed));
    chk("and marked as existing", listed.find((w) => w.id === "flow-a").exists === true);
    chk("bootstrap was skipped, and it says so", listed.find((w) => w.id === "flow-a").bootstrapped === false);

    console.log("=== 4. H×H: a killed orchestrator does not block the next create ===");
    // The failure this pins: delete the directory without `git worktree remove`, and the
    // registration survives. The next create at that path fails with
    // "'.t1' is a missing but already registered worktree".
    fs.rmSync(record.dir, { recursive: true, force: true });
    const listedGone = JSON.parse(cli(["list", "--root", root], env).stdout);
    chk("list shows the directory is gone", listedGone.find((w) => w.id === "flow-a").exists === false);

    const pruned = JSON.parse(cli(["prune", "--root", root], env).stdout);
    chk("prune drops the dead registration", pruned.dropped.some((d) => d.id === "flow-a"), JSON.stringify(pruned.dropped));
    const afterPrune = JSON.parse(cli(["list", "--root", root], env).stdout);
    chk("and the registry is empty", afterPrune.length === 0, JSON.stringify(afterPrune));

    const again = cli(["create", "flow-a", "--root", root], env);
    chk("creating the same id again succeeds", again.code === 0, again.stderr);
    const againRecord = JSON.parse(again.stdout);
    chk("at the same path", againRecord.dir === record.dir, againRecord.dir);

    console.log("=== 5. remove takes the checkout and the registration ===");
    const removed = cli(["remove", "flow-a", "--root", root], env);
    chk("remove exits 0", removed.code === 0, removed.stderr);
    chk("the directory is gone", !fs.existsSync(againRecord.dir));
    chk("git no longer lists it", !git(root, ["worktree", "list"]).includes(againRecord.dir), git(root, ["worktree", "list"]));
    chk("the registry is empty", JSON.parse(cli(["list", "--root", root], env).stdout).length === 0);

    console.log("=== 6. H×H: a branch name is not left held ===");
    // A named worktree holds its branch. Removing the directory does not release the
    // name, so the next create with that name fails with "a branch named X already
    // exists". Detached worktrees have no branch, which is why create uses --detach.
    const named = cli(["create", "flow-b", "--root", root], env);
    chk("create uses a detached HEAD", named.code === 0 && !JSON.parse(named.stdout).branch, named.stderr);
    const branches = git(root, ["branch", "--list"]);
    chk("no branch was created for the worktree", !branches.includes("flow-b"), branches);

    console.log("=== 7. M×M: a failed bootstrap leaves nothing behind ===");
    // A half-bootstrapped worktree is worse than none: it looks runnable and is not.
    const badRoot = repo();
    try {
      // The bootstrap is declared, so a failing one is declared too. `false` is the
      // smallest command that fails, and it proves the cleanup without needing a
      // package manager to be wrong about anything.
      const failed = cli(["create", "flow-c", "--root", badRoot, "--bootstrap", "false"], env);
      chk("a bootstrap that cannot run fails the create", failed.code !== 0, `exit ${failed.code}`);
      chk("and says the bootstrap failed", /bootstrap step failed/.test(failed.stderr), failed.stderr.trim().split("\n")[0]);
      const left = JSON.parse(cli(["list", "--root", badRoot], env).stdout);
      chk("no registration is left behind", left.length === 0, JSON.stringify(left));
    } finally {
      scratchRemove(badRoot);
    }

    console.log("=== 8. bad input is refused, not half-done ===");
    const badId = cli(["create", "../escape", "--root", root], env);
    chk("an id with a path separator is refused", badId.code !== 0, `exit ${badId.code}`);
    chk("and the reason names the id", /invalid worktree id/.test(badId.stderr), badId.stderr.trim());
    const noVerb = cli(["--root", root], env);
    chk("no verb prints usage and exits non-zero", noVerb.code !== 0 && /usage/.test(noVerb.stderr), noVerb.stderr.trim().split("\n")[0]);

    console.log("=== 9. H×H: a bootstrapped worktree of THIS repo can run a suite ===");
    // The defect that actually happened: a fresh worktree had no node_modules and
    // setup.sh linked three pi packages while the repo imports four, so all 75 suites
    // died with `Cannot find module '@earendil-works/pi-ai'`. This is the end-to-end
    // proof, and it costs one npm ci plus one fast suite.
    const real = cli(["create", "real", "--root", REPO, "--bootstrap", "npm ci --prefer-offline --no-audit --no-fund", "--bootstrap", "bash test/setup.sh"], env);
    if (real.code !== 0) {
      chk("a worktree of this repo bootstraps", false, real.stderr.trim().split("\n")[0]);
    } else {
      const wt = JSON.parse(real.stdout);
      try {
        chk("a worktree of this repo bootstraps", true);
        chk("it has node_modules", fs.existsSync(path.join(wt.dir, "node_modules")));
        // The exact module that was missing.
        const resolve = execFileSync("node", ["-e", "import('@earendil-works/pi-ai').then(()=>console.log('ok'))"], {
          cwd: wt.dir,
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "pipe"],
        }).trim();
        chk("pi-ai resolves from the bootstrapped tree", resolve === "ok", resolve);
        // And one real suite, so "runnable" is a measurement and not an inference.
        const suite = execFileSync("node", ["test/harness.mjs", wt.dir, "test/test-leaks.mjs"], {
          cwd: wt.dir,
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, ASF_IMPACT: "worktree-e2e" },
        });
        chk("a suite runs green in it", /passed, 0 failed/.test(suite), suite.trim().split("\n").slice(-2).join(" | "));
      } finally {
        cli(["remove", "real", "--root", REPO], env);
      }
      chk("and it is removed afterwards", !fs.existsSync(wt.dir), wt.dir);
    }
  } finally {
    scratchRemove(root);
    scratchRemove(state);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}

export default run;
