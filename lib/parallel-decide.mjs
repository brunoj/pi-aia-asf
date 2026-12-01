/**
 * The serial-or-parallel decision, driven by the plan's own work-package table.
 *
 * Split out of `parallel-estimate.mjs` (0.21.21): the estimator is a pure function
 * over packages, and this is the part that reads a plan and prints a verdict. Keeping
 * them together pushed the file past the limit ASF enforces on everyone else.
 *
 * `06d-delegation.md` tells the agent to run this. It used to say
 * `node lib/parallel-estimate.mjs` and that module had no entry point, so the
 * documented command printed nothing and exited 0 — silence where a verdict should
 * be, which is worse than no command because it looks like it ran.
 */

import { estimateParallelism } from "./parallel-estimate.mjs";

/**
 * The CLI the reference doc tells the agent to run.
 *
 * `06d-delegation.md` said `node lib/parallel-estimate.mjs` and the module had no
 * entry point, so the documented command printed nothing and exited 0 — an agent
 * following the doc got silence where a verdict should be. A documented command that
 * produces no output is worse than no command: it looks like it ran.
 *
 * It reads the work-package table out of the plan (`05-plan.md`'s "Work packages &
 * dependencies" section), because that is where the doc says to fill it in. A plan
 * with no table is a serial verdict with the reason, never an error.
 */
export function parseWorkPackages(markdown) {
  // `$` in multiline mode matches before EVERY newline, so `(?=^##\s|$)` stopped at the
  // first end-of-line and the section was one blank line. `(?![\s\S])` is the real end.
  const section = /^##\s+Work packages[\s\S]*?(?=\n##\s|(?![\s\S]))/m.exec(String(markdown || ""));
  if (!section) return { packages: [], why: "the plan has no 'Work packages & dependencies' section" };
  const rows = section[0].split("\n").filter((l) => /^\|\s*P\d+\s*\|/.test(l));
  const packages = [];
  for (const row of rows) {
    const cells = row.split("|").slice(1, -1).map((c) => c.trim());
    const [id, , files, , , depends, minutes] = cells;
    packages.push({
      id,
      files: files ? files.split(/[,;]/).map((f) => f.trim()).filter(Boolean) : [],
      dependsOn: depends && depends !== "—" && depends !== "-" ? depends.split(/[,;]/).map((d) => d.trim()).filter(Boolean) : [],
      minutes: Number(minutes) || 0,
    });
  }
  return { packages, why: packages.length ? "" : "the work-package table has no rows" };
}

/** Read the plan, decide, print. Exported so a test can drive it without a process. */
export function parallelVerdict({ planText, maxConcurrent = 3 } = {}) {
  const { packages, why } = parseWorkPackages(planText);
  if (!packages.length) {
    return { verdict: "serial", reasons: [why || "no work packages declared"], packages: 0 };
  }
  const est = estimateParallelism({ packages, maxConcurrent });
  return { ...est, packages: packages.length };
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const root = process.cwd();
  const candidates = [path.join(root, ".asf", "PLAN.md"), path.join(root, "PLAN.md")];
  const plan = candidates.find((p) => fs.existsSync(p));
  const out = parallelVerdict({ planText: plan ? fs.readFileSync(plan, "utf8") : "" });
  console.log(JSON.stringify(out, null, 2));
  if (!plan) console.error(`no plan found at ${candidates.join(" or ")}`);
}
