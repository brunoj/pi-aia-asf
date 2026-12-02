/**
 * The library's enforcement half: every routed standard is a declared obligation,
 * and every declaration points at the rule it enforces.
 *
 * The declaration file says "a test asserts the two agree in both directions (P44)"
 * — and until now no such test existed. This is it:
 *
 *   forward  — every standard the router points at has an obligation;
 *   backward — every standard obligation names a reference file and a section that
 *              really exist, so a declaration cannot outlive the rule it cites;
 *   topical  — the obligation fires on a path in its domain and not on a near-miss;
 *   honest   — the requirement is an artifact ("the change states X"), never a
 *              reading assignment ("read the doc"), because reading is not compliance.
 */
import fs from "node:fs";
import { scratchDir } from "./scratch.mjs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";

import { ROUTES } from "../lib/gates/standards.mjs";
import { loadDeclarations } from "../lib/gates/declarations.mjs";

let pass = 0, fail = 0;
export const selfReports = true;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const loaded = loadDeclarations(ROOT);
const obligations = loaded.obligations.filter((o) => String(o.id).startsWith("standard-"));
const byRef = new Map(obligations.map((o) => [String(o.id).replace(/^standard-/, ""), o]));

console.log("=== 1. forward: every routed standard is declared ===");
chk("the declaration loads", loaded.ok === true, loaded.problems.join("; "));
chk("there is one obligation per routed standard", obligations.length === ROUTES.length, `${obligations.length} vs ${ROUTES.length}`);
for (const r of ROUTES) {
  chk(`${r.ref} has a declared obligation`, byRef.has(r.ref), obligations.map((o) => o.id).join(","));
}

console.log("=== 2. backward: every declaration points at the rule it enforces ===");
for (const o of obligations) {
  const cp = String(o.trace?.codePath || "");
  const [file, section] = cp.split("#");
  const abs = path.join(ROOT, file);
  chk(`${o.id} names a reference that exists`, fs.existsSync(abs), file);
  if (section && fs.existsSync(abs)) {
    const text = fs.readFileSync(abs, "utf8");
    const headings = text.split("\n").filter((l) => l.startsWith("## ")).map((l) => l.slice(3).trim());
    chk(`${o.id} names a section that exists in it`, headings.some((h) => h === section || h.startsWith(section)), `${section} not in ${headings.slice(0, 4).join(" | ")}`);
  } else {
    chk(`${o.id} names a section, not just a file`, Boolean(section), cp);
  }
}

console.log("=== 3. honest: an artifact, never a reading assignment ===");
for (const o of obligations) {
  const req = String(o.requirement);
  chk(`${o.id} asks for an artifact, not a read`, !/^\s*read\b/i.test(req) && !/\bread the\b/i.test(req), req.slice(0, 70));
  chk(`${o.id} is class S (the guard does not execute the signal)`, o.class === "S", String(o.class));
  chk(`${o.id} is must and recurring`, o.priority === "must" && o.recurring === true);
  chk(`${o.id} carries an objective signal`, o.signal && (o.signal.kind === "scan" ? typeof o.signal.pattern === "string" : true), JSON.stringify(o.signal));
}

console.log("=== 4. topical: fires in its domain, silent on a near-miss ===");
// The guard's glob semantics, mirrored: (^|/) then * → [^/]*, ** → .*, anchored at $.
function globToRegExp(glob) {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`(^|/)${escaped}$`);
}
const matches = (o, p) => o.trigger.some((t) => t.startsWith("path-glob:") && globToRegExp(t.slice(10).trim()).test(p));

const CASES = [
  { ref: "06h-security", yes: "src/auth/login.ts", no: "src/components/Button.tsx" },
  { ref: "06j-data-model", yes: "db/migrations/0042_add.sql", no: "src/components/Button.tsx" },
  { ref: "06f-stability", yes: "src/client/http.ts", no: "src/components/Button.tsx" },
  { ref: "06k-performance", yes: "src/cache.ts", no: "src/components/Button.tsx" },
  { ref: "06g-test-design", yes: "test/test-thing.mjs", no: "src/components/Button.tsx" },
  { ref: "07-release", yes: ".github/workflows/ci.yml", no: "src/components/Button.tsx" },
];
for (const c of CASES) {
  const o = byRef.get(c.ref);
  chk(`${c.ref} fires on ${c.yes}`, o && matches(o, c.yes));
  chk(`NEGATIVE: ${c.ref} is silent on ${c.no}`, o && !matches(o, c.no));
}
chk("NEGATIVE: no standard obligation uses the 'always' trigger", obligations.every((o) => !o.trigger.includes("always")));
chk("every standard obligation is path-scoped", obligations.every((o) => o.trigger.every((t) => t.startsWith("path-glob:"))));

console.log("=== 4b. ASF's validator rejects what the guard would drop ===");
{
  const { validateObligation } = await import("../lib/gates/declarations.mjs");
  const base = { ...byRef.get("06h-security") };
  const pcre = validateObligation({ ...base, signal: { kind: "scan", pattern: "(?i)threat" } });
  chk("NEGATIVE: a PCRE-only pattern is refused", pcre.some((p) => /regular expression/.test(p)), pcre.join("; "));
  chk("a JavaScript pattern is accepted", validateObligation(base).length === 0, validateObligation(base).join("; "));
}

console.log("=== 5. the guard agrees, when it is installed ===");
const guardLib = path.join(os.homedir(), ".pi/agent/npm/node_modules/pi-vigilant/lib/obligations.ts");
if (fs.existsSync(guardLib)) {
  try {
    const jiti = createJiti(import.meta.url, { interopDefault: true });
    const guard = await jiti.import(guardLib);
    // The guard reads <agentDir>/obligations.d — install there first, in a temp dir,
    // so this checks the declaration rather than whatever the machine happens to hold.
    const agent = scratchDir("asf-oblig-guard-");
    fs.mkdirSync(path.join(agent, "obligations.d"), { recursive: true });
    fs.copyFileSync(path.join(ROOT, "obligations.d", "aia-asf.json"), path.join(agent, "obligations.d", "aia-asf.json"));
    const r = guard.loadObligations({ extensionDir: path.dirname(path.dirname(guardLib)), agentDir: agent, projectDir: ROOT });
    fs.rmSync(agent, { recursive: true, force: true });
    chk("the guard loads every obligation", r.obligations.length >= 23, `${r.obligations.length}`);
    chk("with no errors", r.errors.length === 0, r.errors.join("; "));
    const auth = guard.applicableObligations(r.obligations, { paths: ["src/auth/login.ts"], tools: ["edit"], areas: [], specText: [] });
    chk("an auth edit triggers the security standard", auth.some((o) => o.id === "standard-06h-security"), auth.map((o) => o.id).join(","));
    const plain = guard.applicableObligations(r.obligations, { paths: ["src/components/Button.tsx"], tools: ["edit"], areas: [], specText: [] });
    chk("NEGATIVE: a plain component triggers no standard obligation", !plain.some((o) => String(o.id).startsWith("standard-")), plain.map((o) => o.id).join(","));
  } catch (e) {
    chk("the guard's loader could be exercised", false, e.message);
  }
} else {
  console.log("  SKIP  the guard is not installed here — ASF works without it");
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
