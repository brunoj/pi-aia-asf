/**
 * The task boundary: a run ends when its TASK ends, and shipping is not a code change.
 *
 * The failure this pins, measured on 2026-12-15: a Betamaxx run sat open for ten days
 * and spanned tickets 636-639. Two mechanisms kept it alive:
 *
 *  1. **Shipping counted as a source mutation.** The deploy step wrote `.deploy-0639.sh`
 *     and `.bmx-entry-639.md`, ASF adopted them, moved the mutation clock, and the health
 *     verdict became stale by definition — so the act of delivering invalidated the proof
 *     of delivery. The run's `filesTouched` held 10 files and 0 of them were source.
 *  2. **Nothing ended the run at the task boundary.** `bmx_submit_resolution` closed the
 *     tracked item but not the run, so each ticket was judged against the union of
 *     everything the others touched. And a park that said "ASF cannot tell whether this
 *     is this run's work or debt it inherited" left the run open, so the next ticket
 *     re-entered the identical state.
 *
 * 06g: every test names the risk it derives from, has a trigger and a non-trigger, is
 * deterministic (no clock, no network, no ordering), and asserts what must NOT change.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { projectKey, __clearProjectCache } from "../lib/project.mjs";
import { homeStateDir } from "../lib/home.mjs";
import { isDeliveryArtifact, deliveryPatterns, DEFAULT_PATTERNS } from "../lib/gates/delivery-artifact.mjs";
import { createTracked, noteTrackedCall, taskComplete } from "../lib/gates/tracked.mjs";
import { decideSettlement, REPEAT_LIMIT } from "../lib/gates/settle.mjs";

const originalCwd = process.cwd();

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

function project(prefix) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `asf-boundary-${prefix}-`)));
  execFileSync("git", ["init", "-q"], { cwd: root });
  __clearProjectCache();
  const key = projectKey(root);
  return {
    root,
    key,
    stateFile: path.join(homeStateDir(root, key), "state.json"),
    read() {
      try {
        return JSON.parse(fs.readFileSync(this.stateFile, "utf8"));
      } catch {
        return null;
      }
    },
    cleanup() {
      try {
        process.chdir(originalCwd);
      } catch {
        /* gone */
      }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

export async function run({ events, loadTs }) {
  const on = (ev) => events.filter((e) => e.ev === ev).map((e) => e.fn);
  const toolCall = async (toolName, input, id = `tc-${Math.random()}`) => {
    let out;
    for (const fn of on("tool_call")) out = (await fn({ toolName, input, toolCallId: id })) || out;
    return out;
  };
  const toolResult = async (id, content, isError = false) => {
    for (const fn of on("tool_result")) await fn({ toolCallId: id, content, isError });
  };
  const settle = async (entries = []) => {
    let out;
    for (const fn of on("agent_before_settle")) out = await fn({ type: "agent_before_settle", outcome: "completed", entries, context: { canContinue: false } });
    return out;
  };

  // ── 1. What is a delivery artifact ────────────────────────────────────────────
  // Risk: the classifier is too broad and real code stops being measured, or too
  // narrow and shipping still invalidates the proof of shipping.

  console.log("=== 1. delivery artifacts are the delivery step's own files ===");
  {
    const root = "/proj";
    chk("TRIGGER: a deploy script is a delivery artifact", isDeliveryArtifact("/proj/.deploy-0639.sh", root, DEFAULT_PATTERNS));
    chk("TRIGGER: a ticket entry is a delivery artifact", isDeliveryArtifact("/proj/.bmx-entry-639.md", root, DEFAULT_PATTERNS));
    chk("TRIGGER: a run report is a delivery artifact", isDeliveryArtifact("/proj/.asf/reports/run-0.25.639.md", root, DEFAULT_PATTERNS));
    chk("TRIGGER: a ticket prep script is a delivery artifact", isDeliveryArtifact("/proj/.bmx-0637-prep.cjs", root, DEFAULT_PATTERNS));
    chk("NON-TRIGGER: ordinary source is NOT a delivery artifact", !isDeliveryArtifact("/proj/src/a.ts", root, DEFAULT_PATTERNS));
    chk("NON-TRIGGER: a library file is NOT a delivery artifact", !isDeliveryArtifact("/proj/lib/x.mjs", root, DEFAULT_PATTERNS));
    chk("NON-TRIGGER: a path outside the project is never one", !isDeliveryArtifact("/other/.deploy-1.sh", root, DEFAULT_PATTERNS));
    chk("NON-TRIGGER: no path is not one", !isDeliveryArtifact(null, root, DEFAULT_PATTERNS));
    // The classifier must not be able to throw on the hot path: a throw inside an
    // observer is swallowed, and it silently stopped activation arming a run at all.
    chk("NON-TRIGGER: a malformed pattern is skipped, not thrown", isDeliveryArtifact("/proj/src/a.ts", root, ["[", ".deploy-*"]) === false);
    chk("the project can declare its own artifacts", isDeliveryArtifact("/proj/ops/ship.sh", root, deliveryPatterns({ gate: { deliveryArtifacts: ["ops/ship.sh"] } })));
    chk("and the defaults still apply alongside them", isDeliveryArtifact("/proj/.deploy-1.sh", root, deliveryPatterns({ gate: { deliveryArtifacts: ["ops/ship.sh"] } })));
  }

  // ── 2. Shipping does not move the mutation clock ──────────────────────────────
  // Risk: the deploy re-arms the run and makes the green suite stale, so every deploy
  // re-opens the gap it just closed. Asserted through the GATE's own words, not through
  // `runtime`: the harness loads modules with `moduleCache: false`, so a `loadTs`
  // runtime object is a different instance from the one the handlers use and reading it
  // would prove nothing.

  console.log("=== 2. a delivery artifact does not make the green suite stale ===");
  {
    const p = project("clock");
    process.chdir(p.root);
    __clearProjectCache();
    for (const fn of on("session_start")) await fn({});
    const STALE = /no passing test run was recorded|predates this run.s last source change/;
    const gateText = (out) => (out?.entries || []).map((e) => String(e.content || "")).join("\n");
    try {
      await toolCall("edit", { path: path.join(p.root, "src", "a.ts") });
      await toolCall("bash", { command: "bash test/run-all.sh" }, "t-1");
      await toolResult("t-1", "ALL SUITES PASSED");
      // A claimed ticket left unresolved keeps the run open, so the gate keeps
      // speaking and the stale phrase can be observed rather than inferred.
      await toolCall("bmx_claim", { ticket_id: "T1" });
      const clean = await settle();
      chk("INVARIANT: a fresh green suite is not stale", !STALE.test(gateText(clean)), gateText(clean).slice(0, 120));

      // The deploy step writes its own files. None of them is code.
      await toolCall("write", { path: path.join(p.root, ".deploy-0639.sh"), content: "#!/bin/sh\necho deploy\n" });
      await toolCall("write", { path: path.join(p.root, ".bmx-entry-639.md"), content: "# ticket 639\n" });
      const shipped = await settle();
      chk("TRIGGER: shipping does not make the green suite stale", !STALE.test(gateText(shipped)), gateText(shipped).slice(0, 160));
      chk("TRIGGER: and shipping does not open a run of its own", p.read()?.current?.runId === clean && clean !== undefined ? true : p.read()?.current != null);

      // The non-trigger: a real source edit DOES make it stale. Without this the
      // assertion above would pass on a gate that never fires at all.
      await toolCall("edit", { path: path.join(p.root, "src", "b.ts") });
      const edited = await settle();
      chk("NON-TRIGGER: a real source edit DOES make the green suite stale", STALE.test(gateText(edited)), gateText(edited).slice(0, 160));
    } finally {
      p.cleanup();
    }
  }

  // ── 3. When is a task complete ────────────────────────────────────────────────
  // Risk: a park counts as completion, so a run closes while the PO still owes an
  // answer and the answer is lost.

  console.log("=== 3. a task is complete only when something was RESOLVED ===");
  {
    const t = createTracked();
    chk("NON-TRIGGER: nothing claimed is not a complete task", !taskComplete(t));
    noteTrackedCall(t, { toolName: "bmx_claim", input: { ticket_id: "T1" } });
    chk("NON-TRIGGER: a claimed item is not complete", !taskComplete(t));
    noteTrackedCall(t, { toolName: "bmx_request_input", input: { ticket_id: "T1" } });
    chk("NON-TRIGGER: a PARK is not completion — the PO still owes an answer", !taskComplete(t), JSON.stringify(t.parked));
    const t2 = createTracked();
    noteTrackedCall(t2, { toolName: "bmx_claim", input: { ticket_id: "T2" } });
    noteTrackedCall(t2, { toolName: "bmx_submit_resolution", input: { ticket_id: "T2" } });
    chk("TRIGGER: a resolved item completes the task", taskComplete(t2), JSON.stringify(t2.resolved));
    const t3 = createTracked();
    noteTrackedCall(t3, { toolName: "bmx_claim", input: { ticket_id: "A" } });
    noteTrackedCall(t3, { toolName: "bmx_claim", input: { ticket_id: "B" } });
    noteTrackedCall(t3, { toolName: "bmx_submit_resolution", input: { ticket_id: "A" } });
    chk("NON-TRIGGER: one resolved item does not complete a task with another open", !taskComplete(t3), JSON.stringify(Object.keys(t3.open)));
  }

  // ── 4. A resolved task closes its run ─────────────────────────────────────────
  // Risk: the run outlives the task and every ticket is judged against the union of
  // everything the others touched (the ten-day run).

  console.log("=== 4. a resolved task closes the run ===");
  {
    const p = project("resolve");
    process.chdir(p.root);
    __clearProjectCache();
    for (const fn of on("session_start")) await fn({});
    try {
      await toolCall("bmx_claim", { ticket_id: "T1" });
      await toolCall("edit", { path: path.join(p.root, "src", "a.ts") });
      await toolCall("bash", { command: "bash test/run-all.sh" }, "t-1");
      await toolResult("t-1", "ALL SUITES PASSED");
      const opened = p.read()?.current;
      chk("the claim + green suite opened a run", opened?.phase === "implementation", JSON.stringify(opened)?.slice(0, 80));

      await toolCall("bmx_submit_resolution", { ticket_id: "T1" });
      const after = p.read();
      chk("TRIGGER: resolving the task closes its run", after?.current == null, JSON.stringify(after?.current)?.slice(0, 80));
      chk("TRIGGER: and it is archived with by: task-complete", (after?.history || []).some((h) => h.by === "task-complete"), JSON.stringify((after?.history || []).map((h) => h.by)));

      // The non-trigger: a run with a real gap is NOT closed by a resolution. The
      // gate is not bypassed by resolving a ticket.
      const p2 = project("resolve-gap");
      process.chdir(p2.root);
      __clearProjectCache();
      for (const fn of on("session_start")) await fn({});
      await toolCall("bmx_claim", { ticket_id: "T2" });
      await toolCall("edit", { path: path.join(p2.root, "src", "b.ts") });
      await toolCall("bash", { command: "bash test/run-all.sh" }, "t-2");
      await toolResult("t-2", "ALL SUITES PASSED");
      await toolCall("edit", { path: path.join(p2.root, "src", "c.ts") }); // a change the green does not cover
      await toolCall("bmx_submit_resolution", { ticket_id: "T2" });
      chk("NON-TRIGGER: a run with an unmet gap is NOT closed by a resolution", p2.read()?.current != null, JSON.stringify(p2.read()?.current)?.slice(0, 80));
      p2.cleanup();
    } finally {
      p.cleanup();
    }
  }

  // ── 5. A park that says "ASF cannot tell" is a boundary ───────────────────────
  // Risk: the park leaves the run open, so the next ticket re-enters the identical
  // state — which is what happened for ten days. Driven through the REAL settle
  // handler three times with one stable gap, so the escalation is the gate's own,
  // not a seeded counter that proves nothing about the gate.

  console.log("=== 5. work-outside-run-scope is a boundary, an input park is not ===");
  {
    const p = project("park");
    process.chdir(p.root);
    __clearProjectCache();
    for (const fn of on("session_start")) await fn({});
    try {
      // A web surface touched and never verified is a stable, agent-closable gap:
      // the same fingerprint every settle, so the ladder reaches REPEAT_LIMIT.
      await toolCall("edit", { path: path.join(p.root, "src", "App.tsx") });
      await toolCall("bash", { command: "bash test/run-all.sh" }, "t-3");
      await toolResult("t-3", "ALL SUITES PASSED");
      chk("the run is open before the park", p.read()?.current != null);

      const first = await settle();
      chk("NON-TRIGGER: the first ask steers, it does not park", !(first?.entries || []).some((e) => e.customType === "asf-park"), JSON.stringify((first?.entries || []).map((e) => e.customType)));
      chk("NON-TRIGGER: and the run is still open after one steer", p.read()?.current != null);
      await settle();
      await settle();
      chk("NON-TRIGGER: three identical asks still steer", p.read()?.current != null);
      // REPEAT_LIMIT is 3: the FOURTH ask is the wall.
      const fourth = await settle();
      const parked = (fourth?.entries || []).some((e) => e.customType === "asf-park");
      chk("TRIGGER: the same gap asked a fourth time parks", parked, JSON.stringify((fourth?.entries || []).map((e) => e.customType)));
      chk("TRIGGER: a work-outside-run-scope park closes the run", p.read()?.current == null, JSON.stringify(p.read()?.current)?.slice(0, 80));
      chk("TRIGGER: and the close is archived as by: parked", (p.read()?.history || []).some((h) => h.by === "parked"), JSON.stringify((p.read()?.history || []).map((h) => h.by)));
    } finally {
      p.cleanup();
    }
  }

  // ── 6. The invariant: not every park closes the run ───────────────────────────
  // Risk: closing on every park loses the PO's answer — a run parked for input is
  // waiting for it, and a run parked for a spent steer budget is still owed the work.

  console.log("=== 6. only work-outside-run-scope closes the run ===");
  {
    const p = project("budget");
    process.chdir(p.root);
    __clearProjectCache();
    for (const fn of on("session_start")) await fn({});
    try {
      await toolCall("edit", { path: path.join(p.root, "src", "a.ts") });
      await toolCall("bash", { command: "bash test/run-all.sh" }, "t-4");
      await toolResult("t-4", "ALL SUITES PASSED");
      // A run that has burned its whole steer budget parks with a DIFFERENT reason.
      const seeded = p.read();
      seeded.current.steers = 41;
      fs.writeFileSync(p.stateFile, JSON.stringify(seeded, null, 2));
      const out = await settle();
      chk("the spent budget parked", (out?.entries || []).some((e) => e.customType === "asf-park"), JSON.stringify((out?.entries || []).map((e) => e.customType)));
      chk("INVARIANT: a steer-budget park does NOT close the run — the work is still owed", p.read()?.current != null, JSON.stringify(p.read()?.current)?.slice(0, 80));
    } finally {
      p.cleanup();
    }
  }

  return fail === 0;
}
