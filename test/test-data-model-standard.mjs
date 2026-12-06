/**
 * The data-model standard must say what the gate enforces, and what it cannot.
 *
 * The risk: 06j's DoD had nine items — ownership, cascade, rebuild-by-delete,
 * invariants, identity, deletion, health, non-effect tests — and none of them
 * mentioned an index. An agent pointed at 06j by the routing steer read a
 * document about who owns a row when the parent dies, and nothing about what the
 * query scans. That is how a project can have perfect ownership declarations and
 * a database at hundreds of percent CPU.
 *
 * The other risk is the opposite: a standard that promises more than the gate
 * checks, or a DoD that demands an index for every query — a twelve-row settings
 * table would then be a violation, and people waive rules that fire on nonsense.
 *
 * Deterministic: reads one shipped reference file and one index line.
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const REF = path.join(ROOT, "skills/aia-asf/references/06j-data-model.md");
const SKILL = path.join(ROOT, "skills/aia-asf/SKILL.md");

let pass = 0, fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

export async function run() {
  const text = fs.readFileSync(REF, "utf8");
  const skill = fs.readFileSync(SKILL, "utf8");
  const dod = text.slice(text.indexOf("## 6. Definition of Done"), text.indexOf("## 7. Who enforces"));
  const m9 = text.slice(text.indexOf("**M9 —"), text.indexOf("## 4. Legitimate exceptions"));

  console.log("=== 1. the standard has an access-path rule ===");
  chk("M9 exists", m9.length > 0);
  chk("M9 is about the access path", /access path/i.test(m9));
  chk("M9 names ESR", /ESR/.test(m9));
  chk("M9 states the ESR order explicitly", /Equality fields first, then the sort field, then the range/i.test(m9));
  chk("M9 states the order", /equality/i.test(m9) && /sort/i.test(m9) && /range/i.test(m9));
  chk("M9 names the ERS exception", /ERS/.test(m9));
  chk("the exception is measured, not assumed", /measured/i.test(m9));
  chk("M9 says coverage is not shape", /coverage\s+is not shape/i.test(m9));
  chk("M9 names the plan as the proof", /explain/i.test(m9));
  chk("M9 says an empty table proves nothing", /empty table/i.test(m9));

  console.log("=== 2. the DoD carries it ===");
  chk("the DoD names an index", /index/i.test(dod));
  chk("the DoD names ESR", /ESR/.test(dod));
  chk("the DoD names the waiver", /asf-perf-accept/.test(dod));
  chk("the DoD names the plan assertion", /explain|EXPLAIN/.test(dod));
  chk("the DoD names the in-memory sort", /in-memory sort/i.test(dod));

  console.log("=== 3. non-triggers: a rule that fires on everything is waived wholesale ===");
  chk("the index item allows a declared cold query", /or carries\s+`asf-perf-accept/.test(dod.replace(/\n\s+/g, " ")));
  chk("the plan item allows a declared cold query", /declared cold with a reason/i.test(dod));
  chk("the DoD does not demand an index unconditionally", !/Every collection or table the change reads has an index\.\s*$/.test(dod));

  console.log("=== 4. the earlier rules are still there (non-effect) ===");
  for (const rule of ["M1", "M2", "M3", "M4", "M5", "M6", "M7", "M8"]) {
    chk(`${rule} still present`, text.includes(`**${rule} —`));
  }
  chk("the ownership DoD items survive", /classified \(composition/.test(dod) && /rebuild-by-delete/.test(dod));
  chk("the n/a escape survives", /n\/a: no persistence touched/.test(dod));

  console.log("=== 5. the standard says who checks what ===");
  chk("it names the indexCoverage metric", /indexCoverage/.test(text));
  chk("it names the planAssertion metric", /planAssertion/.test(text));
  chk("SKILL.md's model DoD names the plan assertion", /a test asserts its query plan/.test(skill));
  chk("it names ADR-0011", /ADR-0011/.test(text));
  chk("it says shape is not checkable from source", /not checkable from source/i.test(text));

  console.log("=== 6. the index agrees with the file ===");
  chk("SKILL.md lists M1-M9", /M1-M9/.test(skill));
  chk("SKILL.md's model DoD names the index", /every entity it reads has an index/.test(skill));
  chk("SKILL.md's model DoD names the access model", /access model is declared/.test(skill));
  chk("SKILL.md's model DoD names the structure decision", /recorded structure decision/.test(skill));
  chk("SKILL.md's model DoD names the migration shape", /expand-migrate-contract/.test(skill));

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}
