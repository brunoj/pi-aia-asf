/**
 * Run history: the only way a run enters it, and the only way one leaves `current`.
 *
 * Split out of `state.ts` (0.21.11): history is about run identity and `state.ts` is
 * about the file, and together they outgrew the file limit ASF enforces on everyone
 * else. Re-exported from `state.ts`, so no caller changed.
 */

import type { AsfState, ProjectStateFile } from "./types.ts";

const MAX_HISTORY = 20;

/**
 * What makes two history entries the SAME run. The runId when it has one; the start
 * otherwise, so entries written before runIds were recorded still deduplicate.
 */
export function historyKey(e: { runId?: string | null; startedAt?: string } | null | undefined): string {
  if (!e) return "|";
  return `${e.runId || ""}|${e.startedAt || ""}`;
}

/**
 * Archive one finished run — the ONLY way a run enters history.
 *
 * Idempotent by run identity, because the same close can reach here twice: two sessions
 * on one project key each hold their own in-memory copy, and a close from one can be
 * replayed after the other restored the run (observed live as one run archived twice,
 * minutes apart). Without this, "the next run is judged separately" is not actually
 * guaranteed by the record, and nothing in the entry identified which run it was.
 */
export function archiveRun(file: ProjectStateFile, state: AsfState | null | undefined, { by = "auto" }: { by?: string } = {}): { duplicate: boolean } {
  const now = new Date().toISOString();
  const entry = {
    runId: state?.runId || null,
    workType: state?.workType || "auto",
    phase: state?.phase || "none",
    startedAt: state?.startedAt || state?.updatedAt || now,
    endedAt: now,
    by,
  };
  const key = historyKey(entry);
  const list = Array.isArray(file.history) ? file.history : [];
  const id = entry.runId;
  // The tombstone is written even for a duplicate close: what matters is that this run
  // has closed, not how many times somebody noticed.
  if (id) file.closedRuns = [...new Set([...closedOf(file), id])].slice(-MAX_HISTORY);
  if (list.some((h) => historyKey(h) === key)) return { duplicate: true };
  file.history = [...list, entry].slice(-MAX_HISTORY);
  return { duplicate: false };
}

/** Which runs this file records as closed. Defensive: the file can be hand-edited. */
export function closedOf(file: ProjectStateFile | null | undefined): string[] {
  const list = file && Array.isArray(file.closedRuns) ? file.closedRuns : [];
  return list.filter((x): x is string => typeof x === "string" && x.length > 0);
}

/** Union two histories by run identity — neither side may erase or duplicate the other's. */
export function mergeHistory(incoming: ProjectStateFile, onDisk: ProjectStateFile | null): void {
  const list = Array.isArray(onDisk?.history) ? [...(onDisk?.history || [])] : [];
  for (const h of Array.isArray(incoming.history) ? incoming.history : []) {
    if (!list.some((x) => historyKey(x) === historyKey(h))) list.push(h);
  }
  list.sort((x, y) => String(x.endedAt || "").localeCompare(String(y.endedAt || "")));
  incoming.history = list.slice(-MAX_HISTORY);
}

/**
 * Which run, if any, `current` may hold after a merge.
 *
 * A CLOSE IS MONOTONIC. A run that has been archived stays closed, whoever wrote the file
 * last: without this, a session holding a copy loaded before the close writes its stale
 * `current` back and the run is open again — observed live as a run closed at 01:19,
 * closed again at 01:21, and still open afterwards, so the next work was judged against a
 * run that had already been settled. The tombstone is the runId, so a NEW run (new id) is
 * never affected.
 *
 * ...and so is an OPEN one. A writer that loaded the file before the run existed has no
 * `current` at all, and its save used to take the open run off disk for everybody else;
 * only the mirror in the session that opened it could put it back, so a run survived
 * exactly as long as the process that started it. A writer may clear `current` by closing
 * a run (the tombstone), never by having never known about it.
 */
export function resolveCurrent(incoming: ProjectStateFile, onDisk: ProjectStateFile | null): void {
  const opened = onDisk?.current;
  const closed = [...new Set([...closedOf(incoming), ...closedOf(onDisk)])].slice(-MAX_HISTORY);
  incoming.closedRuns = closed;
  if (incoming.current?.runId && closed.includes(incoming.current.runId)) incoming.current = null;
  if (!incoming.current && opened?.runId && !closed.includes(opened.runId)) incoming.current = JSON.parse(JSON.stringify(opened));
}

