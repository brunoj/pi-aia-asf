#!/usr/bin/env node
/**
 * Preflight CLI: `node scripts/preflight.mjs [--release]`.
 *
 * Exits 0 when the machine can run the work, 1 with a named cause when it
 * cannot. run-all.sh calls it before the suite; release.sh calls it with
 * --release before anything is versioned, tagged or published.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { collectFacts, evaluatePreflight, preflightReport, NEED } from "../lib/preflight.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const release = process.argv.includes("--release");

/** `npm whoami` — the only reliable statement that publishing will work. */
function npmWhoami() {
  try {
    return execFileSync("npm", ["whoami"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/** Uncommitted changes, counted rather than described. */
function gitDirty() {
  try {
    const out = execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" });
    return out.split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

/** The registry answering at all — a HEAD on the package's own packument. */
async function registryReachable() {
  try {
    const res = await fetch("https://registry.npmjs.org/pi-aia-asf", {
      method: "HEAD",
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// The registry probe is the one fact that needs awaiting, so it is resolved
// before collection. Passing the resolved value instead of a function made
// collectFacts call a boolean, swallow the TypeError, and report the registry
// as unreachable — a preflight that fails on a healthy machine is worse than
// no preflight, so the probe shape is explicit here.
const registryOk = await registryReachable();

const facts = collectFacts(
  {
    dirty: () => gitDirty() > 0,
    dirtyFiles: gitDirty,
    whoami: npmWhoami,
    registryOk: () => registryOk,
  },
  // The probe writes the bytes this bar needs, so it must know which bar.
  { need: release ? NEED.release : NEED.suite },
);

const result = evaluatePreflight(facts, { release });
const report = preflightReport(result);
if (report) {
  console.error(report);
  process.exit(1);
}
console.log(`preflight ok — ${result.ran.join(", ")}`);
