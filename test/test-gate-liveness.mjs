/**
 * A gate must be closable, and its evidence must be recordable.
 *
 * Three bugs in the session traces were the same shape: something a gate depends
 * on did not exist, and nothing noticed because no test asked.
 *
 *   - `settle.ts` emitted a `gate-verdict` with no `scanned`, so the validator
 *     rejected it on EVERY settle — 11,052 rejections in one session. The gate's
 *     own verdict was the one piece of evidence the ledger never held.
 *   - `ctx.impactStated` was read by the subset gate and never set by any caller,
 *     so the steer named an exit with no mechanism behind it (320 steers).
 *   - `gate-state.ts` exported flags nothing assigned (`impactStated`,
 *     `reanchorsThisRun`, `dirtyCache`, `lastSettleDecision`), and a narrated wait
 *     CREATED tracked work that no resolve/park call could ever close.
 *
 * Each is cheap to check statically, and each is checked here. The checks use the
 * TypeScript parser rather than regexes: a regex cannot tell a comment from code,
 * a regex literal from a string, or a shorthand property from a missing one — and
 * the first version of this suite produced exactly those three false positives.
 *
 *   1. every ledger-kind emitter produces an entry its validator accepts;
 *   2. every context field a blocker reads is set by the caller;
 *   3. no module-level flag is exported and never assigned;
 *   4. the ledger does not grow without bound on state it only reads the latest of;
 *   5. a narrated wait annotates open work and never invents it.
 */

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { ENTRY_KINDS, createLedger, validateEntry } from "../lib/gates/ledger.mjs";
import { createTracked, noteTrackedCall, danglingGaps } from "../lib/gates/tracked.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

let pass = 0, fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const walkFiles = (dir, out = []) => {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) walkFiles(rel, out);
    else if (/\.(ts|mjs)$/.test(e.name)) out.push(rel);
  }
  return out;
};

const parsed = new Map();
function parse(rel) {
  if (parsed.has(rel)) return parsed.get(rel);
  const text = read(rel);
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true,
    rel.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  parsed.set(rel, sf);
  return sf;
}

function walk(node, fn) {
  fn(node);
  ts.forEachChild(node, (c) => walk(c, fn));
}

/** Property names of an object literal, and whether any property is a spread. */
function propsOf(obj) {
  const names = new Set();
  let spread = false;
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p)) names.add(p.name.getText());
    else if (ts.isShorthandPropertyAssignment(p)) names.add(p.name.text);
    else if (ts.isSpreadAssignment(p)) spread = true;
  }
  return { names, spread };
}

/** The fields each ledger kind requires, mirroring VALIDATORS in ledger.mjs. */
const REQUIRED = {
  "suite-run": ["command", "exitCode", "durationMs", "testCount"],
  "health-run": ["level", "verdict", "scanned"],
  "baseline-run": ["command", "exitCode", "failing", "scope", "head"],
  "browser-verify": ["page", "action", "assertion"],
  "browser-na": ["reason"],
  "clean-room": ["package", "result"],
  "spec-transition": ["specId", "status", "evidence"],
  "gate-verdict": ["gate", "fired", "scanned"],
  "gate-block": ["gate", "rule", "reason"],
};

/** The nearest enclosing function, so a check cannot borrow a neighbour's `.ok`. */
function enclosingFunction(node) {
  let p = node.parent;
  while (p) {
    if (ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isArrowFunction(p) || ts.isMethodDeclaration(p)) return p;
    p = p.parent;
  }
  return null;
}

const files = walkFiles("lib");

// ─── 1. Emitter / validator contract ───────────────────────────────────────

console.log("── 1. Every ledger emitter produces an entry its validator accepts");

let emitters = 0, mismatches = [], unchecked = [];

for (const rel of files) {
  const sf = parse(rel);
  walk(sf, (n) => {
    if (!ts.isCallExpression(n)) return;
    const callee = n.expression;
    if (!ts.isIdentifier(callee) || callee.text !== "appendEvidence") return;
    const arg = n.arguments[0];
    if (!arg || !ts.isObjectLiteralExpression(arg)) return;

    const { names, spread } = propsOf(arg);
    const kindProp = arg.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === "kind");
    const kind = kindProp && ts.isStringLiteral(kindProp.initializer) ? kindProp.initializer.text : null;

    // A computed kind or a spread cannot be checked field-by-field, so the
    // invariant becomes the one that matters: the call site must INSPECT the
    // result. An emitter that ignores a rejection is how the gate's own verdict
    // vanished 11,052 times.
    if (!kind || spread) {
      // Scoped to the enclosing function: a 500-character window reached into the
      // NEXT emitter's `.ok` check and let an ignoring emitter pass (mutation-tested).
      const scope = enclosingFunction(n);
      const text = scope ? scope.getText(sf) : sf.text.slice(n.end, n.end + 300);
      if (!/\.ok\b/.test(text)) unchecked.push(`${rel}: spread/computed entry whose result is never inspected`);
      return;
    }
    if (!ENTRY_KINDS.includes(kind)) return; // history kinds go to the event channel
    emitters++;
    const missing = (REQUIRED[kind] || []).filter((f) => !names.has(f));
    if (missing.length) mismatches.push(`${rel}: ${kind} is missing ${missing.join(", ")}`);
  });
}

chk("at least one ledger emitter was found", emitters > 0, `${emitters} emitters`);
chk("no ledger emitter omits a field its validator requires", mismatches.length === 0,
  mismatches.join(" | ") || "the 11,052-rejection bug is closed");
chk("every spread/computed emitter inspects the result", unchecked.length === 0,
  unchecked.join(" | ") || "a rejection is never silently ignored");

// The specific one that caused the loop, pinned by name so a regression is obvious.
const settleVerdict = (() => {
  let found = null;
  walk(parse("lib/extension/handlers/settle.ts"), (n) => {
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || n.expression.text !== "appendEvidence") return;
    const a = n.arguments[0];
    if (!a || !ts.isObjectLiteralExpression(a)) return;
    const k = a.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === "kind");
    if (k && ts.isStringLiteral(k.initializer) && k.initializer.text === "gate-verdict") found = propsOf(a).names;
  });
  return found;
})();
chk("the completion gate's own verdict carries `scanned`",
  !!settleVerdict && settleVerdict.has("scanned"),
  "without it every settle wrote a rejected entry instead of a verdict");

// ─── 2. Every context field a blocker reads is set by the caller ───────────

console.log("\n── 2. No blocker reads a context field the caller never sets");

const ctxReads = new Set();
walk(parse("lib/gates/blockers.mjs"), (n) => {
  if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "ctx") {
    ctxReads.add(n.name.text);
  }
});

let ctxSet = new Set();
walk(parse("lib/extension/handlers/tool-call.ts"), (n) => {
  if (!ts.isPropertyAssignment(n) || n.name.getText() !== "ctx" || !ts.isObjectLiteralExpression(n.initializer)) return;
  ctxSet = propsOf(n.initializer).names;
});

const unset = [...ctxReads].filter((f) => !ctxSet.has(f));
chk("the blockers read at least one context field", ctxReads.size > 0, [...ctxReads].join(", "));
chk("every context field a blocker reads is set by the caller", unset.length === 0,
  unset.length ? `never set: ${unset.join(", ")}` : "no gate depends on a flag nothing writes");

// The same question for the settle gate's options. `channel` is the one that
// matters most: without it the dangling-work steer says "park it where a reviewer
// sees it" instead of naming the tool, and in a ticket session the agent then asks
// in the CLI — which blocks the session on someone who is not watching it.
const settleOpts = new Set();
walk(parse("lib/extension/handlers/settle.ts"), (n) => {
  if (!ts.isCallExpression(n)) return;
  if (n.expression.getText() !== "decideSettlement") return;
  const arg = n.arguments[1];
  if (arg && ts.isObjectLiteralExpression(arg)) propsOf(arg).names.forEach((x) => settleOpts.add(x));
});
chk("the settle caller passes the input channel", settleOpts.has("channel"), [...settleOpts].sort().join(", "));
chk("and the tracked work it judges", settleOpts.has("tracked"));

// ─── 3. No module-level flag is exported and never assigned ────────────────

console.log("\n── 3. No exported flag is declared and never written");

const exportedLets = [];
walk(parse("lib/extension/gate-state.ts"), (n) => {
  if (!ts.isVariableDeclaration(n) || !ts.isIdentifier(n.name)) return;
  const list = n.parent;
  if (!ts.isVariableDeclarationList(list)) return;
  if (!(list.flags & ts.NodeFlags.Let)) return;
  const stmt = list.parent;
  const mods = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) || [] : [];
  if (mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) exportedLets.push(n.name.text);
});

const assigned = new Set();
for (const rel of files) {
  walk(parse(rel), (n) => {
    if (!ts.isBinaryExpression(n)) return;
    if (n.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
    // `flag = x` and `runtime.flag = x` are both writes: the runtime object is
    // where most of these live, and a check that only saw bare identifiers would
    // call every live flag dead.
    if (ts.isIdentifier(n.left)) assigned.add(n.left.text);
    else if (ts.isPropertyAccessExpression(n.left)) assigned.add(n.left.name.text);
  });
}

const deadFlags = exportedLets.filter((f) => !assigned.has(f));
chk("gate-state exports at least one mutable flag", exportedLets.length > 0, exportedLets.join(", "));
chk("every exported flag is assigned somewhere", deadFlags.length === 0,
  deadFlags.length ? `dead: ${deadFlags.join(", ")}` : "a flag no one writes cannot be an exit");

// ─── 4. The ledger does not grow without bound on state ────────────────────

console.log("\n── 4. Verdicts are state, not history");

const led = createLedger();
for (let i = 0; i < 50; i++) {
  led.append({ kind: "gate-verdict", gate: "completion", fired: i % 2 === 0, scanned: i });
}
chk("50 identical-gate verdicts collapse to one entry", led.entries.length === 1,
  `entries: ${led.entries.length} (was 88,638 in one session)`);
chk("the surviving entry is the LATEST verdict", led.entries[0].scanned === 49);
chk("the entry records how many it replaced", led.entries[0].fires === 50);
chk("the latest verdict still validates", validateEntry(led.entries[0]) === null);

led.append({ kind: "gate-verdict", gate: "secret", fired: true, scanned: 1 });
chk("a different gate keeps its own entry", led.entries.length === 2);

for (let i = 0; i < 5; i++) {
  led.append({ kind: "suite-run", command: "bash test/run-all.sh", exitCode: 0, durationMs: 10, testCount: 3 });
}
chk("history kinds are NOT collapsed (suite runs are distinct moments)",
  led.entries.filter((e) => e.kind === "suite-run").length === 5);

// ─── 5. A narrated wait annotates open work, never invents it ──────────────

console.log("\n── 5. A narrated wait cannot create unclosable work");

const empty = createTracked();
const invented = noteTrackedCall(empty, { toolName: "bmx_set_status", input: { status: "waiting for the reviewer to reply" } });
chk("NEGATIVE: a wait with nothing open creates no item", invented === null && Object.keys(empty.open).length === 0,
  "this invented `tool:bmx_set_status`, which no resolve/park call can ever close");

const claimed = createTracked();
noteTrackedCall(claimed, { toolName: "bmx_claim", input: { ticket_id: "abc123" } });
const annotated = noteTrackedCall(claimed, { toolName: "bmx_ticket_progress", input: { ticket_id: "abc123", text: "waiting for the reviewer to reply" } });
chk("POSITIVE: a wait on an OPEN item annotates it", annotated === "wait" && claimed.waits.includes("abc123"));
chk("the open item is unchanged (the wait did not reopen or duplicate it)",
  Object.keys(claimed.open).length === 1 && !!claimed.open.abc123);

const resolved = createTracked();
noteTrackedCall(resolved, { toolName: "bmx_claim", input: { ticket_id: "abc123" } });
noteTrackedCall(resolved, { toolName: "bmx_resolve", input: { ticket_id: "abc123" } });
chk("the annotated item is still closable by a resolve",
  Object.keys(resolved.open).length === 0 && danglingGaps(resolved).length === 0);

// ─── 6. A documented mechanism must be invoked ────────────────────────────
// `authority.eligibility` and `authority.transition` existed and nothing outside
// `authority.mjs` called them, so every gate stayed on probation forever and the
// delivery report described a ladder with no rungs. This is the `impactStated` shape:
// a documented mechanism that reads as a feature and behaves as decoration.
console.log("\n── 6. no documented mechanism is declared and never invoked");
const libFiles = walkFiles("lib");
const libText = libFiles.map((f) => read(f)).join("\n");
const outsideAuthority = libFiles
  .filter((f) => !f.endsWith("authority.mjs"))
  .map((f) => read(f))
  .join("\n");
chk("authority.eligibility is called outside authority.mjs", /\.eligibility\s*\(/.test(outsideAuthority));
chk("authority.transition is called outside authority.mjs", /\.transition\s*\(/.test(outsideAuthority));
chk("checkPromotion is defined and called", (libText.match(/checkPromotion/g) || []).length >= 2);

console.log(`\n${pass} passed, ${fail} failed`);
export default fail === 0;
