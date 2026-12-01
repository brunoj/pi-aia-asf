/**
 * Where performance evidence comes from, and what "nothing was checked" means.
 *
 * ASF is a coding harness: it cannot measure a project's query counts, load curve
 * or benchmark samples itself. So the gates read **recorded evidence** the project
 * writes to `.asf/perf/<scenario>.json`, and refuse when there is none. That is the
 * same claim/evidence split as everywhere else in ASF — a number the agent typed
 * into a report is a claim, a number in a file the project produced is evidence.
 *
 * The scenario shape is deliberately flat and boring, because a gate that needs a
 * schema to be understood is a gate nobody fills in:
 *
 *   {
 *     "scenario": "search endpoint",
 *     "tier": "cheap" | "deep",              // which budget it is charged against
 *     "kind": "latency" | "throughput" | "regression",
 *     "target": "p95 < 200ms",               // falls back to perf.target
 *     "percentile": "p95", "load": "200 concurrent users",
 *     "samples": 30, "environment": "CI, 4 cores", "labOrField": "lab",
 *     "measured": { "p95": 180 },
 *     "durationSeconds": 42,                 // what the tier budget is spent on
 *     "queriesPerRequest": 11,
 *     "planRows": 50000,
 *     "loadSteps": [{ "load": 1, "throughput": 100 }],
 *     "bench": { "control": [...], "test": [...], "interleaved": true,
 *                "warmups": 10, "loadAverage": 2.1, "cores": 8 }
 *   }
 *
 * Every field is optional; a gate only judges the scenarios that carry its field.
 * That is what makes `scanned` meaningful: it is the count of scenarios a gate
 * actually looked at, and a gate that looked at none has not passed.
 */

import fsDefault from "node:fs";
import path from "node:path";

export const PERF_DIR = ".asf/perf";

/**
 * Read every scenario file. A malformed file is a problem, never a silent skip —
 * a scenario that cannot be parsed is a scenario whose gate did not run.
 */
export function loadPerfEvidence(root, { fs = fsDefault } = {}) {
  const dir = path.join(root, PERF_DIR);
  if (!fs.existsSync(dir)) {
    return { scenarios: [], problems: [], dir, present: false };
  }
  const problems = [];
  const scenarios = [];
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  } catch (e) {
    return { scenarios: [], problems: [`${dir}: could not be read (${e.message})`], dir, present: true };
  }
  for (const f of files) {
    const abs = path.join(dir, f);
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(abs, "utf8"));
    } catch (e) {
      problems.push(`${PERF_DIR}/${f}: could not be parsed (${e.message})`);
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      problems.push(`${PERF_DIR}/${f}: must be a JSON object describing one scenario`);
      continue;
    }
    scenarios.push({ ...parsed, scenario: parsed.scenario || f.replace(/\.json$/, ""), file: `${PERF_DIR}/${f}` });
  }
  return { scenarios, problems, dir, present: true };
}

/**
 * The rule that a check which examined nothing has not passed.
 *
 * `valid.scannedZeroIsPass` is a non-adaptive validity constant and its value is
 * `false` — but a constant nothing reads is decoration. Every gate in this family
 * routes its `scanned` count through here, so the rule is enforced in one place
 * and a project cannot calibrate its way out of it.
 */
export function scannedIsPass(scanned, { scannedZeroIsPass = false } = {}) {
  if (scanned > 0) return { pass: true, reason: `${scanned} scenario(s) examined` };
  if (scannedZeroIsPass) return { pass: true, reason: "scanned 0, and this project allows that to count as a pass" };
  return {
    pass: false,
    reason: "scanned 0 — a check that examined nothing has not passed, and this is reported rather than read as clean",
  };
}

/**
 * The uniform verdict every perf gate returns.
 *
 * `verdict` is one of:
 *   pass        — every scenario it examined was within its limit
 *   fail        — at least one scenario was not
 *   no-evidence — nothing carried the field this gate judges
 *   skipped     — the conditions for a verdict were not met (busy machine, too few samples)
 *
 * `skipped` is neither pass nor fail on purpose: reporting one would be fabrication,
 * and passing would hide that nothing was checked.
 */
export function perfVerdict({ gate, verdict, scanned, findings = [], reasons = [] }) {
  // `fired` is the gate-harness contract (P44): every gate demonstrates an input
  // that makes it fire and one that must not. A verdict of `fail` is that fire.
  return { gate, verdict, fired: verdict === "fail", scanned, findings, reasons };
}

/** A gate that found nothing to judge. Never a pass. */
export function noEvidence(gate, what) {
  return perfVerdict({
    gate,
    verdict: "no-evidence",
    scanned: 0,
    reasons: [`no scenario carries ${what} — nothing was checked, so nothing passed`],
  });
}

/** Render one verdict as a line the delivery report can carry. */
export function renderPerfVerdict(v) {
  const mark = { pass: "✓", fail: "✗", "no-evidence": "?", skipped: "–" }[v.verdict] || "?";
  const head = `${mark} ${v.gate}: ${v.verdict} (${v.scanned} scenario(s))`;
  const detail = [...v.findings, ...v.reasons].map((r) => `\n    ${r}`).join("");
  return head + detail;
}
