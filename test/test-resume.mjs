/**
 * Resume: skip a suite whose inputs have not changed since it last passed.
 *
 * The failure this exists for: `npm run release` failed at its LAST step for a
 * reason unrelated to the code (a full /tmp). The retry re-ran the whole 340 s
 * suite to reach the same wall — twice — because the pipeline has no memory.
 *
 * The tests that matter are the ones about NOT skipping: a red suite must always
 * re-run, and a suite recorded under an older hash must re-run even when the
 * cache as a whole looks current. A cache that can turn a failure into a pass is
 * worse than no cache.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

import {
  inputFiles,
  repoHash,
  cachePath,
  loadCache,
  saveCache,
  planSuites,
  recordSuite,
  resumeReport,
  suiteTimeoutMs,
} from "./resume.mjs";
import { scratchDir } from "./scratch.mjs";
import { homeStateDir } from "../lib/home.mjs";
import { projectKey } from "../lib/project.mjs";

let pass = 0, fail = 0;
export const selfReports = true;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};
const section = (s) => console.log(`\n=== ${s} ===`);

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

/** A throwaway repo with a couple of files. */
function fixture() {
  const root = scratchDir("asf-resume-");
  fs.mkdirSync(path.join(root, "lib"), { recursive: true });
  fs.writeFileSync(path.join(root, "lib", "a.mjs"), "export const a = 1;\n");
  fs.writeFileSync(path.join(root, "package.json"), '{"name":"x"}\n');
  return root;
}

section("1. the hash covers the repo, and changes with it");

const root = fixture();
const h1 = repoHash(root);
chk("a hash is a hex string", /^[0-9a-f]{64}$/.test(h1), h1.slice(0, 16));
chk("it is stable across calls", repoHash(root) === h1);
chk("it lists the files it read", inputFiles(root).join(",") === "lib/a.mjs,package.json", inputFiles(root).join(","));

fs.writeFileSync(path.join(root, "lib", "a.mjs"), "export const a = 2;\n");
const h2 = repoHash(root);
chk("one byte in one file changes the hash", h2 !== h1);

fs.writeFileSync(path.join(root, "lib", "b.mjs"), "export const b = 1;\n");
const h3 = repoHash(root);
chk("a NEW file changes the hash", h3 !== h2);

fs.rmSync(path.join(root, "lib", "b.mjs"));
chk("removing it changes it back to the same content hash", repoHash(root) === h2);

section("2. the hash ignores what is not an input");

fs.mkdirSync(path.join(root, "node_modules", "x"), { recursive: true });
fs.writeFileSync(path.join(root, "node_modules", "x", "index.js"), "junk\n");
fs.mkdirSync(path.join(root, ".git"), { recursive: true });
fs.writeFileSync(path.join(root, ".git", "HEAD"), "ref\n");
fs.mkdirSync(path.join(root, ".asf", "state"), { recursive: true });
fs.writeFileSync(path.join(root, ".asf", "state", "cache.json"), "{}\n");
chk("node_modules is not an input", repoHash(root) === h2);
chk("and neither is .git", repoHash(root) === h2);
chk("and neither is the state dir the cache itself lives in", repoHash(root) === h2);

section("3. a green suite with an unchanged repo is skipped");

const all = ["a.mjs", "b.mjs", "c.mjs"];
let cache = { suites: {} };
cache = recordSuite(cache, "a.mjs", true, h2);
cache = recordSuite(cache, "b.mjs", true, h2);

const plan = planSuites(all, cache, h2);
chk("the green suites are skipped", plan.skip.join(",") === "a.mjs,b.mjs", plan.skip.join(","));
chk("the unknown suite still runs", plan.run.join(",") === "c.mjs", plan.run.join(","));
chk("the report says how many ran", /1 of 3 suites ran/.test(resumeReport(plan, 3)), resumeReport(plan, 3));

section("4. NOTHING can turn a failure into a pass");

const redCache = recordSuite(cache, "c.mjs", false, h2);
chk("a red suite re-runs", planSuites(all, redCache, h2).run.includes("c.mjs"));
chk("even though the repo is unchanged", planSuites(all, redCache, h2).skip.join(",") === "a.mjs,b.mjs");

const changed = planSuites(all, cache, h3);
chk("a changed repo re-runs everything", changed.run.length === 3, changed.run.join(","));
chk("and skips nothing", changed.skip.length === 0);

section("5. the partial-run bug: a per-suite hash, not one for the cache");

// A run that failed at suite b recorded a and b under h2, then the repo changed
// to h3 and only a re-ran. A single global hash would now say "the cache is at
// h3" and skip b on its stale h2 green — reporting a full run that never happened.
let partial = { suites: {} };
partial = recordSuite(partial, "a.mjs", true, h2);
partial = recordSuite(partial, "b.mjs", true, h2);
partial = recordSuite(partial, "a.mjs", true, h3);
chk("the cache's global hash is now h3", partial.hash === h3);
const afterPartial = planSuites(all, partial, h3);
chk("b still re-runs — it was never green under h3", afterPartial.run.includes("b.mjs"), afterPartial.run.join(","));
chk("a is skipped — it WAS green under h3", afterPartial.skip.includes("a.mjs"), afterPartial.skip.join(","));

section("6. the report never looks like a full run");

let allGreen = cache;
allGreen = recordSuite(allGreen, "c.mjs", true, h2);
const everything = planSuites(all, allGreen, h2);
chk("skipping everything says 0 ran", /0 of 3 suites ran/.test(resumeReport(everything, 3)), resumeReport(everything, 3));
chk("and says why", /byte-identical/.test(resumeReport(everything, 3)));
chk("a full run prints nothing at all", resumeReport(planSuites(all, { suites: {} }, h2), 3) === "");

section("7. the cache round-trips, and a broken one is empty rather than fatal");

const saveRoot = fixture();
saveCache(saveRoot, cache);
const loaded = loadCache(saveRoot);
chk("it reads back what was written", loaded.suites["a.mjs"].ok === true && loaded.suites["a.mjs"].hash === h2);
chk("the path is the project's state dir", cachePath(saveRoot) === path.join(homeStateDir(saveRoot, projectKey(saveRoot)), "suite-cache.json"), cachePath(saveRoot));
// The harness redirects ASF_STATE_ROOT so suites cannot touch real state; without
// that override the cache belongs in the repo's gitignored `.asf/state/`.
const override = process.env.ASF_STATE_ROOT;
delete process.env.ASF_STATE_ROOT;
chk("with no override it lands in the repo's .asf/state/", cachePath(saveRoot).includes(path.join(".asf", "state")), cachePath(saveRoot));
if (override !== undefined) process.env.ASF_STATE_ROOT = override;
chk("and that dir is gitignored, so the cache cannot dirty the tree", fs.readFileSync(path.join(saveRoot, ".asf", ".gitignore"), "utf8").includes("state/"));

fs.writeFileSync(cachePath(saveRoot), "not json at all");
chk("NEGATIVE: a corrupt cache reads as empty, not as a crash", loadCache(saveRoot).suites && Object.keys(loadCache(saveRoot).suites).length === 0);
fs.writeFileSync(cachePath(saveRoot), '{"suites":"not an object"}');
chk("NEGATIVE: a cache with the wrong shape reads as empty", Object.keys(loadCache(saveRoot).suites).length === 0);
chk("NEGATIVE: a missing cache reads as empty", Object.keys(loadCache(fixture()).suites).length === 0);

section("8. the CLI is the one run-all.sh calls");

const cli = (args, cwd = ROOT) => {
  try {
    return { code: 0, out: execFileSync(process.execPath, ["test/resume.mjs", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (e) {
    return { code: e.status, out: String(e.stderr || "") };
  }
};
const hashOut = cli(["hash"]);
chk("hash prints a hash", /^[0-9a-f]{64}$/.test(hashOut.out.trim()), hashOut.out.trim().slice(0, 16));
chk("and it is the repo's hash", hashOut.out.trim() === repoHash(ROOT));
chk("plan prints one suite per line", cli(["plan", "x.mjs", "y.mjs"]).out.trim().split("\n").length === 2);
chk("status reports what it knows", /suites recorded green/.test(cli(["status"]).out));
chk("an unknown mode is refused, not silently ignored", cli(["nonsense"]).code === 2);

console.log("=== the timeout is measured, not guessed ===");
// A fixed 120s killed test-store-audit (36s idle) under load 16, and test-worktree
// measured 105s — one busy machine from the same fate. The limit catches a hang, and a
// hang is infinite, so a multiple of the real cost catches it and leaves room.
{
  const cache = { suites: { slow: { ms: 36_000 }, fast: { ms: 400 }, unmeasured: {} } };
  chk("a slow suite gets room beyond its measured cost", suiteTimeoutMs("slow", cache) > 36_000 * 3, String(suiteTimeoutMs("slow", cache)));
  chk("a fast suite keeps the 120s floor", suiteTimeoutMs("fast", cache) === 120_000, String(suiteTimeoutMs("fast", cache)));
  chk("an unmeasured suite keeps the floor", suiteTimeoutMs("unmeasured", cache) === 120_000, String(suiteTimeoutMs("unmeasured", cache)));
  chk("a suite that is not in the cache at all keeps the floor", suiteTimeoutMs("absent", cache) === 120_000);
  chk("NON-TRIGGER: the limit is never below the floor", suiteTimeoutMs("fast", cache, { floorMs: 5000 }) >= 5000);
  chk("the CLI prints seconds, which is what timeout takes", /^\d+$/.test(cli(["timeout", "x.mjs"]).out.trim()));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
