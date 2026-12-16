/**
 * Debt vs regression — past debt must not create a loop.
 *
 * The failure this pins, measured on 2026-12-15: a Betamaxx run sat open for ten
 * days. The project had 12 failing health metrics and ~1,144 violations. Every
 * ticket was measured against the WHOLE tree, so every ticket inherited all of
 * them, was steered to "refactor the flagged code" for work it never touched,
 * and after three identical asks ASF parked with "work-outside-run-scope" — then
 * the next ticket re-entered the same state. A successful test and release could
 * not end the loop, because the gate could never be satisfied.
 *
 * The rule: absolute health is the goal, but a violation the baseline already
 * recorded is DEBT — reported, never blocking. Only a metric that got worse than
 * the baseline is this run's regression.
 *
 * 06g: every test names the risk it derives from, has a trigger and a non-trigger,
 * is deterministic (no clock, no network, no ordering), and asserts what the change
 * must NOT alter.
 */

import { test } from "node:test";
import assert from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const { splitDebt, ratchetBaseline, debtReport, debtCounts } = await import("../lib/code-health/debt.mjs");
const { healthRunEntry } = await import("../lib/code-health/measure.mjs");
const { validateEntry } = await import("../lib/gates/ledger.mjs");
const { sessionFacts } = await import("../lib/gates/ledger-facts.mjs");

/** A failing row, shaped like the gate's own. */
const fail = (key, value, details = []) => ({ key, status: "fail", value, threshold: "max 10", details });
const pass = (key, value) => ({ key, status: "pass", value, threshold: "max 10" });

/** A baseline recording `metrics`, in the shape `.asf/code-health-baseline.json` has. */
const baseline = (metrics) => ({ generatedAt: "2026-01-01T00:00:00.000Z", metrics });

// ── 1. The loop itself ────────────────────────────────────────────────────────
// Risk: a project with inherited debt can never close a run, so every ticket loops.

test("TRIGGER: a violation the baseline already recorded is debt, not a blocker", () => {
  const rows = [fail("complexity", 245)];
  const base = baseline({ complexity: { value: 245, status: "fail" } });
  const { blocking, debt } = splitDebt(rows, base);
  assert.equal(blocking.length, 0, "245 was already 245 — this ticket added nothing");
  assert.equal(debt.length, 1, "it is still reported as debt");
  assert.equal(debt[0].inherited, true);
});

test("TRIGGER: a metric that got WORSE than the baseline blocks", () => {
  const rows = [fail("complexity", 248)];
  const base = baseline({ complexity: { value: 245, status: "fail" } });
  const { blocking, debt } = splitDebt(rows, base);
  assert.equal(blocking.length, 1, "3 new violations are this run's regression");
  assert.equal(blocking[0].key, "complexity");
  assert.equal(debt.length, 0);
});

test("TRIGGER: a metric that used to pass and now fails blocks", () => {
  const rows = [fail("duplication", "8.9%")];
  const base = baseline({ duplication: { value: "2.1%", status: "pass" } });
  const { blocking } = splitDebt(rows, base);
  assert.equal(blocking.length, 1, "a pass becoming a fail is a regression even though both are numbers");
});

test("NON-TRIGGER: a metric that improved is not debt and not blocking", () => {
  const rows = [pass("complexity", 200)];
  const base = baseline({ complexity: { value: 245, status: "fail" } });
  const { blocking, debt } = splitDebt(rows, base);
  assert.equal(blocking.length, 0);
  assert.equal(debt.length, 0, "a passing metric is neither");
});

test("NON-TRIGGER: a clean project has no debt and no blocking", () => {
  const { blocking, debt } = splitDebt([pass("complexity", 0)], baseline({ complexity: { value: 0, status: "pass" } }));
  assert.equal(blocking.length + debt.length, 0);
  assert.equal(debtReport([pass("complexity", 0)], baseline({})), "", "nothing to report is an empty report");
});

// ── 2. The first measurement of a legacy project ──────────────────────────────
// Risk: recording a baseline for the first time turns all debt into blocking,
// which makes the first measurement of any legacy project an unclosable run.

test("TRIGGER: a failing metric with NO baseline entry is debt, not a regression", () => {
  const { blocking, debt } = splitDebt([fail("complexity", 245)], null);
  assert.equal(blocking.length, 0, "the first measurement cannot regress against nothing");
  assert.equal(debt.length, 1);
});

test("NON-TRIGGER: an empty baseline object behaves like no baseline", () => {
  const { blocking, debt } = splitDebt([fail("complexity", 245)], baseline({}));
  assert.equal(blocking.length, 0);
  assert.equal(debt.length, 1);
});

// ── 3. The ratchet ────────────────────────────────────────────────────────────
// Risk: a regression absorbed into the baseline is forgotten, and the gate stops
// being a ratchet.

test("TRIGGER: paying debt lowers the baseline", () => {
  const base = baseline({ complexity: { value: 245, status: "fail" } });
  const next = ratchetBaseline(base, [fail("complexity", 200)], { at: "2026-02-02T00:00:00.000Z" });
  assert.equal(next.metrics.complexity.value, 200, "debt that is paid stays paid");
});

test("TRIGGER: adding debt does NOT raise the baseline", () => {
  const base = baseline({ complexity: { value: 245, status: "fail" } });
  const next = ratchetBaseline(base, [fail("complexity", 300)], { at: "2026-02-02T00:00:00.000Z" });
  assert.equal(next.metrics.complexity.value, 245, "otherwise today's regression is tomorrow's baseline");
});

test("NON-TRIGGER: a metric that stopped running keeps its recorded value", () => {
  const base = baseline({ complexity: { value: 245, status: "fail" }, duplication: { value: "8.9%", status: "fail" } });
  const next = ratchetBaseline(base, [fail("complexity", 245)], { at: "2026-02-02T00:00:00.000Z" });
  assert.equal(next.metrics.duplication.value, "8.9%", "dropping it would make a metric that no longer measures look like debt paid");
});

test("NON-TRIGGER: the ratchet is deterministic for a given input", () => {
  const base = baseline({ complexity: { value: 245, status: "fail" } });
  const a = ratchetBaseline(base, [fail("complexity", 245)], { at: "X" });
  const b = ratchetBaseline(base, [fail("complexity", 245)], { at: "X" });
  assert.deepEqual(a, b, "no clock, no ordering, no hidden state");
});

// ── 4. The report the PO acts on ──────────────────────────────────────────────
// Risk: debt is waived silently, so "fix all debt" has no work list behind it.

test("TRIGGER: the report names every failing metric and its actionable points", () => {
  const rows = [
    fail("complexity", 245, ["lib/a.js:12  complexity — function \"x\" has complexity 34", "lib/b.js:3  complexity — function \"y\" has complexity 41"]),
    fail("duplication", "8.9%"),
  ];
  const report = debtReport(rows, baseline({ complexity: { value: 245, status: "fail" }, duplication: { value: "8.9%", status: "fail" } }));
  assert.match(report, /complexity/, "the metric is named");
  assert.match(report, /245/, "its count is named");
  assert.match(report, /lib\/a\.js:12/, "the point that fixes it is named");
  assert.match(report, /lib\/b\.js:3/, "every point, not just the first");
  assert.match(report, /fix all debt/, "the instruction the PO can act on");
});

test("TRIGGER: a regression is reported separately from the debt", () => {
  const rows = [fail("complexity", 245), fail("duplication", "12%")];
  const report = debtReport(rows, baseline({ complexity: { value: 245, status: "fail" }, duplication: { value: "8.9%", status: "fail" } }));
  assert.match(report, /PAST debt/, "inherited debt is labelled as such");
  assert.match(report, /NEW since the baseline/, "the regression is labelled as this run's");
});

test("NON-TRIGGER: a long metric is truncated with a count, not silently dropped", () => {
  const details = Array.from({ length: 30 }, (_, i) => `lib/f${i}.js:1  complexity — fn ${i}`);
  const report = debtReport([fail("complexity", 30, details)], baseline({ complexity: { value: 30, status: "fail" } }), { maxPerMetric: 2 });
  assert.match(report, /lib\/f0\.js:1/);
  assert.match(report, /and 28 more/, "the remainder is counted, so the list is honest about its own length");
});

test("NON-TRIGGER: a metric that could not run is reported, never counted as debt", () => {
  const rows = [{ key: "eslint", status: "error", value: "error", reason: "eslint not installed" }];
  const { blocking, debt, errors } = splitDebt(rows, null);
  assert.equal(blocking.length + debt.length, 0, "an error is not a violation");
  assert.equal(errors.length, 1);
  assert.match(debtReport(rows, null), /Could not be measured/);
});

// ── 5. The ledger carries the split ───────────────────────────────────────────
// Risk: the gate re-measures or guesses, and the two disagree.

test("TRIGGER: the ledger entry carries the blocking and debt counts", () => {
  const entry = healthRunEntry({ healthy: false, ran: 3, blocking: 0, debt: 12 }, "standard");
  assert.equal(entry.blocking, 0);
  assert.equal(entry.debt, 12);
  assert.equal(validateEntry(entry), null, "the ledger must accept its own entry");
});

test("NON-TRIGGER: an entry with no split is still valid (older ASF wrote one)", () => {
  const entry = healthRunEntry({ healthy: false, ran: 3 }, "standard");
  assert.equal(entry.blocking, undefined);
  assert.equal(validateEntry(entry), null, "an absent split must not be rejected — it must fail CLOSED at the gate");
});

test("NON-TRIGGER: a negative count is refused", () => {
  assert.match(String(validateEntry({ kind: "health-run", level: "standard", verdict: "fail", scanned: 3, blocking: -1 })), /non-negative/);
});

// ── 6. The gate: debt does not block, a regression does ───────────────────────
// Risk: the split is computed and then ignored, which is the loop with extra steps.

function factsFor(health) {
  const ledger = {
    entries: [{ kind: "health-run", ...health, at: "2026-01-01T00:00:00.000Z" }],
    latest: (kind) => (kind === "health-run" ? { kind: "health-run", ...health, at: "2026-01-01T00:00:00.000Z" } : null),
    has: () => false,
    count: () => 1,
  };
  return sessionFacts(ledger, { scale: "standard", root: "/proj", lastMutationAt: 0 });
}

test("TRIGGER: a fail over inherited debt does NOT block the run", () => {
  const facts = factsFor({ verdict: "fail", scanned: 17, blocking: 0, debt: 12, root: "/proj" });
  const blocking = facts.missing.filter((m) => /health gate/.test(m));
  assert.equal(blocking.length, 0, "the loop this fixes: 12 failing metrics, zero added, run cannot close");
  assert.ok(facts.reported.some((r) => /pre-existing debt/.test(r)), "the debt is still REPORTED");
  assert.ok(facts.reported.some((r) => /NOT healthy/.test(r)), "and the code is still called unhealthy");
});

test("TRIGGER: a fail with new violations DOES block", () => {
  const facts = factsFor({ verdict: "fail", scanned: 17, blocking: 3, debt: 12, root: "/proj" });
  const blocking = facts.missing.filter((m) => /health gate/.test(m));
  assert.equal(blocking.length, 1, "3 new violations are this run's gap");
  assert.match(blocking[0], /3 metric\(s\) worse/);
});

test("NON-TRIGGER: an entry with no split still blocks (fail closed)", () => {
  const facts = factsFor({ verdict: "fail", scanned: 17, root: "/proj" });
  const blocking = facts.missing.filter((m) => /health gate/.test(m));
  assert.equal(blocking.length, 1, "an unmeasured split is not evidence that nothing regressed");
});

test("NON-TRIGGER: gate.mode warn is still reported, not blocked", () => {
  const facts = factsFor({ verdict: "fail", scanned: 17, blocking: 2, debt: 0, mode: "warn", root: "/proj" });
  const blocking = facts.missing.filter((m) => /health gate/.test(m));
  assert.equal(blocking.length, 0, "the project asked not to be blocked");
  assert.ok(facts.reported.some((r) => /NOT healthy/.test(r)), "but the code is still not healthy");
});

test("NON-TRIGGER: a passing verdict is unchanged by this rule", () => {
  const facts = factsFor({ verdict: "pass", scanned: 17, blocking: 0, debt: 0, root: "/proj" });
  assert.equal(facts.missing.filter((m) => /health gate/.test(m)).length, 0);
  assert.equal(facts.reported.filter((r) => /health gate/.test(r)).length, 0, "a pass says nothing extra");
});

// ── 7. The counts ─────────────────────────────────────────────────────────────

test("the counts match the split", () => {
  const rows = [fail("complexity", 248), fail("duplication", "8.9%")];
  const base = baseline({ complexity: { value: 245, status: "fail" }, duplication: { value: "8.9%", status: "fail" } });
  assert.deepEqual(debtCounts(rows, base), { blocking: 1, debt: 1 });
});

// ── 8. The idle report ────────────────────────────────────────────────────────
// Risk: debt is not blocking, so it is never mentioned again — the loop is gone
// but the debt is silently waived, and "fix all debt" has no work list behind it.

// The extension's handlers are TypeScript; only jiti can load them (same loader pi
// uses). Caching is ON here so `idle-debt.ts` and this file share one `runtime`.
const jiti = createJiti(import.meta.url, { interopDefault: true });
const { writeDebtReport, readDebtReport, stableDebtFile } = await jiti.import("../lib/extension/health-debt.ts");
const { runRoot } = await jiti.import("../lib/extension/paths.ts");
const { idleDebtEntry } = await jiti.import("../lib/extension/handlers/idle-debt.ts");
const { runtime } = await jiti.import("../lib/extension/runtime.ts");

/** A real report, so the fixture carries the closing instruction the PO acts on. */
const sampleReport = () =>
  debtReport([fail("complexity", 245, ["lib/a.js:12  complexity — function \"x\" has complexity 34"])], baseline({ complexity: { value: 245, status: "fail" } }));

/** Run `fn` with ASF_STATE_ROOT pointed at a throwaway dir, then clean up. */
async function withStateRoot(fn) {
  const dir = mkdtempSync(join(tmpdir(), "asf-debt-state-"));
  const prev = process.env.ASF_STATE_ROOT;
  process.env.ASF_STATE_ROOT = dir;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.ASF_STATE_ROOT;
    else process.env.ASF_STATE_ROOT = prev;
    rmSync(dir, { recursive: true, force: true });
  }
}

// Risk: a consumer outside ASF (betamaxx relaying the report to a ticket) would have to
// replicate the project-key sanitisation rule to find the file, and a replicated rule
// drifts. The stable path is the contract; the keyed path stays ASF's own state.
test("TRIGGER: the report is also written at a path that does not depend on the key", async () => {
  await withStateRoot(() => {
    const root = runRoot();
    const stable = stableDebtFile(root);
    rmSync(stable, { force: true });
    writeDebtReport("proj-stable", { at: "2026-01-01T00:00:00.000Z", report: sampleReport(), blocking: 0, debt: 1 });
    assert.ok(existsSync(stable), "the stable copy exists");
    assert.match(stable, /\.asf\/state\/health-debt\.json$/, "at the fixed path, not the keyed one");
    const back = JSON.parse(readFileSync(stable, "utf-8"));
    assert.match(back.report, /complexity/, "and holds the same report");
    assert.equal(back.debt, 1);
  });
});

test("NON-TRIGGER: the stable copy is not redirected by ASF_STATE_ROOT", async () => {
  // ASF_STATE_ROOT exists so a test cannot corrupt the developer's live state. The stable
  // file is a contract with the project, so it stays under the project even when the
  // override is set — otherwise the contract would vanish in exactly the sessions that
  // set the override.
  await withStateRoot(() => {
    const root = runRoot();
    const stable = stableDebtFile(root);
    rmSync(stable, { force: true });
    writeDebtReport("proj-override", { at: "2026-01-01T00:00:00.000Z", report: sampleReport(), blocking: 0, debt: 1 });
    assert.ok(existsSync(stable), "written under the project root, not under the override");
    assert.ok(!stable.startsWith(process.env.ASF_STATE_ROOT), "and not inside the override");
  });
});

test("TRIGGER: the debt report round-trips through the project's state dir", async () => {
  await withStateRoot(() => {
    writeDebtReport("proj-a", { at: "2026-01-01T00:00:00.000Z", report: sampleReport(), blocking: 0, debt: 1 });
    const back = readDebtReport("proj-a");
    assert.match(back.report, /complexity 245|complexity/, "the report survives the round-trip");
    assert.equal(back.debt, 1);
    assert.equal(readDebtReport("proj-b"), null, "another project does not see it");
  });
});

test("TRIGGER: an idle session injects the debt report exactly once", async () => {
  await withStateRoot(async () => {
    writeDebtReport("proj-idle", { at: "2026-01-01T00:00:00.000Z", report: sampleReport(), blocking: 0, debt: 1 });
    runtime.debtReported = false;
    const first = await idleDebtEntry("proj-idle");
    assert.ok(first, "a report is injected when the session is idle");
    assert.equal(first.customType, "asf-debt");
    assert.match(String(first.content), /fix all debt/, "the PO is told what to say to act on it");
    const second = await idleDebtEntry("proj-idle");
    assert.equal(second, null, "debt does not change between turns — a repeated report is a nag");
  });
});

test("NON-TRIGGER: a project with no debt gets no report", async () => {
  await withStateRoot(async () => {
    writeDebtReport("proj-clean", { at: "2026-01-01T00:00:00.000Z", report: "", blocking: 0, debt: 0 });
    runtime.debtReported = false;
    assert.equal(await idleDebtEntry("proj-clean"), null, "nothing to say is not a report");
  });
});

test("TRIGGER: a ticket session is told where to put the list", async () => {
  await withStateRoot(async () => {
    writeDebtReport("proj-ticket", { at: "2026-01-01T00:00:00.000Z", report: sampleReport(), blocking: 0, debt: 1 });
    runtime.debtReported = false;
    const entry = await idleDebtEntry("proj-ticket", { kind: "work-item", tool: "bmx_request_input", item: "6b1f175c", others: [] });
    assert.match(String(entry.content), /bmx_ticket_progress/, "the tool is named, not described");
    assert.match(String(entry.content), /6b1f175c/, "and the item it goes on");
  });
});

// Risk: the relay line named a tool and left the reader to discover the constraint by
// failing. A real debt report is tens of thousands of characters (betamaxx's is 32,261)
// and a ticket note caps at 2,000, so "put the list on the ticket" was unactionable —
// the exact vague-instruction defect this project keeps fixing.
test("TRIGGER: the relay line is actionable — it names the file and the cap", async () => {
  await withStateRoot(async () => {
    writeDebtReport("proj-cap", { at: "2026-01-01T00:00:00.000Z", report: sampleReport(), blocking: 0, debt: 1 });
    runtime.debtReported = false;
    const entry = await idleDebtEntry("proj-cap", { kind: "work-item", tool: "bmx_request_input", item: "6b1f175c", others: [] });
    const content = String(entry.content);
    assert.match(content, /health-debt\.json/, "it names the file that holds the full report");
    // The path is the contract. A consumer outside ASF must not have to replicate the
    // project-key sanitisation rule, so the report is also written at a fixed path.
    assert.match(content, /\.asf\/state\/health-debt\.json/, "and names the STABLE path, not the keyed one");
    assert.match(content, /2,000 characters/, "it states the note cap instead of letting the reader fail into it");
    assert.match(content, /do not try to paste it/, "and says plainly not to paste the whole thing");
    assert.match(content, /the note is the pointer/, "the note is an index, the file is the record");
  });
});

test("NON-TRIGGER: a short report still gets the same actionable line", async () => {
  await withStateRoot(async () => {
    writeDebtReport("proj-short", { at: "2026-01-01T00:00:00.000Z", report: "one metric, one line", blocking: 0, debt: 1 });
    runtime.debtReported = false;
    const entry = await idleDebtEntry("proj-short", { kind: "work-item", tool: "bmx_request_input", item: "abc", others: [] });
    assert.match(String(entry.content), /health-debt\.json/, "the rule does not depend on the report being long");
  });
});

test("NON-TRIGGER: a conversation session is not told to post to a ticket", async () => {
  await withStateRoot(async () => {
    writeDebtReport("proj-conv", { at: "2026-01-01T00:00:00.000Z", report: sampleReport(), blocking: 0, debt: 1 });
    runtime.debtReported = false;
    const entry = await idleDebtEntry("proj-conv", { kind: "conversation", reason: "no work item is claimed" });
    assert.ok(!/bmx_ticket_progress/.test(String(entry.content)), "there is no ticket to post to");
    // The non-betamaxx constraint: a session without a work item must be untouched by
    // the ticket-relay wording. That is the whole reason the branch exists.
    assert.ok(!/health-debt\.json/.test(String(entry.content)), "and no ticket-session wording either");
    assert.ok(!/2,000 characters/.test(String(entry.content)), "and no note cap it will never use");
  });
});

// ── 9. The rule, called directly ──────────────────────────────────────────────
// Risk: the split is computed in one module and the gate reads another, so the two
// can disagree. These call the gate's own function, not a wrapper around it.

const { healthFacts } = await import("../lib/gates/health-facts.mjs");

test("TRIGGER: healthFacts reports inherited debt and blocks nothing", () => {
  const missing = [];
  const reported = [];
  healthFacts({ verdict: "fail", blocking: 0, debt: 14, root: "/proj" }, { scale: "standard", root: "/proj", missing, reported, lastMutationAt: 0 });
  assert.equal(missing.length, 0, "14 failing metrics, 0 added — the run can close");
  assert.match(reported[0], /pre-existing debt/);
});

test("NON-TRIGGER: healthFacts still blocks a regression", () => {
  const missing = [];
  const reported = [];
  healthFacts({ verdict: "fail", blocking: 2, debt: 14, root: "/proj" }, { scale: "standard", root: "/proj", missing, reported, lastMutationAt: 0 });
  assert.equal(missing.length, 1, "2 new violations are this run's gap");
  assert.match(missing[0], /2 metric\(s\) worse/);
});

/**
 * This suite reports its own failure (node:test exits non-zero on a failed
 * assertion) rather than returning a verdict, so the runner does not read one.
 * The marker is checked: the harness warns if it is claimed without a failure
 * channel in the file.
 */
export const selfReports = true;
