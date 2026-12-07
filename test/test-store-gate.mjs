/**
 * A store edit owes a store measurement, at every scale.
 *
 * The risk: the completion gate used to let SCALE decide whether a store was
 * examined. A project that only ever ran auto/small runs closed 18 of them on a
 * green suite, with its data model and its indexes never looked at — and its
 * database then saturated a CPU. A one-line change to a query is still a change
 * to a query, so the question is whether the run touched a store, not how big
 * the run was.
 *
 * Non-triggers matter as much: a UI-only run must still settle with no health
 * ceremony, or every small fix is steered toward an audit nobody asked for.
 *
 * Deterministic: a ledger built in memory, no clock, no filesystem, no network.
 */
import { STORE_LEVELS } from "../lib/code-health/rules.mjs";
import { createLedger, sessionFacts } from "../lib/gates/ledger.mjs";
import { decideSettlement } from "../lib/gates/settle.mjs";

let pass = 0, fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

const ROOT = "/p";
const STORE = /store code/;

function health(ledger, { verdict = "pass", skipped = [], root = ROOT } = {}) {
  const r = ledger.append({ kind: "health-run", level: "standard", verdict, scanned: 9, root, skippedMetrics: skipped });
  if (!r.ok) throw new Error(`health entry rejected: ${r.error}`);
}

export async function run() {
  console.log("=== 1. a store run owes a measurement, at small scale ===");
  const none = createLedger();
  const smallStore = sessionFacts(none, { scale: "small", root: ROOT, storeTouched: true });
  chk("a small run that touched a store demands the health gate", smallStore.missing.some((m) => STORE.test(m)), smallStore.missing.join(" | "));
  chk("the gap names the tool the agent can actually call", smallStore.missing.some((m) => m.includes("asf_health")));
  chk("the gap is not a slash command the agent cannot type", !smallStore.missing.some((m) => /\/asf\s+\w+/.test(m)));

  const smallPlain = sessionFacts(none, { scale: "small", root: ROOT, storeTouched: false });
  chk("NEGATIVE: a small run that touched no store demands nothing", !smallPlain.missing.some((m) => STORE.test(m)), smallPlain.missing.join(" | "));

  console.log("=== 2. a measured store run is satisfied ===");
  const measured = createLedger();
  health(measured);
  const ok = sessionFacts(measured, { scale: "small", root: ROOT, storeTouched: true });
  chk("a covering health run with no skipped levels closes the gap", !ok.missing.some((m) => STORE.test(m)), ok.missing.join(" | "));

  console.log("=== 3. a skipped level is not a pass ===");
  const skippedModel = createLedger();
  health(skippedModel, { skipped: ["modelFindings"] });
  const m1 = sessionFacts(skippedModel, { scale: "small", root: ROOT, storeTouched: true });
  chk("a skipped model level is a gap", m1.missing.some((m) => m.includes("modelFindings")), m1.missing.join(" | "));

  const skippedIndex = createLedger();
  health(skippedIndex, { skipped: ["indexCoverage"] });
  const m2 = sessionFacts(skippedIndex, { scale: "small", root: ROOT, storeTouched: true });
  chk("a skipped index-coverage level is a gap", m2.missing.some((m) => m.includes("indexCoverage")), m2.missing.join(" | "));

  // Every store level, not the two the gate used to know about: a level added to
  // the metric registry and not to the settlement rule is a level a run can skip.
  for (const level of STORE_LEVELS) {
    const l = createLedger();
    health(l, { skipped: [level] });
    const f = sessionFacts(l, { scale: "small", root: ROOT, storeTouched: true });
    chk(`a skipped ${level} level is a gap`, f.missing.some((m) => m.includes(level)), f.missing.join(" | "));
  }
  const allSkipped = createLedger();
  health(allSkipped, { skipped: STORE_LEVELS });
  const every = sessionFacts(allSkipped, { scale: "small", root: ROOT, storeTouched: true });
  chk("all nine levels skipped is nine gaps", STORE_LEVELS.every((k) => every.missing.some((m) => m.includes(k))), String(every.missing.length));

  const otherRoot = createLedger();
  health(otherRoot, { root: "/elsewhere" });
  const m3 = sessionFacts(otherRoot, { scale: "small", root: ROOT, storeTouched: true });
  chk("a verdict from another tree does not cover this run", m3.missing.some((m) => STORE.test(m)), m3.missing.join(" | "));

  console.log("=== 4. the settlement blocks, and the existing health rule still blocks ===");
  const blocked = decideSettlement(none, { scale: "small", root: ROOT, storeTouched: true });
  chk("a store run with no measurement is refused", blocked.block === true && blocked.missing.some((m) => STORE.test(m)));

  const settles = decideSettlement(measured, { scale: "small", root: ROOT, storeTouched: true });
  chk("a store run with a covering measurement settles", settles.block === false && settles.missing.length === 0, JSON.stringify(settles.missing));

  const plainSettles = decideSettlement(none, { scale: "small", root: ROOT, storeTouched: false });
  chk("NEGATIVE: a non-store run still settles with no health evidence", plainSettles.block === false && plainSettles.missing.length === 0, JSON.stringify(plainSettles.missing));

  const failing = createLedger();
  health(failing, { verdict: "fail" });
  const failSettle = decideSettlement(failing, { scale: "small", root: ROOT, storeTouched: true });
  chk("a failing health verdict still blocks (no regression on the existing rule)", failSettle.block === true && failSettle.missing.some((m) => /failing verdict|verdict: fail/.test(m)), JSON.stringify(failSettle.missing));

  console.log("=== 5. scale does not change the store rule ===");
  for (const scale of ["small", "standard", "major"]) {
    const s = sessionFacts(none, { scale, root: ROOT, storeTouched: true });
    chk(`a ${scale} run that touched a store is held to it`, s.missing.some((m) => STORE.test(m)));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}
