/**
 * The performance gates that read the parameters (P30–P34).
 *
 * Eleven parameters used to resolve perfectly, show a band, calibrate against
 * project measurements — and be read by nothing. A project that set one believed
 * it had changed behaviour. This suite is the proof that each one now changes a
 * verdict, in both directions: the value that fires and the value that clears.
 *
 * The rule the whole family rests on: a gate that examined nothing has not passed.
 * `scanned: 0` renders `no-evidence`, never `pass`, and that is asserted for every
 * gate rather than assumed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  loadPerfEvidence,
  scannedIsPass,
  renderPerfVerdict,
  PERF_DIR,
} from "../lib/gates/perf-evidence.mjs";
import { queryBudgetGate, planScanGate, loadGate } from "../lib/gates/perf-tripwires.mjs";
import { benchGate } from "../lib/gates/bench-gate.mjs";
import { placementGate, resolveTarget, targetGate, judgeAgainstTarget } from "../lib/gates/perf-placement.mjs";
import { PARAMS } from "../lib/gates/defaults.mjs";
import { checkPerfEvidence } from "../lib/gates/dod-checks.mjs";
import { DOD_ITEMS } from "../lib/gates/report.mjs";

const results = [];
const check = (name, cond, detail = "") => {
  results.push({ name, cond });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const section = (s) => console.log(`\n=== ${s} ===`);

// ─── every parameter names a consumer that exists ──────────────────────────
section("every parameter is read by a file that exists");

for (const [key, spec] of Object.entries(PARAMS)) {
  check(`${key} names a consumer`, !!spec.consumedBy, spec.consumedBy || "null");
  if (spec.consumedBy) {
    const abs = path.join(process.cwd(), spec.consumedBy);
    check(`  ${spec.consumedBy} exists`, fs.existsSync(abs));
    if (fs.existsSync(abs)) {
      const src = fs.readFileSync(abs, "utf-8");
      // The consumer must actually mention the parameter. A file that exists but
      // never reads the key is the same lie with a longer path. The match is on the
      // last segment (`falsePositiveBudget`), because a consumer that destructures
      // `budgets.falsePositiveBudget` never spells the dotted key.
      const leaf = key.split(".").pop();
      check(`  ${spec.consumedBy} reads ${key}`, src.includes(key) || src.includes(leaf), src.includes(key) || src.includes(leaf) ? "" : "the key never appears in the file");
    }
  }
}

// ─── query budget ──────────────────────────────────────────────────────────
section("queryBudget — scan.queryBudgetPerRequest");

const qb = (scenarios, budget) => queryBudgetGate(scenarios, { budget });
check("FIRES above the budget", qb([{ scenario: "n+1", queriesPerRequest: 41 }], 20).fired === true);
check("clears below the budget", qb([{ scenario: "ok", queriesPerRequest: 11 }], 20).fired === false);
check("clears exactly at the budget", qb([{ scenario: "edge", queriesPerRequest: 20 }], 20).fired === false);
check("NEGATIVE: the budget is per request, so raising it clears the same scenario",
  qb([{ scenario: "n+1", queriesPerRequest: 41 }], 50).fired === false);
check("NEGATIVE: lowering it fires on a scenario that cleared",
  qb([{ scenario: "ok", queriesPerRequest: 11 }], 10).fired === true);
check("scanned 0 is no-evidence, not a pass", qb([], 20).verdict === "no-evidence");
check("a scenario without a query count is not judged", qb([{ scenario: "x" }], 20).verdict === "no-evidence");
check("an unresolved budget is skipped, not passed", queryBudgetGate([{ scenario: "x", queriesPerRequest: 1 }], {}).verdict === "skipped");

// ─── plan scan ─────────────────────────────────────────────────────────────
section("planScan — scan.fullScanRows");

const ps = (scenarios, threshold) => planScanGate(scenarios, { threshold });
check("FIRES above the threshold", ps([{ scenario: "scan", planRows: 50000 }], 1000).fired === true);
check("clears below the threshold", ps([{ scenario: "seek", planRows: 12 }], 1000).fired === false);
check("clears exactly at the threshold", ps([{ scenario: "edge", planRows: 1000 }], 1000).fired === false);
check("NEGATIVE: raising the threshold clears the same scan", ps([{ scenario: "scan", planRows: 50000 }], 100000).fired === false);
check("NEGATIVE: lowering it fires on a seek", ps([{ scenario: "seek", planRows: 12 }], 10).fired === true);
check("scanned 0 is no-evidence", ps([], 1000).verdict === "no-evidence");

// ─── load linearity ────────────────────────────────────────────────────────
section("load — scale.linearity");

const plateau = { scenario: "plateau", loadSteps: [{ load: 1, throughput: 100 }, { load: 4, throughput: 130 }, { load: 8, throughput: 140 }] };
const linear = { scenario: "linear", loadSteps: [{ load: 1, throughput: 100 }, { load: 2, throughput: 198 }, { load: 4, throughput: 395 }] };
check("FIRES on a plateau", loadGate([plateau], { linearity: 0.7 }).fired === true);
check("clears on linear scaling", loadGate([linear], { linearity: 0.7 }).fired === false);
check("NEGATIVE: a looser threshold clears the plateau", loadGate([plateau], { linearity: 0.1 }).fired === false);
check("NEGATIVE: a tighter threshold fires on linear scaling", loadGate([linear], { linearity: 0.99 }).fired === true);
check("two load steps are not a curve", loadGate([{ scenario: "two", loadSteps: [{ load: 1, throughput: 1 }, { load: 2, throughput: 2 }] }], { linearity: 0.7 }).verdict === "no-evidence");
check("and the reason says why", /two points always fit a line/.test(loadGate([{ scenario: "two", loadSteps: [{ load: 1, throughput: 1 }, { load: 2, throughput: 2 }] }], { linearity: 0.7 }).reasons.join(" ")));
check("scanned 0 is no-evidence", loadGate([], { linearity: 0.7 }).verdict === "no-evidence");

// ─── benchmark ─────────────────────────────────────────────────────────────
section("bench — bench.samples, warmups, significance, effectRatio, loadAverageFactor");

const arms = (n, control = 100, test = 100) => ({
  scenario: "bench",
  bench: {
    control: Array.from({ length: n }, (_, i) => control + (i % 3)),
    test: Array.from({ length: n }, (_, i) => test + (i % 3)),
    interleaved: true,
    warmups: 10,
    loadAverage: 1,
    cores: 8,
  },
});
const benchOpts = { samples: 30, warmups: 10, significance: 0.01, effectRatio: 1.05, loadAverageFactor: 1.0 };

check("clears on unchanged arms", benchGate([arms(30)], benchOpts).verdict === "pass");
check("FIRES on a real slowdown", benchGate([arms(30, 100, 130)], benchOpts).fired === true);
check("NEGATIVE: a looser effect ratio clears the same slowdown",
  benchGate([arms(30, 100, 130)], { ...benchOpts, effectRatio: 1.5 }).fired === false);
check("NEGATIVE: a tighter effect ratio fires on a smaller slowdown",
  benchGate([arms(30, 100, 103)], { ...benchOpts, effectRatio: 1.02 }).fired === true);
// A marginal case: p = 1.7e-2, ratio = 1.052. At alpha 0.01 it is not a regression;
// at alpha 0.5 it is. That is the parameter changing the verdict, in the loose
// direction — the tight direction is the next check.
const marginal = {
  scenario: "marginal",
  bench: {
    control: Array.from({ length: 30 }, (_, i) => 100 + (i % 30)),
    test: Array.from({ length: 30 }, (_, i) => 106 + (i % 30)),
    interleaved: true,
    warmups: 10,
    loadAverage: 1,
    cores: 8,
  },
};
check("a marginal difference does not fire at alpha 0.01", benchGate([marginal], benchOpts).fired === false);
check("NEGATIVE: a looser alpha fires on the same arms",
  benchGate([marginal], { ...benchOpts, significance: 0.5 }).fired === true);
check("NEGATIVE: a tighter alpha clears a case that fired at 0.01",
  benchGate([arms(30, 100, 106)], { ...benchOpts, significance: 1e-12 }).fired === false);

check("too few samples is skipped, not passed", benchGate([arms(10)], benchOpts).verdict === "skipped");
check("and the reason names the sample count", /below the 30/.test(benchGate([arms(10)], benchOpts).reasons.join(" ")));
check("NEGATIVE: lowering the sample requirement lets the same arms through",
  benchGate([arms(10)], { ...benchOpts, samples: 5 }).verdict === "pass");

const fewWarmups = arms(30);
fewWarmups.bench.warmups = 2;
check("too few warmups is skipped", benchGate([fewWarmups], benchOpts).verdict === "skipped");
check("NEGATIVE: lowering the warmup requirement lets it through",
  benchGate([fewWarmups], { ...benchOpts, warmups: 1 }).verdict === "pass");

const busy = arms(30);
busy.bench.loadAverage = 12;
check("a busy machine is skipped, not passed and not failed", benchGate([busy], benchOpts).verdict === "skipped");
check("and the reason says a busy machine has no verdict", /busy machine has none/.test(benchGate([busy], benchOpts).reasons.join(" ")));
check("NEGATIVE: a looser load factor lets the same machine through",
  benchGate([busy], { ...benchOpts, loadAverageFactor: 2.0 }).verdict === "pass");

const sequential = arms(30);
sequential.bench.interleaved = false;
check("a non-interleaved comparison is skipped", benchGate([sequential], benchOpts).verdict === "skipped");
check("NEGATIVE: turning the validity rule off lets it through",
  benchGate([sequential], { ...benchOpts, interleaved: false }).verdict === "pass");

// A scenario that reports only a summary is a claim, not evidence. The validity
// rule decides whether the summary is refused or judged — so the parameter changes
// the verdict, not just the wording.
const summaryOnly = { scenario: "summary", bench: { interleaved: true, warmups: 10, loadAverage: 1, cores: 8, summary: { p: 0.001, ratio: 1.2 } } };
check("a summary-only comparison is refused when raw samples must be retained",
  benchGate([summaryOnly], benchOpts).verdict === "skipped");
check("and the reason says it cannot be audited", /cannot be re-derived/.test(benchGate([summaryOnly], benchOpts).reasons.join(" ")));
check("NEGATIVE: turning that rule off judges the summary instead",
  benchGate([summaryOnly], { ...benchOpts, rawSamplesRetained: false }).fired === true);
const cleanSummary = { scenario: "summary", bench: { interleaved: true, warmups: 10, loadAverage: 1, cores: 8, summary: { p: 0.4, ratio: 1.01 } } };
check("NEGATIVE: and a clean summary passes under the same rule",
  benchGate([cleanSummary], { ...benchOpts, rawSamplesRetained: false }).verdict === "pass");
// The summary path is the one where significance and effect ratio are read directly,
// so it is the path that proves those two parameters are consumed at all.
check("a summary at p=0.001 fires at alpha 0.01", benchGate([summaryOnly], { ...benchOpts, rawSamplesRetained: false }).fired === true);
check("NEGATIVE: a tighter alpha clears the same summary",
  benchGate([summaryOnly], { ...benchOpts, rawSamplesRetained: false, significance: 1e-6 }).fired === false);
check("NEGATIVE: a looser effect ratio clears the same summary",
  benchGate([summaryOnly], { ...benchOpts, rawSamplesRetained: false, effectRatio: 1.5 }).fired === false);
check("NEGATIVE: a tighter effect ratio fires on a summary that cleared",
  benchGate([cleanSummary], { ...benchOpts, rawSamplesRetained: false, effectRatio: 1.001, significance: 0.5 }).fired === true);
check("a scenario with neither samples nor a summary is skipped",
  benchGate([{ scenario: "empty", bench: { interleaved: true, warmups: 10 } }], { ...benchOpts, rawSamplesRetained: false }).verdict === "skipped");

check("scanned 0 is no-evidence", benchGate([], benchOpts).verdict === "no-evidence");

// ─── placement ─────────────────────────────────────────────────────────────
section("perf-placement — perf.cheapBudgetSeconds, perf.scheduledBudgetSeconds");

const place = (scenarios, cheap, deep) => placementGate(scenarios, { cheapBudgetSeconds: cheap, scheduledBudgetSeconds: deep });
check("clears inside the cheap budget", place([{ scenario: "a", tier: "cheap", durationSeconds: 42 }], 60, 900).verdict === "pass");
check("FIRES outside the cheap budget", place([{ scenario: "a", tier: "cheap", durationSeconds: 90 }], 60, 900).fired === true);
check("NEGATIVE: raising the cheap budget clears it", place([{ scenario: "a", tier: "cheap", durationSeconds: 90 }], 120, 900).fired === false);
check("NEGATIVE: lowering the cheap budget fires on a passing scenario", place([{ scenario: "a", tier: "cheap", durationSeconds: 42 }], 30, 900).fired === true);
check("the deep tier has its own budget", place([{ scenario: "b", tier: "deep", durationSeconds: 800 }], 60, 900).verdict === "pass");
check("FIRES when the deep tier is overrun", place([{ scenario: "b", tier: "deep", durationSeconds: 1000 }], 60, 900).fired === true);
check("a scenario with no tier is reported", /declares no tier/.test(place([{ scenario: "c", durationSeconds: 5 }], 60, 900).findings.join(" ")));
check("scanned 0 is no-evidence", place([], 60, 900).verdict === "no-evidence");

// ─── declared target ───────────────────────────────────────────────────────
section("perf.target — the one parameter with no default");

check("the claim's own target wins", resolveTarget({ target: "p95 < 200ms" }, { target: "p95 < 1s" }).origin === "claim");
check("the declared parameter applies when the claim has none", resolveTarget({}, { target: "p95 < 1s" }).origin === "perf.target");
const none = resolveTarget({}, {});
check("NEGATIVE: with neither, the verdict is the literal string, not a pass", none.ok === false && none.verdict === "no-default: needs a declared target", none.verdict);
check("and it says a number ASF invented would be fabricated", /fabricated specification/.test(none.reason));

check("a met target passes", targetGate([{ scenario: "s", target: "p95 < 200ms", measured: { p95: 180 } }], {}).verdict === "pass");
check("a missed target fires", targetGate([{ scenario: "s", target: "p95 < 200ms", measured: { p95: 340 } }], {}).fired === true);
// The claim's own target wins over the parameter — that is the point of the
// precedence. So the parameter's effect is proved on a scenario that declares none.
check("a scenario with no own target is judged against perf.target",
  targetGate([{ scenario: "s", measured: { p95: 340 } }], { target: "p95 < 200ms" }).fired === true);
check("NEGATIVE: raising perf.target clears the same measurement",
  targetGate([{ scenario: "s", measured: { p95: 340 } }], { target: "p95 < 500ms" }).verdict === "pass");
check("NEGATIVE: lowering perf.target fires on a measurement that passed",
  targetGate([{ scenario: "s", measured: { p95: 180 } }], { target: "p95 < 100ms" }).fired === true);
check("and the claim's own target overrides the parameter",
  targetGate([{ scenario: "s", target: "p95 < 200ms", measured: { p95: 340 } }], { target: "p95 < 500ms" }).fired === true);
check("a target with no measurement is unmeasured, not met",
  /unmeasured/.test(targetGate([{ scenario: "s", target: "p95 < 200ms" }], {}).reasons.join(" ")));
check("an unreadable target is reported, not guessed",
  /not a threshold this gate can read/.test(targetGate([{ scenario: "s", target: "make it fast", measured: { p95: 1 } }], {}).findings.join(" ")));

check("ms compares directly", judgeAgainstTarget({ p95: 180 }, "p95 < 200ms") === true);
check("seconds are converted once", judgeAgainstTarget({ p95: 180 }, "p95 < 0.2s") === true);
check("NEGATIVE: and the conversion is not applied twice", judgeAgainstTarget({ p95: 180 }, "p95 < 0.1s") === false);
check("throughput compares in rps", judgeAgainstTarget({ throughput: 600 }, "throughput >= 500 rps") === true);
check("an unreadable target returns null", judgeAgainstTarget({ p95: 180 }, "fast") === null);

// ─── the scanned-zero rule ─────────────────────────────────────────────────
section("valid.scannedZeroIsPass — a check that examined nothing has not passed");

check("scanned 0 does not pass", scannedIsPass(0).pass === false);
check("and says so in words", /has not passed/.test(scannedIsPass(0).reason));
check("scanned > 0 passes", scannedIsPass(3).pass === true);
check("NEGATIVE: the rule is a parameter, and turning it on changes the answer",
  scannedIsPass(0, { scannedZeroIsPass: true }).pass === true);
check("the shipped value is false", PARAMS["valid.scannedZeroIsPass"].general === false);

// ─── evidence loading ──────────────────────────────────────────────────────
section("perf evidence — reading .asf/perf");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "asf-perf-"));
check("a project with no perf directory is not present", loadPerfEvidence(tmp).present === false);
fs.mkdirSync(path.join(tmp, PERF_DIR), { recursive: true });
check("an empty directory is present but has no scenarios", loadPerfEvidence(tmp).present === true && loadPerfEvidence(tmp).scenarios.length === 0);

fs.writeFileSync(path.join(tmp, PERF_DIR, "a.json"), JSON.stringify({ scenario: "search", queriesPerRequest: 41 }));
const loaded = loadPerfEvidence(tmp);
check("a scenario is read", loaded.scenarios.length === 1 && loaded.scenarios[0].scenario === "search");
check("and its file is recorded", loaded.scenarios[0].file === `${PERF_DIR}/a.json`);

fs.writeFileSync(path.join(tmp, PERF_DIR, "bad.json"), "{not json");
check("NEGATIVE: a malformed file is a problem, not a silent skip", loadPerfEvidence(tmp).problems.length === 1);
check("and the problem names the file", /bad\.json/.test(loadPerfEvidence(tmp).problems[0]));

fs.writeFileSync(path.join(tmp, PERF_DIR, "bad.json"), "[1,2,3]");
check("NEGATIVE: an array is not a scenario", loadPerfEvidence(tmp).problems.length === 1);

fs.writeFileSync(path.join(tmp, PERF_DIR, "bad.json"), JSON.stringify({ queriesPerRequest: 5 }));
check("a scenario with no name falls back to the filename", loadPerfEvidence(tmp).scenarios.some((s) => s.scenario === "bad"));

// ─── the DoD item ──────────────────────────────────────────────────────────
section("the DoD item — a project with no evidence is not-applicable, never verified");

const empty = fs.mkdtempSync(path.join(os.tmpdir(), "asf-perf-empty-"));
check("no perf directory is not-applicable", checkPerfEvidence({ root: empty, fs }).state === "not-applicable");

fs.mkdirSync(path.join(empty, PERF_DIR), { recursive: true });
check("an empty directory is not-applicable", checkPerfEvidence({ root: empty, fs }).state === "not-applicable");

fs.writeFileSync(path.join(empty, PERF_DIR, "n+1.json"), JSON.stringify({ scenario: "n+1", queriesPerRequest: 41 }));
const failedEvidence = checkPerfEvidence({ root: empty, fs });
check("NEGATIVE: a failing scenario is not observed, not verified", failedEvidence.state === "unobserved", failedEvidence.state);
check("and the finding names the scenario", /n\+1/.test(failedEvidence.why));

fs.writeFileSync(path.join(empty, PERF_DIR, "n+1.json"), JSON.stringify({ scenario: "n+1", queriesPerRequest: 3 }));
const passedEvidence = checkPerfEvidence({ root: empty, fs });
check("a passing scenario is verified", passedEvidence.state === "verified", passedEvidence.state);
check("and the rendering carries the gate verdicts", /queryBudget/.test(passedEvidence.why));

fs.writeFileSync(path.join(empty, PERF_DIR, "n+1.json"), JSON.stringify({ scenario: "n+1" }));
check("NEGATIVE: a scenario no gate judges is unobserved, not verified",
  checkPerfEvidence({ root: empty, fs }).state === "unobserved");

check("the report has the item", DOD_ITEMS.some((i) => i.id === "perf-evidence"));
check("and it is wired to the check", DOD_ITEMS.find((i) => i.id === "perf-evidence").check === checkPerfEvidence);

fs.rmSync(tmp, { recursive: true, force: true });
fs.rmSync(empty, { recursive: true, force: true });

// ─── rendering ─────────────────────────────────────────────────────────────
section("rendering — a verdict carries its reason");

const rendered = renderPerfVerdict(queryBudgetGate([{ scenario: "n+1", queriesPerRequest: 41 }], { budget: 20 }));
check("a fail renders with a cross", /^✗/.test(rendered), rendered.split("\n")[0]);
check("and names the scenario", /n\+1/.test(rendered));
check("no-evidence renders with a question mark", /^\?/.test(renderPerfVerdict(queryBudgetGate([], { budget: 20 }))));
check("skipped renders with a dash", /^–/.test(renderPerfVerdict(queryBudgetGate([{ scenario: "x", queriesPerRequest: 1 }], {}))));

const failed = results.filter((r) => !r.cond);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log("FAILED: " + failed.map((f) => f.name).join(" | "));
  process.exit(1);
}

export const selfReports = true;
