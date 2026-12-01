/**
 * Preflight: the two-second failure that replaces a 340-second one.
 *
 * The failure this exists for: `npm run release` failed twice with
 * `Unknown system error -122` on `write` — EDQUOT, from a full /tmp. Each attempt
 * had already run the full 340 s suite before reaching a wall that had nothing to
 * do with the code.
 *
 * The checks that matter most here are the ones about NOT passing: a check that
 * does not apply must not read as verified, and a probe that throws must not read
 * as healthy.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";

import {
  DEFAULT_NEED,
  NEED,
  collectFacts,
  evaluatePreflight,
  preflightReport,
  diskFacts,
} from "../lib/preflight.mjs";

let pass = 0, fail = 0;
export const selfReports = true;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};
const section = (s) => console.log(`\n=== ${s} ===`);

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const MB = 1024 * 1024;

/** Facts for a machine that is ready, so each test changes exactly one thing. */
const healthy = (over = {}) => ({
  tmpdir: "/tmp",
  freeBytes: 2 * 1024 * MB,
  freeInodes: 100_000,
  dirty: false,
  dirtyFiles: 0,
  whoami: "bruno_aia",
  registryOk: true,
  ...over,
});

section("1. a healthy machine passes, and says which checks ran");

const ok = evaluatePreflight(healthy(), {});
chk("the suite preflight passes", ok.ok === true, JSON.stringify(ok.problems));
chk("it ran disk and inodes", ok.ran.join(",") === "disk,inodes", ok.ran.join(","));
chk("NEGATIVE: it did NOT run the release-only checks", !ok.ran.includes("npm-auth") && !ok.ran.includes("git-clean"));
chk("the report is empty when it passes", preflightReport(ok) === "");

const rel = evaluatePreflight(healthy(), { release: true });
chk("the release preflight runs all five", rel.ran.join(",") === "disk,inodes,git-clean,npm-auth,registry", rel.ran.join(","));
chk("and passes on a healthy machine", rel.ok === true, JSON.stringify(rel.problems));

section("2. each check fails on its own, and names the cause");

const lowDisk = evaluatePreflight(healthy({ freeBytes: 10 * MB }), {});
chk("a full disk fails the preflight", lowDisk.ok === false);
chk("the problem is the disk", lowDisk.problems[0].check === "disk", JSON.stringify(lowDisk.problems));
chk("the detail states both numbers", /10 MB free/.test(lowDisk.problems[0].detail) && /128 MB/.test(lowDisk.problems[0].detail), lowDisk.problems[0].detail);
chk("the remedy names the usual cause", /leaked test dirs/.test(lowDisk.problems[0].remedy), lowDisk.problems[0].remedy);

const lowInodes = evaluatePreflight(healthy({ freeInodes: 10 }), {});
chk("exhausted inodes fail the preflight", lowInodes.ok === false && lowInodes.problems[0].check === "inodes", JSON.stringify(lowInodes.problems));

const dirty = evaluatePreflight(healthy({ dirty: true, dirtyFiles: 3 }), { release: true });
chk("a dirty tree fails the release preflight", dirty.ok === false && dirty.problems[0].check === "git-clean", JSON.stringify(dirty.problems));
chk("the detail counts the changes", /3 uncommitted/.test(dirty.problems[0].detail), dirty.problems[0].detail);
chk("NEGATIVE: a dirty tree does NOT fail the suite preflight", evaluatePreflight(healthy({ dirty: true }), {}).ok === true);

const noAuth = evaluatePreflight(healthy({ whoami: "" }), { release: true });
chk("a missing npm login fails the release preflight", noAuth.ok === false && noAuth.problems[0].check === "npm-auth", JSON.stringify(noAuth.problems));
chk("NEGATIVE: a missing npm login does NOT fail the suite preflight", evaluatePreflight(healthy({ whoami: "" }), {}).ok === true);

const noRegistry = evaluatePreflight(healthy({ registryOk: false }), { release: true });
chk("an unreachable registry fails the release preflight", noRegistry.ok === false && noRegistry.problems[0].check === "registry", JSON.stringify(noRegistry.problems));

section("3. every problem is reported, not just the first");

const broken = evaluatePreflight(healthy({ freeBytes: 1, freeInodes: 1, dirty: true, whoami: "", registryOk: false }), { release: true });
chk("all five problems are listed", broken.problems.length === 5, String(broken.problems.length));
chk("the report lists each one", broken.problems.map((p) => p.check).join(",") === "disk,inodes,git-clean,npm-auth,registry");
chk("one retry can fix them all, because none is hidden behind another", broken.problems.every((p) => p.remedy.length > 0));

section("4. a probe that throws is NOT a pass");

const threw = collectFacts({ whoami: () => { throw new Error("npm not found"); } });
chk("a throwing probe leaves the fact unverified", threw.whoami === "", JSON.stringify(threw.whoami));
chk("and an unverified fact fails the check that needs it", evaluatePreflight(threw, { release: true }).problems.some((p) => p.check === "npm-auth"));
chk("NEGATIVE: the same unverified fact is harmless when the check does not apply", evaluatePreflight(threw, {}).ok === true);

section("5. the disk facts are real, not assumed");

const real = diskFacts();
chk("freeBytes is a number", typeof real.freeBytes === "number" && real.freeBytes > 0, String(real.freeBytes));
chk("freeInodes is a number", typeof real.freeInodes === "number" && real.freeInodes > 0, String(real.freeInodes));
chk("it names the directory it measured", real.tmpdir.length > 0, real.tmpdir);
const missing = diskFacts("/definitely/not/a/directory");
chk("NEGATIVE: an unmeasurable filesystem reports zero, not a pass", missing.freeBytes === 0 && missing.freeInodes === 0);

section("6. the thresholds are stated, not magic");

chk("the suite bar is a real number of bytes", DEFAULT_NEED.freeBytes >= 64 * MB, String(DEFAULT_NEED.freeBytes));
chk("the release bar is higher than the suite bar", NEED.release.freeBytes > NEED.suite.freeBytes, `${NEED.suite.freeBytes} vs ${NEED.release.freeBytes}`);
chk("the suite bar is low enough not to refuse a healthy machine", NEED.suite.freeBytes <= 256 * MB, String(NEED.suite.freeBytes));
chk("a caller can raise the bar", evaluatePreflight(healthy({ freeBytes: 600 * MB }), {}, { freeBytes: 1024 * MB }).ok === false);
chk("a release needs more disk than a suite run", evaluatePreflight(healthy({ freeBytes: 200 * MB }), { release: true }).problems.some((p) => p.check === "disk"));
chk("NEGATIVE: the same machine passes the suite bar", evaluatePreflight(healthy({ freeBytes: 200 * MB }), {}).ok === true);
chk("and lower it", evaluatePreflight(healthy({ freeBytes: 600 * MB }), {}, { freeBytes: 100 * MB }).ok === true);

section("7. the CLI is the one the pipeline calls");

const run = (args) => {
  try {
    return { code: 0, out: execFileSync(process.execPath, ["scripts/preflight.mjs", ...args], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (e) {
    return { code: e.status, out: String(e.stderr || "") };
  }
};
const suite = run([]);
chk("the suite preflight exits 0 on this machine", suite.code === 0, suite.out.slice(0, 120));
chk("and says which checks it ran", /preflight ok — disk, inodes/.test(suite.out), suite.out.trim());

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
