/**
 * Render the ledger for the delivery report.
 *
 * Split out of `ledger.mjs` (0.21.11) for the same reason: rendering is a
 * presentation concern and the store is a data concern.
 */

/**
 * Render the ledger section for the delivery report. Rendered from entries, so
 * what the reviewer reads is what was observed, not what was asserted.
 */
/** One ledger entry as one line. A table, so a new kind is a row. */
const RENDERERS = {
  "suite-run": (e) =>
    `- suite run: \`${e.command}\` → exit ${e.exitCode}, ${e.testCount} tests (${e.scope}), ${Math.round(e.durationMs / 1000)} s`,
  "baseline-run": (e) =>
    `- baseline \`${e.command}\` at ${String(e.head).slice(0, 8)} → exit ${e.exitCode}, ${e.failing.length} failing before this run touched anything`,
  "health-run": (e) =>
    `- /asf health (${e.level}): ${e.verdict}, scanned ${e.scanned}${e.scanned === 0 ? " — **examined nothing, not a pass**" : ""}`,
  "browser-verify": (e) => `- browser: ${e.page} → ${e.action} → asserts "${e.assertion}"`,
  "browser-na": (e) => `- browser n/a: ${e.reason}`,
  "clean-room": (e) => `- clean-room ${e.package}: ${e.result}`,
  "spec-transition": (e) => `- spec ${e.specId} → ${e.status}: ${String(e.evidence).slice(0, 120)}`,
  "gate-verdict": (e) => `- gate ${e.gate}: ${e.fired ? "FIRED" : "clear"}, scanned ${e.scanned}${e.scanned === 0 ? " (**not a pass**)" : ""}`,
  "gate-block": (e) =>
    `- gate ${e.gate} blocked ${e.rule}: ${e.reason}${e.bypassed ? ` — BYPASSED${e.bypassReason ? ` (${e.bypassReason})` : ""}` : ""}`,
};

export function renderLedger(ledger) {
  const lines = ["## Evidence ledger"];
  if (ledger.entries.length === 0) {
    lines.push("- (no evidence recorded this session — nothing was observed running)");
  }
  for (const e of ledger.entries) {
    const render = RENDERERS[e.kind];
    if (render) lines.push(render(e));
  }
  if (ledger.rejected.length) {
    lines.push(`- rejected entries (${ledger.rejected.length}): ${ledger.rejected.slice(0, 3).join("; ")}${ledger.rejected.length > 3 ? " …" : ""}`);
  }
  return lines.join("\n");
}
