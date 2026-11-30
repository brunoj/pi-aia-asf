/**
 * RUN SCOPE suite — per-run state must reset when a run opens.
 *
 * Every gate that reads the runtime says "this run":
 *
 *   - "ADR-0004 governs files this run changed and was never read this run"
 *   - "this run changed code an accepted decision governs and never cited it"
 *   - "a web change this run needs browser verification"
 *
 * But the state behind those sentences was per-PROCESS and nothing reset it. So a
 * decision cited in run A satisfied run B's decision floor, a decision read in run A
 * counted as read in run B, and a web touch in run A demanded browser evidence for a
 * run that had touched no web at all — a gap the agent could not close because there
 * was nothing to verify.
 *
 * Two things are pinned here: the reset clears the fields the gates call per-run, and
 * `openAutoRun` actually calls it (a reset nobody calls is the same bug with a nicer
 * name — the `impactStated` shape).
 *
 * Deliberately NOT reset, and pinned so nobody "fixes" it: `tracked` (a claimed work
 * item belongs to the session's work, not to whichever run is open) and the re-anchor
 * pacing counters (they pace the session).
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { createJiti } from "jiti";

process.env.ASF_STATE_ROOT = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || "/tmp"), "asf-run-scope-"));
process.on("exit", () => {
  try {
    fs.rmSync(process.env.ASF_STATE_ROOT, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { runtime, resetRuntimeRun } = await jiti.import(path.join(ROOT, "lib/extension/runtime.ts"));
const { resetRunScoped } = await jiti.import(path.join(ROOT, "lib/extension/gate-state.ts"));

let pass = 0;
let fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) {
    console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`);
    pass++;
  } else {
    console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`);
    fail++;
  }
};

// ─── 1. The reset clears what the gates call per-run ───────────────────────
console.log("\n── 1. resetRuntimeRun clears the per-run fields");
runtime.decisionsRead = ["ADR-0001"];
runtime.decisionsCited = ["ADR-0002"];
runtime.decisionsRecorded = ["ADR-0011"];
runtime.decisionsSuperseded = ["ADR-0004"];
runtime.decisionsRecordedText = "ADR-0004 still holds";
runtime.decisionsSteered = ["ADR-0005"];
runtime.browserCalls = [{ tool: "browser_navigate", at: 1 }];
runtime.backfillOffered = true;
runtime.blindMutations = 7;
runtime.blindNudged = true;
runtime.steerFires = { subset: 1 };
runtime.reanchorsThisRun = 3;
runtime.tracked = { items: [{ id: "BMX-1", status: "open" }], waits: [] };
resetRuntimeRun();
chk("decisions read this run are cleared", runtime.decisionsRead.length === 0);
chk("decisions cited this run are cleared", runtime.decisionsCited.length === 0);
chk("decisions recorded this run are cleared", runtime.decisionsRecorded.length === 0);
chk("decisions superseded this run are cleared", runtime.decisionsSuperseded.length === 0);
chk("the recorded text is cleared", runtime.decisionsRecordedText === "");
chk("the one-steer-per-decision ledger is cleared", runtime.decisionsSteered.length === 0);
chk("browser calls from the previous run are cleared", runtime.browserCalls.length === 0);
chk("the backfill offer is re-armed", runtime.backfillOffered === false);
chk("the blind-edit counter is cleared", runtime.blindMutations === 0 && runtime.blindNudged === false);
chk("the steer budget is cleared", Object.keys(runtime.steerFires).length === 0);
chk("the re-anchor count is cleared", runtime.reanchorsThisRun === 0);

// ─── 2. What must NOT be reset ─────────────────────────────────────────────
console.log("\n── 2. session-scoped state survives the reset");
chk("a claimed work item survives — it belongs to the session's work, not the run",
  runtime.tracked.items.length === 1 && runtime.tracked.items[0].id === "BMX-1");

// ─── 3. The web flag ───────────────────────────────────────────────────────
console.log("\n── 3. resetRunScoped clears the web touch");
resetRunScoped();
chk("a web touch from the previous run does not demand browser evidence for this one",
  (await jiti.import(path.join(ROOT, "lib/extension/gate-state.ts"))).webTouched === false);

// ─── 4. The wiring: openAutoRun must actually call it ─────────────────────
console.log("\n── 4. openAutoRun calls the reset");
const sf = ts.createSourceFile("run.ts", fs.readFileSync(path.join(ROOT, "lib/extension/run.ts"), "utf-8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const calls = new Set();
(function walk(node) {
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) calls.add(node.expression.text);
  ts.forEachChild(node, walk);
})(sf);
chk("openAutoRun calls resetRuntimeRun()", calls.has("resetRuntimeRun"));
chk("openAutoRun calls resetRunScoped()", calls.has("resetRunScoped"));

console.log(`\n${pass} passed, ${fail} failed`);
export default fail === 0;
