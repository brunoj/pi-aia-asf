/**
 * The decision floor's facts, read from the register at settle time.
 *
 * Split out of the settle handler (0.21.11): it is a question about the decision
 * register, not about settling, and the handler had outgrown the file limit ASF
 * enforces on everyone else.
 */

import type { AsfState } from "./types.ts";
import { measureRootFor } from "./run.ts";
import { runtime } from "./runtime.ts";
import { readProjectConfig } from "../gates/config.mjs";
import { registerAt, relativeTo } from "../decisions/consult.mjs";
import { decisionGaps, touchedGoverned, reopensNow } from "../gates/decisions.mjs";
import { matchesAny } from "../decisions/glob.mjs";

/**
 * Returns an empty list when the project switched the floor off. A register that
 * cannot be read must not stop the run from closing — the register's own checks
 * report that; the completion gate does not punish it.
 */
export function decisionFacts(state: AsfState) {
  try {
    // The register follows the code (ADR-0005). Reading it at the session workspace
    // meant a session started in a parent repo judged every run against an empty
    // register while the tool wrote the real one under the project — a floor that
    // could never fire.
    const root = measureRootFor(state);
    const cfg = readProjectConfig(root);
    if (cfg["gate.decisions.at_settle"] === false) return [];
    const { records } = registerAt(root, cfg);
    const touched = relativeTo(root, state.filesTouched || []);
    const governedTouched = touchedGoverned(touched, records, matchesAny);
    const ids = [...new Set(governedTouched.map((g: { id: string }) => g.id))];
    return decisionGaps({
      sourceChanged: !!state.sourceMutated,
      governedTouched,
      cited: runtime.decisionsCited,
      recorded: runtime.decisionsRecorded,
      superseded: runtime.decisionsSuperseded,
      recordedText: runtime.decisionsRecordedText,
      unreadGoverned: ids,
      read: runtime.decisionsRead,
      reopens: reopensNow(state.objective, records),
    });
  } catch {
    return [];
  }
}
