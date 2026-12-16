/**
 * The idle debt report.
 *
 * When a session has no open run, ASF is gating nothing — it is idle. That is the
 * one moment to tell the PO what the project's inherited debt is and what would fix
 * it, because the report is not competing with the work and nobody is being steered.
 *
 * The rule it serves: absolute health is the goal, but past debt must not create a
 * loop. So the debt is not silently waived — it is REPORTED, in full, with every
 * actionable point, at the moment the PO can act on it. "Fix all debt" then has a
 * complete work list behind it.
 *
 * ADR-0019 — the debt is reported, never a blocker. This is the reporting half of
 * that decision, and it is why the report fires when NO run is open rather than
 * inside a gate that would then block on it forever.
 *
 * Once per session, and only when there is debt. The report is read from the file
 * `asf_health` writes, so an idle session does not run 17 metrics to repeat a
 * measurement it already has; a project that has never been measured is measured
 * once, on its first idle moment.
 */

import type { InputChannel } from "../../gates/input-channel.d.mts";
import { runtime } from "../runtime.ts";
import { runRoot } from "../paths.ts";
import { channelFor } from "../channel.ts";
import { readBaseline, readDebtReport, stableDebtFile, writeBaseline, writeDebtReport, type DebtCache } from "../health-debt.ts";
import { debtCounts, debtReport, ratchetBaseline } from "../../code-health/debt.mjs";

/** The entry shape the settle boundary carries; `settle.ts` names it the same way. */
type Entry = Record<string, unknown>;

/**
 * The report for an idle session, or null when there is nothing to say.
 *
 * `channel` only decides the closing line: in a ticket session the PO answers on
 * the ticket, so the report says where to put it.
 */
export async function idleDebtEntry(project: string, channel?: InputChannel | null): Promise<Entry | null> {
  if (runtime.debtReported) return null;
  let cache = readDebtReport(project);
  if (!cache) cache = await measureOnce(project);
  if (!cache || !cache.report) return null;
  // A report with no debt and no regression is not a report. `debtReport` returns ""
  // in that case, so this is the same fact stated once.
  runtime.debtReported = true;
  return {
    type: "custom_message",
    customType: "asf-debt",
    content: withRelay(cache.report, channel, project),
    display: true,
  } as Entry;
}

/**
 * Measure once, for a project that has never had a health run.
 *
 * A failure here is not a failure to settle: the idle report is guidance, and a
 * session that cannot measure its debt must still be able to end its turn.
 */
async function measureOnce(project: string): Promise<DebtCache | null> {
  try {
    const { runHealth } = await import("../../code-health/index.mjs");
    const { measureRoot } = await import("../run.ts");
    const root = await measureRoot();
    const res = await runHealth(root, []);
    const baseline = readBaseline(root);
    const at = new Date().toISOString();
    const cache: DebtCache = { at, report: debtReport(res.rows, baseline), ...debtCounts(res.rows, baseline) };
    writeBaseline(root, ratchetBaseline(baseline, res.rows, { at }));
    writeDebtReport(project, cache);
    return cache;
  } catch {
    return null;
  }
}

/**
 * The entries an idle session should receive: the debt report, or none.
 *
 * Lives here rather than in `settle.ts` because it is the debt module's own
 * concern — the settle handler only decides WHEN to ask, and asking is one call.
 * A failure to report is never a failure to settle: this is guidance.
 */
export async function idleDebtEntries(
  project: string,
  pi?: { getAllTools?: () => Array<string | { name?: string }> },
): Promise<Entry[]> {
  try {
    const entry = await idleDebtEntry(project, channelFor(pi));
    return entry ? [entry] : [];
  } catch {
    return [];
  }
}

/**
 * Where to put the report in a ticket session.
 *
 * The PO answers on the ticket, so a report that only exists in a TUI they are not
 * watching is a report nobody reads. The tool is named rather than described: a
 * "relay it somewhere" instruction is the vague wording this project keeps fixing.
 *
 * It used to say "put the list on the ticket" — which cannot be done. A real debt
 * report is tens of thousands of characters (betamaxx's is 32,261) and a ticket note
 * caps at 2,000, so the instruction was unactionable in exactly the way this project
 * keeps fixing: it named a tool and left the reader to discover the constraint by
 * failing. So the line names the file that holds the full report, states the cap, and
 * says what to put in the note. The full report stays on disk; the note is the index.
 *
 * ADR-0019 — the debt is REPORTED, never a blocker, and the report is only worth
 * writing if it can be acted on. An instruction the reader cannot follow is not a
 * report; it is a note to nobody, which is the loop the decision exists to break.
 */
function withRelay(report: string, channel?: InputChannel | null, project?: string): string {
  if (!channel || channel.kind !== "work-item") return report;
  const where = channel.item ? `"${channel.item}"` : "the claimed item";
  const file = stableDebtFile(runRoot());
  return (
    `${report}\n\nThis is a ticket session: the PO reads the ticket, not this TUI. Put a summary on ${where} ` +
    `with \`bmx_ticket_progress\` — the counts per metric, the worst few locations, and the path \`${file}\` ` +
    `that holds the full report. A note caps at 2,000 characters and this report is ${report.length}, ` +
    `so do not try to paste it; the file is the record and the note is the pointer.`
  );
}
