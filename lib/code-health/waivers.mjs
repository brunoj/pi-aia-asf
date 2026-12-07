/**
 * ADR-0013: these rules are behavioural invariants over access paths, never product
 * rules — a driver name is a hint, an unclassifiable store is reported undeclared.
 *
 * The waiver, for the rules that are line-scoped.
 *
 * A rule with no escape hatch is a rule that gets switched off: the project cannot
 * say "this read is cold and I know it", so it disables the metric and loses the
 * findings it wanted. `asf-perf-accept: <reason>` is that hatch, and the reason is
 * carried into the report so the waiver is a decision someone can read rather than
 * a silence.
 *
 * The comment covers its own line and the next one, which is where a waiver sits
 * when it is written above the code it excuses.
 */
import { lineOf } from "./index-coverage.mjs";

/** The waiver, anywhere in a file. */
export const WAIVER_RE = /asf-perf-accept\s*:\s*([^\n]+)/g;

/** Every waiver in a file, as { line, reason }. */
export function waiversIn(text) {
  const out = [];
  for (const m of text.matchAll(WAIVER_RE)) out.push({ line: lineOf(text, m.index), reason: m[1].trim() });
  return out;
}

/** The waiver covering `line`, or null. */
export function waivedAt(waivers, line) {
  return waivers.find((w) => line >= w.line && line <= w.line + 1) || null;
}

/** Waivers by file, computed once per corpus. */
export function waiverIndex(corpus) {
  const map = new Map();
  for (const [rel, text] of corpus) map.set(rel, waiversIn(text));
  return map;
}

/**
 * Split findings into the ones that stand and the ones a waiver excuses.
 *
 * A waived finding is not deleted: it is reported with its reason, because a
 * waiver nobody can see is indistinguishable from a rule that stopped working.
 */
export function applyWaivers(index, findings) {
  const kept = [];
  const waived = [];
  for (const f of findings) {
    const w = waivedAt(index.get(f.file) || [], f.line);
    if (w) waived.push({ ...f, reason: w.reason });
    else kept.push(f);
  }
  return { kept, waived };
}
