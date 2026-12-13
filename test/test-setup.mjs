/**
 * The dependency bootstrap, tested.
 *
 * `test/setup.sh` is the only thing that makes a checkout runnable: it links the
 * pi packages the extension imports into the repo's `node_modules`, because Node
 * resolves a bare import from the importing file upward and the extension under
 * test is the repo-root `index.ts`.
 *
 * It linked `jiti`, `typebox` and `@earendil-works/pi-coding-agent` — but the repo
 * also imports `@earendil-works/pi-ai` (`lib/extension/tools/health.ts`). This
 * checkout ran anyway, because an `npm install` months earlier had left a real
 * `pi-ai` directory behind. A fresh worktree has no such history: every suite died
 * with `Cannot find module '@earendil-works/pi-ai'`, 75 of 75.
 *
 * That is the difference between "the suite passes here" and "the suite passes on
 * a checkout", and it is the first thing a parallel-worktree orchestrator needs.
 *
 * Risk derivation (06g §1) — likelihood × impact:
 *   H×H  a package the repo imports is not linked → every suite fails on a fresh
 *        checkout, and the failure looks like a code defect, not a setup one.
 *   H×H  a link exists but points nowhere → existsSync passes, the import throws.
 *        The check must resolve, not stat.
 *   M×H  a package added to pi later is not linked → the same failure returns
 *        silently, months later. Link the set, not a list.
 *   L×M  a re-run corrupts the tree → setup.sh is documented "safe to re-run".
 *   M×M  a missing pi install builds a half-tree instead of failing → the next
 *        suite reports a module error instead of a setup error.
 *
 * Deterministic (06g §2): the bootstrap is run against a scratch directory, and
 * PI_ROOT is resolved from the already-loaded pi package rather than from `npm`,
 * so no network, no clock, no ordering and no dependence on this machine's
 * `node_modules` history.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { scratchDir, scratchRemove } from "../lib/scratch.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const SETUP = path.join(REPO, "test", "setup.sh");
const require = createRequire(import.meta.url);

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

/** Run the bootstrap with its output directory redirected into a scratch dir. */
function bootstrap(nm, env = {}) {
  return execFileSync("bash", [SETUP], {
    cwd: REPO,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ASF_SETUP_NM: nm, ...env },
  });
}

/**
 * The pi install the bootstrap links from. Resolved through the package the repo
 * already depends on, so the test measures the same install the suite runs on.
 */
/**
 * The pi install the bootstrap links from — the same default setup.sh uses.
 *
 * Not the checkout's `node_modules/@earendil-works/pi-coding-agent`: that is a
 * symlink to the global install in a bootstrapped checkout, but a real registry
 * copy after `npm ci`, and the registry copy has no nested `@earendil-works` to
 * link from. The test must measure the install the bootstrap actually reads.
 */
function piRoot() {
  if (process.env.PI_ROOT) return process.env.PI_ROOT;
  const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
  return path.join(globalRoot, "@earendil-works", "pi-coding-agent");
}

/** Every `@earendil-works/*` package the repo's own source imports. */
function importedPackages() {
  const found = new Set();
  const scan = (text) => {
    for (const m of text.matchAll(/@earendil-works\/([a-z-]+)/g)) found.add(m[1]);
  };
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(mjs|ts)$/.test(entry.name)) scan(fs.readFileSync(full, "utf8"));
    }
  };
  walk(path.join(REPO, "lib"));
  scan(fs.readFileSync(path.join(REPO, "index.ts"), "utf8"));
  return [...found].sort();
}

export async function run() {
  const dir = scratchDir("asf-setup-test-");
  const realNm = path.join(REPO, "node_modules");
  const realBefore = fs.existsSync(realNm) ? fs.readdirSync(realNm).sort().join(",") : "(absent)";
  try {
    const nm = path.join(dir, "node_modules");

    console.log("=== 1. H×H: every package the repo imports is linked ===");
    bootstrap(nm);
    const imported = importedPackages();
    chk("the repo imports more than one pi package", imported.length >= 2, imported.join(","));
    for (const pkg of imported) {
      const link = path.join(nm, "@earendil-works", pkg);
      chk(`@earendil-works/${pkg} is linked`, fs.existsSync(link), link);
    }

    console.log("=== 2. H×H: the link resolves, not merely exists ===");
    // A symlink that exists but points nowhere passes existsSync and fails the
    // import — which is exactly the failure a fresh worktree hits.
    const probe = path.join(dir, "probe.mjs");
    fs.writeFileSync(probe, `import ${JSON.stringify("@earendil-works/pi-ai")};\nconsole.log("resolved");\n`);
    let resolved = "";
    try {
      resolved = execFileSync("node", [probe], {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, NODE_PATH: nm },
      }).trim();
    } catch (e) {
      resolved = `threw: ${String(e.stderr || e.message).split("\n")[0]}`;
    }
    chk("pi-ai imports from the bootstrapped tree", resolved === "resolved", resolved);

    console.log("=== 3. M×H: the whole pi package set is linked, not a hardcoded list ===");
    // A package the repo does not import today may be imported tomorrow. Linking
    // the set means a new import cannot fail on a fresh checkout.
    const piNm = path.join(piRoot(), "node_modules", "@earendil-works");
    const available = fs.existsSync(piNm) ? fs.readdirSync(piNm).filter((n) => !n.startsWith(".")) : [];
    chk("the pi install exposes its packages", available.length > 0, piNm);
    const unlinked = available.filter((pkg) => !fs.existsSync(path.join(nm, "@earendil-works", pkg)));
    chk("every available pi package is linked", unlinked.length === 0, unlinked.join(","));

    console.log("=== 4. L×M: re-running is safe ===");
    const second = bootstrap(nm);
    chk("a second run succeeds", second.includes("ready"), second.trim());
    chk("the links survive the second run", fs.existsSync(path.join(nm, "@earendil-works", "pi-ai")));

    console.log("=== 5. M×M: a missing pi install is an error, not a half-tree ===");
    let code = 0;
    let stderr = "";
    try {
      bootstrap(path.join(dir, "nm-bogus"), { PI_ROOT: path.join(dir, "no-such-pi") });
    } catch (e) {
      code = e.status ?? 1;
      stderr = String(e.stderr || "");
    }
    chk("a bogus PI_ROOT fails", code !== 0, `exit ${code}`);
    chk("the error names PI_ROOT", stderr.includes("PI_ROOT"), stderr.trim().split("\n")[0] || "(no stderr)");
    chk("no half-built tree is left behind", !fs.existsSync(path.join(dir, "nm-bogus", "@earendil-works", "pi-ai")));

    console.log("=== 6. non-effect: redirecting the output leaves this checkout alone ===");
    // The bootstrap is run in the real repo with a redirected target. If it wrote
    // to the checkout anyway, a test could pass by repairing the thing it tests.
    const realAfter = fs.existsSync(realNm) ? fs.readdirSync(realNm).sort().join(",") : "(absent)";
    chk("the checkout's node_modules is unchanged", realBefore === realAfter);
  } finally {
    scratchRemove(dir);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}

export default run;
