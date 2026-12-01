/**
 * The Definition of Done item for recorded performance evidence.
 *
 * This is the item that makes the performance parameters real. Before it, eleven
 * parameters resolved perfectly, showed a band, calibrated against project
 * measurements — and were read by nothing. A project that set one believed it had
 * changed behaviour.
 *
 * The gates read `.asf/perf/*.json`; a project with no such directory is
 * not-applicable, never a pass. A gate that examined no scenario is `unobserved`,
 * because a check that examined nothing has not passed.
 */

import { loadPerfEvidence, renderPerfVerdict } from "./perf-evidence.mjs";
import { queryBudgetGate, planScanGate, loadGate } from "./perf-tripwires.mjs";
import { benchGate } from "./bench-gate.mjs";
import { placementGate, targetGate } from "./perf-placement.mjs";
import { resolveAll } from "./defaults.mjs";
import { verified, unobserved, notApplicable, attested } from "./dod-states.mjs";

/** Every perf gate, run over the recorded scenarios with the resolved parameters. */
export function runPerfGates(scenarios, params = resolveAll({})) {
  const value = (k) => params[k].value;
  const zero = value("valid.scannedZeroIsPass");
  return [
    queryBudgetGate(scenarios, { budget: value("scan.queryBudgetPerRequest"), scannedZeroIsPass: zero }),
    planScanGate(scenarios, { threshold: value("scan.fullScanRows"), scannedZeroIsPass: zero }),
    loadGate(scenarios, { linearity: value("scale.linearity"), scannedZeroIsPass: zero }),
    benchGate(scenarios, {
      samples: value("bench.samples"),
      warmups: value("bench.warmups"),
      significance: value("bench.significance"),
      effectRatio: value("bench.effectRatio"),
      loadAverageFactor: value("bench.loadAverageFactor"),
      interleaved: value("valid.interleavedComparison"),
      rawSamplesRetained: value("valid.rawSamplesRetained"),
      scannedZeroIsPass: zero,
    }),
    placementGate(scenarios, {
      cheapBudgetSeconds: value("perf.cheapBudgetSeconds"),
      scheduledBudgetSeconds: value("perf.scheduledBudgetSeconds"),
      scannedZeroIsPass: zero,
    }),
    targetGate(scenarios, { target: value("perf.target"), scannedZeroIsPass: zero }),
  ];
}

export function checkPerfEvidence({ root, fs } = {}) {
  if (!root) return attested("no project root was supplied, so no performance evidence could be read");
  const loaded = loadPerfEvidence(root, fs ? { fs } : {});
  if (!loaded.present) {
    return notApplicable("no .asf/perf directory — this project records no performance evidence, so no performance gate applies");
  }
  if (loaded.problems.length) return unobserved(`performance evidence could not be read: ${loaded.problems.join("; ")}`);
  if (!loaded.scenarios.length) return notApplicable("the performance evidence directory is empty — no scenario was recorded");

  const verdicts = runPerfGates(loaded.scenarios);
  const failed = verdicts.filter((v) => v.verdict === "fail");
  const judged = verdicts.filter((v) => v.verdict === "pass" || v.verdict === "fail");
  const rendered = verdicts.map(renderPerfVerdict).join("\n");

  if (failed.length) return unobserved(`${failed.length} performance gate(s) failed:\n${rendered}`);
  if (!judged.length) {
    return unobserved(
      `${loaded.scenarios.length} scenario(s) recorded but no gate produced a verdict — nothing was checked, so nothing passed:\n${rendered}`,
    );
  }
  return verified(`${judged.length} performance gate(s) passed over ${loaded.scenarios.length} scenario(s):\n${rendered}`);
}
