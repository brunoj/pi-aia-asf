/**
 * The delivery report's Definition of Done must be COMPUTED, not declared.
 *
 * The bug this pins: `DOD_ITEMS` carried a hardcoded `verified: true` on eight
 * items, so an empty session and a finished one rendered the same eight
 * `✓ verified by the harness` ticks. A tick nobody computed is worse than no
 * tick — it reads as coverage, and it is the exact failure `report.mjs`'s own
 * doc comment forbids.
 *
 * Every check is exercised in both directions: the evidence that makes it
 * verified, and the absence that must NOT.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sessionFacts } from "../lib/gates/ledger-facts.mjs";
import { decideSettlement } from "../lib/gates/settle.mjs";
import { createLedger } from "../lib/gates/ledger.mjs";
import { createAuthority } from "../lib/gates/authority.mjs";
import {
  DOD_ITEMS,
  itemState,
  renderDod,
  renderDeliveryReport,
  renderChecklist,
} from "../lib/gates/report.mjs";
import {
  VERIFIED,
  UNOBSERVED,
  NOT_APPLICABLE,
  ATTESTED,
  checkTests,
  checkArtifact,
  checkBrowser,
  checkSpecs,
  checkTrace,
  checkReview,
  checkHealth,
  checkModel,
  checkPerfContract,
  checkPerfEvidence,
  checkDocs,
  checkSecurity,
} from "../lib/gates/dod-checks.mjs";
import {
  checkBuild,
  checkRegression,
  checkTriggers,
  checkObservable,
  checkSurface,
  checkE2e,
  checkSecrets,
  checkAnswered,
} from "../lib/gates/dod-attested.mjs";

let pass = 0;
let fail = 0;
function chk(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`PASS  ${name}`);
  } else {
    fail++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}
function section(name) {
  console.log(`\n=== ${name} ===`);
}

const ROOT = "/tmp/asf-dod-root";
const iso = (ms) => new Date(ms).toISOString();

/** A ledger with entries appended the way production appends them (ISO `at`). */
function ledgerWith(entries) {
  const l = createLedger();
  for (const e of entries) {
    const res = l.append(e);
    if (!res.ok) throw new Error(`fixture entry refused: ${res.error}`);
  }
  return l;
}

// ---------------------------------------------------------------------------
section("1. an empty session renders no tick at all");
// ---------------------------------------------------------------------------
{
  const out = renderDeliveryReport({
    ledger: createLedger(),
    authority: createAuthority(),
    gateStats: {},
    completion: { missing: [] },
  });
  const body = out.split("## Evidence ledger")[0];
  chk("NEGATIVE: no item is marked verified", !body.includes("✓"), body.slice(0, 200));
  chk("every item is marked not-observed, not-applicable or attested", (body.match(/^- [?\u2013\u2691]/gm) || []).length === DOD_ITEMS.length);
  chk("the summary line counts zero verified", /_0 verified/.test(body), body.split("\n").slice(-2).join(" "));
  chk("and it says a tick is only ever computed from evidence", /only ever computed from recorded evidence/.test(body));
}

// ---------------------------------------------------------------------------
section("2. the full suite: green, red, stale, absent");
// ---------------------------------------------------------------------------
{
  const green = ledgerWith([{ kind: "suite-run", command: "npm test", exitCode: 0, durationMs: 1000, testCount: 10, scope: "full", root: ROOT }]);
  chk("a green full run verifies the item", checkTests({ ledger: green, root: ROOT }).state === VERIFIED);

  const red = ledgerWith([{ kind: "suite-run", command: "npm test", exitCode: 1, durationMs: 1000, testCount: 10, scope: "full", root: ROOT }]);
  const r = checkTests({ ledger: red, root: ROOT });
  chk("NEGATIVE: a red full run does not", r.state === UNOBSERVED);
  chk("and it names the exit code", /exited 1/.test(r.why), r.why);

  // The staleness check is the one that silently never fired: ledger entries carry
  // an ISO string, and `"2026-…" < 1796…` is `NaN < x` — false. Both shapes are
  // pinned here because production produces the string one.
  const staleIso = ledgerWith([{ kind: "suite-run", command: "npm test", exitCode: 0, durationMs: 1000, testCount: 10, scope: "full", root: ROOT }]);
  const later = Date.now() + 60_000;
  const s = checkTests({ ledger: staleIso, root: ROOT, lastMutationAt: later });
  chk("NEGATIVE: an ISO-stamped green older than the last edit does not verify", s.state === UNOBSERVED, s.why);
  chk("and it says the green predates the change", /predates/.test(s.why), s.why);

  const fresh = checkTests({ ledger: green, root: ROOT, lastMutationAt: Date.now() - 60_000 });
  chk("a green newer than the last edit does verify", fresh.state === VERIFIED, fresh.why);

  const other = ledgerWith([{ kind: "suite-run", command: "npm test", exitCode: 0, durationMs: 1000, testCount: 10, scope: "full", root: "/tmp/some-other-checkout" }]);
  chk("NEGATIVE: another checkout's green does not verify this project", checkTests({ ledger: other, root: ROOT }).state === UNOBSERVED);

  const subset = ledgerWith([{ kind: "suite-run", command: "node --test test/a.mjs", exitCode: 0, durationMs: 1000, testCount: 1, scope: "subset", root: ROOT }]);
  chk("NEGATIVE: a subset run is not the full suite", checkTests({ ledger: subset, root: ROOT }).state === UNOBSERVED);
}

// ---------------------------------------------------------------------------
section("3. the health gate: pass, fail, stale, not-measured, absent");
// ---------------------------------------------------------------------------
{
  const pass = ledgerWith([{ kind: "health-run", verdict: "pass", scanned: 8, level: "standard", root: ROOT }]);
  chk("a passing verdict verifies the item", checkHealth({ ledger: pass, root: ROOT }).state === VERIFIED);

  const bad = ledgerWith([{ kind: "health-run", verdict: "fail", scanned: 8, level: "standard", root: ROOT }]);
  const b = checkHealth({ ledger: bad, root: ROOT });
  chk("NEGATIVE: a failing verdict does not", b.state === UNOBSERVED);
  chk("and it says the verdict was fail", /verdict was fail/.test(b.why), b.why);

  const nm = ledgerWith([{ kind: "health-run", verdict: "not-measured", scanned: 0, level: "standard", root: ROOT }]);
  const n = checkHealth({ ledger: nm, root: ROOT });
  chk("NEGATIVE: a gate that could not measure is not a pass", n.state === UNOBSERVED);
  chk("and it says so explicitly", /did not run is not a pass/.test(n.why), n.why);

  const stale = checkHealth({ ledger: pass, root: ROOT, lastMutationAt: Date.now() + 60_000 });
  chk("NEGATIVE: a verdict older than the last edit does not verify", stale.state === UNOBSERVED);
  chk("and it asks for a re-measure", /re-measure/.test(stale.why), stale.why);

  const elsewhere = ledgerWith([{ kind: "health-run", verdict: "pass", scanned: 8, level: "standard", root: "/tmp/other" }]);
  chk("NEGATIVE: another checkout's verdict does not verify this project", checkHealth({ ledger: elsewhere, root: ROOT }).state === UNOBSERVED);
}

// ---------------------------------------------------------------------------
section("4. the model metric: applicable only when persistence exists");
// ---------------------------------------------------------------------------
{
  const skipped = ledgerWith([{ kind: "health-run", verdict: "pass", scanned: 7, level: "standard", root: ROOT, skippedMetrics: ["modelFindings"] }]);
  const s = checkModel({ ledger: skipped, root: ROOT });
  chk("a skipped model metric is NOT APPLICABLE, not a pass", s.state === NOT_APPLICABLE, s.why);
  chk("and it says why", /no persistence files/.test(s.why), s.why);

  const measured = ledgerWith([{ kind: "health-run", verdict: "pass", scanned: 8, level: "standard", root: ROOT }]);
  chk("a measured model metric verifies the item", checkModel({ ledger: measured, root: ROOT }).state === VERIFIED);

  chk("NEGATIVE: no health run at all is not a pass", checkModel({ ledger: createLedger(), root: ROOT }).state === UNOBSERVED);
}

// ---------------------------------------------------------------------------
section("5. browser evidence: touched, untouched, stale, structured n/a");
// ---------------------------------------------------------------------------
{
  chk("an untouched run is NOT APPLICABLE", checkBrowser({ ledger: createLedger(), root: ROOT, webTouched: false }).state === NOT_APPLICABLE);

  const touchedNoEvidence = checkBrowser({ ledger: createLedger(), root: ROOT, webTouched: true });
  chk("NEGATIVE: a touched surface with no verification is not a pass", touchedNoEvidence.state === UNOBSERVED);

  const verified = ledgerWith([{ kind: "browser-verify", page: "/x", action: "click", assertion: "it worked", root: ROOT }]);
  chk("a verification after the last change verifies the item", checkBrowser({ ledger: verified, root: ROOT, webTouched: true }).state === VERIFIED);

  const stale = checkBrowser({ ledger: verified, root: ROOT, webTouched: true, lastMutationAt: Date.now() + 60_000 });
  chk("NEGATIVE: a verification older than the last edit does not", stale.state === UNOBSERVED);

  const na = ledgerWith([{ kind: "browser-na", reason: "no interface", root: ROOT }]);
  chk("a structured n/a verifies the item", checkBrowser({ ledger: na, root: ROOT, webTouched: true }).state === VERIFIED);
}

// ---------------------------------------------------------------------------
section("6. the measurement contract reads the task's own specs");
// ---------------------------------------------------------------------------
{
  const bare = [{ id: "spc-1", requirement: "The endpoint must answer p95 < 2s under load." }];
  const r = checkPerfContract({ specs: bare });
  chk("NEGATIVE: a bare numeric claim does not verify", r.state === UNOBSERVED, r.why);
  chk("and it names the spec and the missing fields", /spc-1/.test(r.why) && /samples/.test(r.why), r.why);

  const complete = [{ id: "spc-2", requirement: "p95 < 200ms at 200 concurrent users, 30 samples, on CI, lab, target 200ms." }];
  chk("a complete claim verifies the item", checkPerfContract({ specs: complete }).state === VERIFIED);

  chk("a task with no numeric claim is NOT APPLICABLE", checkPerfContract({ specs: [{ id: "s", requirement: "Add a button." }] }).state === NOT_APPLICABLE);
  chk("and no specs at all is NOT APPLICABLE", checkPerfContract({ specs: [] }).state === NOT_APPLICABLE);
}

// ---------------------------------------------------------------------------
section("7. documentation drift reads the task's own artifacts");
// ---------------------------------------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "asf-dod-drift-"));
  fs.mkdirSync(path.join(tmp, "lib"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "lib", "real.mjs"), "export function realThing() {}\n");

  const clean = checkDocs({ artifacts: [{ path: "PLAN.md", text: "Owns `lib/real.mjs` and `realThing`." }], root: tmp, fs });
  chk("an artifact whose claims resolve verifies the item", clean.state === VERIFIED, clean.why);

  const drifted = checkDocs({ artifacts: [{ path: "PLAN.md", text: "Owns `lib/ghost.mjs` and `ghostThing`." }], root: tmp, fs });
  chk("NEGATIVE: an artifact naming a file that does not exist does not verify", drifted.state === UNOBSERVED, drifted.why);
  chk("and it names the stale claim", /lib\/ghost\.mjs/.test(drifted.why), drifted.why);

  const noClaims = checkDocs({ artifacts: [{ path: "PLAN.md", text: "Just prose, no code named." }], root: tmp, fs });
  chk("NEGATIVE: an artifact with no checkable claim is not a clean scan", noClaims.state === UNOBSERVED, noClaims.why);
  chk("and it says so", /not a pass/.test(noClaims.why), noClaims.why);

  chk("a task with no artifact is NOT APPLICABLE", checkDocs({ artifacts: [], root: tmp, fs }).state === NOT_APPLICABLE);
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section("8. security acceptances are validated when findings exist");
// ---------------------------------------------------------------------------
{
  chk("no findings is ATTESTED, never a tick", checkSecurity({ findings: [] }).state === ATTESTED);

  const valid = {
    finding: "XSS in /search", severity: "high", compensatingControl: "CSP", expiresAt: "2999-01-01", signedBy: "Bruno",
  };
  const ok = checkSecurity({ findings: [{ id: "XSS in /search", severity: "high" }], acceptances: [valid] });
  chk("a valid human-signed acceptance verifies the item", ok.state === VERIFIED, ok.why);

  const expired = { ...valid, expiresAt: "2000-01-01" };
  const bad = checkSecurity({ findings: [{ id: "XSS in /search", severity: "high" }], acceptances: [expired] });
  chk("NEGATIVE: an expired acceptance is an open finding", bad.state === UNOBSERVED, bad.why);
  chk("and it says EXPIRED", /EXPIRED/.test(bad.why), bad.why);

  const agentSigned = { ...valid, signedBy: "agent" };
  const self = checkSecurity({ findings: [{ id: "XSS in /search", severity: "high" }], acceptances: [agentSigned] });
  chk("NEGATIVE: an agent-signed acceptance is invalid", self.state === UNOBSERVED, self.why);

  const unfixed = checkSecurity({ findings: [{ id: "SQLi", severity: "critical" }], acceptances: [] });
  chk("NEGATIVE: an unaccepted High finding is open", unfixed.state === UNOBSERVED);
}

// ---------------------------------------------------------------------------
section("9. items with no producer say so instead of ticking");
// ---------------------------------------------------------------------------
{
  chk("regression is attested, not verified", checkRegression().state === ATTESTED);
  chk("and it names what is missing", /not which fixes carried a regression test/.test(checkRegression().why));
  chk("secrets is attested, not verified", checkSecrets().state === ATTESTED);
  chk("and it names the enforcement it does have", /secret-in-tracked-file/.test(checkSecrets().why));
  chk("the answered item is attested", checkAnswered().state === ATTESTED);
}

// ---------------------------------------------------------------------------
section("10. a class-S item never renders a tick, whatever its check says");
// ---------------------------------------------------------------------------
{
  const item = { id: "x", text: "t", klass: "S", enforcedBy: "e", check: () => ({ state: VERIFIED, why: "would have been" }) };
  const s = itemState(item, {});
  chk("NEGATIVE: the class is the ceiling", s.state === ATTESTED, s.state);
  chk("and the reason says it is self-attested", /self-attested/.test(s.why), s.why);
  // The check still RUNS: skipping it is what kept the drift module dead while the
  // report still showed the item.
  let ran = false;
  const spy = { id: "y", text: "t", klass: "S", enforcedBy: "e", check: () => { ran = true; return { state: VERIFIED, why: "x" }; } };
  itemState(spy, {});
  chk("and its check is still invoked", ran);
  const finding = itemState({ id: "z", text: "t", klass: "S", enforcedBy: "e", check: () => ({ state: UNOBSERVED, why: "drift found" }) }, {});
  chk("a real finding on a self-attested item still renders as a finding", finding.state === UNOBSERVED, finding.state);
}

// ---------------------------------------------------------------------------
section("11. a check that throws is not a pass");
// ---------------------------------------------------------------------------
{
  const item = { id: "x", text: "t", klass: "M", enforcedBy: "e", check: () => { throw new Error("boom"); } };
  const s = itemState(item, {});
  chk("NEGATIVE: a throwing check is unobserved", s.state === UNOBSERVED, s.state);
  chk("and the failure is named", /boom/.test(s.why), s.why);

  const empty = itemState({ id: "y", text: "t", klass: "M", enforcedBy: "e", check: () => null }, {});
  chk("NEGATIVE: a check returning nothing is unobserved", empty.state === UNOBSERVED);
}

// ---------------------------------------------------------------------------
section("12. every item carries a check, and every check is reachable");
// ---------------------------------------------------------------------------
{
  const checks = [
    checkBuild, checkTests, checkRegression, checkTriggers, checkArtifact, checkObservable,
    checkBrowser, checkSpecs, checkTrace, checkHealth, checkSecrets, checkModel, checkSecurity,
    checkPerfContract, checkPerfEvidence, checkSurface, checkE2e, checkDocs, checkReview, checkAnswered,
  ];
  chk("every DoD item declares a check", DOD_ITEMS.every((i) => typeof i.check === "function"));
  chk("no item still carries a hardcoded verified flag", DOD_ITEMS.every((i) => !("verified" in i)));
  chk("every exported check is wired to an item", checks.every((c) => DOD_ITEMS.some((i) => i.check === c)));
  chk("and the item count matches the check count", DOD_ITEMS.length === checks.length);

  // The report must actually CALL each check — a wired-but-never-invoked check is
  // the `impactStated` shape one layer down.
  const called = new Set();
  const spy = DOD_ITEMS.map((i) => ({ ...i, check: (input) => { called.add(i.id); return i.check(input); } }));
  const saved = DOD_ITEMS.slice();
  for (let k = 0; k < DOD_ITEMS.length; k++) DOD_ITEMS[k] = spy[k];
  renderDod({ ledger: createLedger(), root: ROOT });
  for (let k = 0; k < saved.length; k++) DOD_ITEMS[k] = saved[k];
  chk("renderDod invokes every item's check", called.size === DOD_ITEMS.length, `${called.size} of ${DOD_ITEMS.length}`);
}

// ---------------------------------------------------------------------------
section("13. 'enforced by' names something that exists");
// ---------------------------------------------------------------------------
{
  // Ten items used to name a gate that exists nowhere in the code
  // (`clean-room-release`, `trace-gate`, `independent-reviewer-gate`, …). A report
  // that says "enforced by X" when X was never implemented overstates the harness,
  // and the reader has no way to tell which of the twenty claims are real.
  const gateSource = ["lib/gates/blockers.mjs", "lib/gates/subset-gate.mjs", "lib/gates/refusals.mjs", "lib/gates/settle.mjs", "lib/gates/ledger-facts.mjs"]
    .map((f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8")).join("\n");
  const ruleNames = new Set([...gateSource.matchAll(/rule: "([a-z-]+)"/g)].map((m) => m[1]));

  chk("every item declares a kind", DOD_ITEMS.every((i) => ["rule", "settle", "none"].includes(i.kind)));
  const badRule = DOD_ITEMS.filter((i) => i.kind === "rule" && !ruleNames.has(i.enforcedBy));
  chk("every rule-enforced item names a rule the gate source defines", badRule.length === 0, badRule.map((i) => `${i.id}:${i.enforcedBy}`).join(","));
  const badSettle = DOD_ITEMS.filter((i) => i.kind === "settle" && !(i.gapRe instanceof RegExp));
  chk("every settle-enforced item names the gap it is enforced by", badSettle.length === 0, badSettle.map((i) => i.id).join(","));
  const badNone = DOD_ITEMS.filter((i) => i.kind === "none" && i.enforcedBy !== "none" && i.enforcedBy !== "this report");
  chk("an unenforced item says none, not a gate name", badNone.length === 0, badNone.map((i) => `${i.id}:${i.enforcedBy}`).join(","));

  // The settle claims are behavioural: the gate must actually produce the gap.
  const empty = createLedger();
  // The artifact item is enforced by a release ASF watched fail, so the ledger has
  // to carry one: an empty ledger has no clean-room entry and that is not a gap.
  empty.append({ kind: "clean-room", result: "fail", package: "pi-aia-asf", command: "npm i -g pi-aia-asf", root: ROOT });
  const gaps = [
    ...sessionFacts(empty, { scale: "standard", root: ROOT, storeTouched: true }).missing,
    ...decideSettlement(empty, { scale: "standard", root: ROOT, webTouched: true, storeTouched: true, sourceMutated: true, testRunRecorded: false, untracedMet: ["spc-1"] }).missing,
  ];
  const settleItems = DOD_ITEMS.filter((i) => i.kind === "settle");
  const unmatched = settleItems.filter((i) => !gaps.some((g) => i.gapRe.test(g)));
  chk("every settle-enforced item's gap is produced by the gate", unmatched.length === 0, unmatched.map((i) => `${i.id}:${i.gapRe}`).join(" | "));
}

// ---------------------------------------------------------------------------
section("13. the rendered counts match the rendered marks");
// ---------------------------------------------------------------------------
{
  const ledger = ledgerWith([
    { kind: "suite-run", command: "npm test", exitCode: 0, durationMs: 1000, testCount: 10, scope: "full", root: ROOT },
    { kind: "health-run", verdict: "pass", scanned: 8, level: "standard", root: ROOT },
  ]);
  const body = renderDod({ ledger, root: ROOT });
  const marks = { "✓": 0, "?": 0, "–": 0, "⚑": 0 };
  for (const line of body.split("\n")) {
    const m = /^- ([✓?–⚑]) /.exec(line);
    if (m) marks[m[1]]++;
  }
  const summary = /_(\d+) verified · (\d+) not observed · (\d+) not applicable · (\d+) attested/.exec(body);
  chk("the summary line is present", !!summary, body.split("\n").slice(-2).join(" "));
  if (summary) {
    chk("verified count matches the ✓ marks", Number(summary[1]) === marks["✓"], `${summary[1]} vs ${marks["✓"]}`);
    chk("not-observed count matches the ? marks", Number(summary[2]) === marks["?"], `${summary[2]} vs ${marks["?"]}`);
    chk("not-applicable count matches the – marks", Number(summary[3]) === marks["–"], `${summary[3]} vs ${marks["–"]}`);
    chk("attested count matches the ⚑ marks", Number(summary[4]) === marks["⚑"], `${summary[4]} vs ${marks["⚑"]}`);
    chk("the four counts add up to the item count", Number(summary[1]) + Number(summary[2]) + Number(summary[3]) + Number(summary[4]) === DOD_ITEMS.length);
  }
  // Three, not two: the health run measured every metric (no skippedMetrics), so
  // the model item is verified too. The count is the point — it is computed, and
  // each tick traces to an entry.
  chk("a green suite and a passing health gate produce exactly three ticks", marks["✓"] === 3, `${marks["✓"]}`);
}

// ---------------------------------------------------------------------------
section("14. the checklist still names every item and its class");
// ---------------------------------------------------------------------------
{
  const out = renderChecklist();
  chk("every item appears", DOD_ITEMS.every((i) => out.includes(i.text)));
  chk("every item names its enforcement class", DOD_ITEMS.every((i) => out.includes(`class ${i.klass}`)));
  chk("the checklist is not a report of ticks", !out.includes("✓"));
}

// ---------------------------------------------------------------------------
section("15. the merged checklist: one vocabulary, every item honest");
// ---------------------------------------------------------------------------
{
  // `QA_CHECKLIST` and `DOD_ITEMS` were two lists of the same thing. The QA list
  // had fourteen items and was rendered as `[ ]` boxes nobody filled; the DoD list
  // had ten and was rendered with ticks nobody computed. Two vocabularies for one
  // checklist is how an item disappears from both.
  const typesSrc = fs.readFileSync(new URL("../lib/extension/types.ts", import.meta.url), "utf-8");
  chk("NEGATIVE: the duplicate QA_CHECKLIST vocabulary is gone", !/export const QA_CHECKLIST/.test(typesSrc));

  const ids = DOD_ITEMS.map((i) => i.id);
  chk("the checklist covers every item the QA list carried",
    ["build", "tests", "regression", "triggers", "artifact", "observable", "browser", "specs", "trace", "code-health", "model", "surface", "e2e", "honest"].every((k) => ids.includes(k)),
    ids.join(", "));
  chk("no item id is duplicated", new Set(ids).size === ids.length);

  const empty = { ledger: createLedger(), root: ROOT, specs: [], artifacts: [], untracedMet: [] };
  const states = DOD_ITEMS.map((i) => itemState(i, empty).state);
  chk("NEGATIVE: no item is verified on an empty session", !states.includes(VERIFIED), states.join(","));
  chk("every item resolves to one of the four states", states.every((s) => [VERIFIED, UNOBSERVED, NOT_APPLICABLE, ATTESTED].includes(s)));
  chk("and every item explains itself", DOD_ITEMS.every((i) => itemState(i, empty).why.length > 10));

  // Every item that HAS a producer must reach a non-attested state when that
  // producer speaks. `security` is the exception by design: it only leaves
  // `attested` when a findings list exists, which this install cannot produce.
  const wired = ["tests", "browser", "code-health", "model", "perf", "artifact", "specs", "trace", "docs", "review"];
  chk("every item with a producer is wired to a real check",
    wired.every((id) => DOD_ITEMS.find((i) => i.id === id).check(empty).state !== ATTESTED),
    wired.filter((id) => DOD_ITEMS.find((i) => i.id === id).check(empty).state === ATTESTED).join(", "));
  chk("security is wired too — it leaves attested once a finding exists",
    DOD_ITEMS.find((i) => i.id === "security").check({ findings: [{ id: "X", severity: "high" }], securityAcceptances: [] }).state === UNOBSERVED);

  const noProducer = ["build", "regression", "triggers", "observable", "surface", "e2e"];
  chk("every item with no producer is attested with a reason",
    noProducer.every((id) => {
      const r = DOD_ITEMS.find((i) => i.id === id).check(empty);
      return r.state === ATTESTED && /no producer|records no|has no|records that|records suite runs|the observable end state/.test(r.why);
    }),
    noProducer.map((id) => `${id}:${DOD_ITEMS.find((i) => i.id === id).check(empty).why.slice(0, 40)}`).join(" | "));
}

// ---------------------------------------------------------------------------
section("16. the artifact, spec and trace producers");
// ---------------------------------------------------------------------------
{
  const clean = ledgerWith([{ kind: "clean-room", package: "pi-aia-asf@1.0.0", command: "npm run release", result: "pass", root: ROOT }]);
  chk("a clean-room pass verifies the artifact item", checkArtifact({ ledger: clean, root: ROOT }).state === VERIFIED);

  const failed = ledgerWith([{ kind: "clean-room", package: "pi-aia-asf@1.0.0", command: "npm run release", result: "fail", root: ROOT }]);
  const f = checkArtifact({ ledger: failed, root: ROOT });
  chk("NEGATIVE: a failed release does not", f.state === UNOBSERVED);
  chk("and it says the shipped thing is unverified", /unverified/.test(f.why), f.why);
  chk("NEGATIVE: no release at all is not a pass", checkArtifact({ ledger: createLedger(), root: ROOT }).state === UNOBSERVED);

  chk("no MUST spec is NOT APPLICABLE", checkSpecs({ specs: [{ id: "s", priority: "should", status: "open" }] }).state === NOT_APPLICABLE);
  chk("an open MUST spec is not a pass", checkSpecs({ specs: [{ id: "s1", priority: "must", status: "open" }] }).state === UNOBSERVED);
  chk("a retired MUST spec counts as closed", checkSpecs({ specs: [{ id: "s1", priority: "must", status: "obsolete" }] }).state === VERIFIED);
  chk("all met verifies the item", checkSpecs({ specs: [{ id: "s1", priority: "must", status: "met" }] }).state === VERIFIED);

  chk("NEGATIVE: no met spec is NOT APPLICABLE, not a clean trace",
    checkTrace({ specs: [{ id: "s", status: "open" }], untracedMet: [] }).state === NOT_APPLICABLE);
  chk("a met spec with a resolving trace verifies the item",
    checkTrace({ specs: [{ id: "s", status: "met" }], untracedMet: [] }).state === VERIFIED);
  const untraced = checkTrace({ specs: [{ id: "s", status: "met" }], untracedMet: ["s"] });
  chk("NEGATIVE: a met spec with no trace does not", untraced.state === UNOBSERVED);
  chk("and it names the spec", /s/.test(untraced.why), untraced.why);
}

// ---------------------------------------------------------------------------
section("17. the reviewer gate: large work only, and citations must resolve");
// ---------------------------------------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "asf-dod-review-"));
  fs.mkdirSync(path.join(tmp, ".asf"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "lib"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "lib", "real.mjs"), "export const a = 1;\nexport const b = 2;\n");

  chk("small work is NOT APPLICABLE — the gate is large-work only",
    checkReview({ scale: "small", root: tmp, fs }).state === NOT_APPLICABLE);
  chk("NEGATIVE: large work with no report is not a pass",
    checkReview({ scale: "large", root: tmp, fs }).state === UNOBSERVED);
  chk("and it names the path it looked for", /\.asf\/review\.md/.test(checkReview({ scale: "large", root: tmp, fs }).why));

  fs.writeFileSync(path.join(tmp, ".asf", "review.md"), "### Ghost — Major\n**Scope:** `lib/ghost.mjs:1-3`\n");
  const bad = checkReview({ scale: "large", root: tmp, fs });
  chk("NEGATIVE: a citation that does not resolve is not a review", bad.state === UNOBSERVED, bad.why);
  chk("and it says the report is fabricated compliance", /fabricated compliance/.test(bad.why), bad.why);

  fs.writeFileSync(path.join(tmp, ".asf", "review.md"), "### Real — Major\n**Scope:** `lib/real.mjs:1-2`\n");
  chk("a report whose citations resolve verifies the item",
    checkReview({ scale: "large", root: tmp, fs }).state === VERIFIED);

  fs.writeFileSync(path.join(tmp, ".asf", "review.md"), "Just prose, no findings at all.\n");
  const empty = checkReview({ scale: "large", root: tmp, fs });
  chk("NEGATIVE: a report with no finding and no scope is agreement, not a review", empty.state === UNOBSERVED, empty.why);

  // The module behind it was unreachable from the extension entry point: the skill
  // told the agent to treat an unresolvable citation as `not run` and nothing
  // enforced it. A rule about trustworthiness that lives only in markdown is a rule
  // an agent can satisfy by nodding.
  const reach = fs.readFileSync(new URL("../lib/gates/dod-checks.mjs", import.meta.url), "utf-8");
  chk("the review module is now imported by the gate that judges it", /from "\.\.\/review\.mjs"/.test(reach));
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section("18. a gate that never ran is not a gate that passed");
// ---------------------------------------------------------------------------
{
  const { renderCompletionGate } = await import("../lib/gates/settle.mjs");
  // The report passed `runtime.lastSettleDecision || { missing: [] }`, so a session
  // where the gate had never run rendered "all session facts recorded: health verdict,
  // full-suite green run, browser verification" — a pass for a check that did not
  // happen, in the one document whose job is to prevent exactly that.
  // Wrapped: without the guard the renderer throws on `null.reported`, and a crash is
  // a less readable failure than a named check.
  let never;
  try {
    never = renderCompletionGate(null);
  } catch (e) {
    never = `THREW: ${e && e.message}`;
  }
  chk("NEGATIVE: no decision is not a pass", !/all session facts recorded/.test(never), never);
  chk("and it says the gate has not run", /has not run this session/.test(never), never);
  chk("and that nothing is verified", /nothing is verified/.test(never), never);

  const clean = renderCompletionGate({ missing: [], reported: [] });
  chk("a decision with no gaps does say the facts are recorded", /all session facts recorded/.test(clean), clean);

  const gaps = renderCompletionGate({ missing: ["the suite was not run"] });
  chk("a decision with gaps lists them", /the suite was not run/.test(gaps));
  chk("and says they are not verified", /not verified/.test(gaps));

  const reported = renderCompletionGate({ missing: [], reported: ["a human must sign this"] });
  chk("a human-only gap is reported, not read as clean", /a human must sign this/.test(reported) && !/all session facts recorded/.test(reported), reported);

  // The caller must pass null, not a fabricated empty decision.
  const src = fs.readFileSync(new URL("../lib/extension/commands/inspect.ts", import.meta.url), "utf-8");
  chk("NEGATIVE: the report does not fabricate an empty decision",
    !/lastSettleDecision \|\| \{ missing: \[\] \}/.test(src));
  chk("it passes null so the renderer can tell the difference", /lastSettleDecision \|\| null/.test(src));
}

// The runner reads the verdict from the process, not from stdout: a suite that
// prints "116/116 passed" and exits 0 is green, and one that exits 1 is not.
export const selfReports = true;

console.log(`\n${pass}/${pass + fail} passed`);
if (fail) process.exit(1);
