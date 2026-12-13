/**
 * Every module in `lib/` is reachable from a test, and every export is used.
 *
 * The store audit found the same shape eight times: a metric, a rule, a standard
 * sentence and a test that were supposed to agree and did not. The store surface is
 * now checked mechanically; this is the same check for the rest of the library,
 * because the shape is not specific to stores.
 *
 * Two directions, because each alone is a half-truth:
 *
 *   - a module no test names is a module nobody has run — `model-patterns.mjs` was
 *     a table of cascade dialects with no test, so a pattern could stop matching and
 *     the model gate would report fewer cascades, which reads as a cleaner project;
 *   - an export nothing references is a claim the code does not make —
 *     `ACCEPTANCE_FIELDS` was exported, listed the four ways a decision earns
 *     `accepted`, and the check beside it hardcoded the same four.
 *
 * Deterministic: it reads files, and the corpus is the repo it lives in.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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

function walk(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.name === "node_modules" ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

/** Every name a module exports as a function, const or class. */
function exportsOf(text) {
  return [...text.matchAll(/export (?:async )?function (\w+)|export const (\w+)|export class (\w+)/g)].map((m) => m[1] || m[2] || m[3]);
}

export async function run() {
  const libFiles = walk(path.join(ROOT, "lib")).filter((f) => f.endsWith(".mjs"));
  const testFiles = walk(path.join(ROOT, "test")).filter((f) => f.endsWith(".mjs"));
  const testText = testFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");
  // The whole repo, minus the module itself, is the corpus for "is this export used".
  const allText = [...walk(path.join(ROOT, "lib")), ...testFiles, ...walk(path.join(ROOT, "scripts")), ...walk(path.join(ROOT, "skills"))]
    .filter((f) => /\.(mjs|ts|md|json|sh)$/.test(f))
    .map((f) => {
      try {
        return fs.readFileSync(f, "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");

  console.log("=== 1. every module has an export a test names ===");
  {
    const untested = [];
    for (const file of libFiles) {
      const names = exportsOf(fs.readFileSync(file, "utf8"));
      if (names.length === 0) continue; // a types-only or side-effect module has nothing to name
      if (!names.some((n) => new RegExp(`\\b${n}\\b`).test(testText))) untested.push(`${path.relative(ROOT, file)} (${names.slice(0, 3).join(",")})`);
    }
    chk("no module is unreachable from a test", untested.length === 0, untested.join(" | "));
    chk("and the check saw the library", libFiles.length > 20, String(libFiles.length));
  }

  console.log("=== 2. every export is referenced somewhere ===");
  {
    const dead = [];
    for (const file of libFiles) {
      const text = fs.readFileSync(file, "utf8");
      for (const name of exportsOf(text)) {
        // One occurrence is the declaration itself; anything more is a use.
        const uses = (allText.match(new RegExp(`\\b${name}\\b`, "g")) || []).length;
        if (uses <= 1) dead.push(`${path.relative(ROOT, file)}: ${name}`);
      }
    }
    chk("no export is declared and never used", dead.length === 0, dead.join(" | "));
  }

  console.log("=== 3. a module with a .d.mts declares every export ===");
  {
    const gaps = [];
    for (const file of libFiles) {
      const decl = file.replace(/\.mjs$/, ".d.mts");
      if (!fs.existsSync(decl)) continue;
      const declared = fs.readFileSync(decl, "utf8");
      const missing = exportsOf(fs.readFileSync(file, "utf8")).filter((n) => !new RegExp(`\\b${n}\\b`).test(declared));
      if (missing.length) gaps.push(`${path.basename(decl)}: ${missing.join(",")}`);
    }
    chk("no declaration omits an export", gaps.length === 0, gaps.join(" | "));
  }

  console.log("=== 4. every suite in suites.txt exists, and every test file is listed ===");
  {
    const listed = fs
      .readFileSync(path.join(ROOT, "test", "suites.txt"), "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const missing = listed.filter((s) => !fs.existsSync(path.join(ROOT, "test", s)));
    chk("every listed suite exists", missing.length === 0, missing.join(","));
    // A test file nobody runs is a test that passes forever. The helpers (`harness`,
    // `leaks`, `scratch`, …) are not suites and are excluded by name.
    const helpers = new Set(["harness.mjs", "leaks.mjs", "scratch.mjs", "select.mjs", "resume.mjs", "reentrancy.mjs", "gate-harness.mjs", "setup.sh", "run-all.sh", "run-parallel.sh", "suites.txt"]);
    const unlisted = fs
      .readdirSync(path.join(ROOT, "test"))
      .filter((f) => f.endsWith(".mjs") && !helpers.has(f) && !listed.includes(f));
    chk("every test file is in suites.txt", unlisted.length === 0, unlisted.join(","));
    // The other direction: a file listed twice runs twice. `test-scratch.mjs` was
    // listed twice for months — the same suite, two processes, two chances to be
    // slow, and a duration the parallel scheduler read from whichever finished last.
    const dupes = listed.filter((f, i) => listed.indexOf(f) !== i);
    chk("no suite is listed twice", dupes.length === 0, [...new Set(dupes)].join(","));
    // A fixture written into test/ is invisible to the /tmp leak check, and thirteen
    // `.tmp-ch-*` directories had accumulated there. A leftover in the repo is the
    // same defect as a leftover in /tmp: it is a cleanup nobody ran.
    const strays = fs.readdirSync(path.join(ROOT, "test")).filter((f) => f.startsWith(".tmp-"));
    chk("no fixture is left behind in test/", strays.length === 0, strays.join(","));
  }

  console.log("=== 5. every parameter is consumed by the file it names ===");
  {
    // `consumedBy` is a claim, and it is the one `/asf config` relies on to refuse a
    // knob nothing reads. Two entries named `authority.mjs` while the default was
    // written again in that file as `?? 0.05`, so changing the table changed the
    // documented default and not the behaviour.
    const { PARAMS } = await import("../lib/gates/params.mjs");
    const bad = [];
    for (const [key, p] of Object.entries(PARAMS)) {
      const file = p.consumedBy ? path.join(ROOT, p.consumedBy) : null;
      if (!file || !fs.existsSync(file)) { bad.push(`${key}: consumedBy missing`); continue; }
      const text = fs.readFileSync(file, "utf8");
      const short = key.split(".").pop();
      if (!text.includes(key) && !new RegExp(`\\b${short}\\b`).test(text)) bad.push(`${key}: ${p.consumedBy} never mentions it`);
    }
    chk("every param is read by the file it names", bad.length === 0, bad.join(" | "));
    chk("and the table is not empty", Object.keys(PARAMS).length > 10, String(Object.keys(PARAMS).length));
  }

  console.log("=== 6. every handler the extension registers is wired, and its event is fired ===");
  {
    // The shape the code comments describe twice: "a mechanism that existed and
    // nothing invoked". A `register*` export nobody calls is a handler that never
    // runs, and an event no test fires is a handler no test has driven.
    const entry = fs.readFileSync(path.join(ROOT, "index.ts"), "utf8");
    const extFiles = walk(path.join(ROOT, "lib", "extension")).filter((f) => f.endsWith(".ts"));
    const unwired = [];
    const events = new Set();
    for (const file of extFiles) {
      const text = fs.readFileSync(file, "utf8");
      for (const m of text.matchAll(/export function (register\w+)/g)) if (!entry.includes(m[1])) unwired.push(`${path.basename(file)}: ${m[1]}`);
      for (const m of text.matchAll(/\.on\(\s*"([a-z_]+)"/g)) events.add(m[1]);
    }
    chk("every register* export is called by index.ts", unwired.length === 0, unwired.join(" | "));
    chk("the extension subscribes to events", events.size > 0, String(events.size));
    const unfired = [...events].filter((e) => !new RegExp(`"${e}"`).test(testText));
    chk("every subscribed event is fired by a test", unfired.length === 0, unfired.join(","));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}
