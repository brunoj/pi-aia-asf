/**
 * The contract, re-stated after a compaction.
 *
 * A compaction drops the text the agent read. The traces say what that costs: across
 * ten sessions there were 1,588 compactions, and only 18 library reads within 200
 * entries of one — 1.1%. The instructions were read once, if at all, and then gone.
 *
 * So the six non-negotiables come back once per compaction, short enough to be read
 * and specific enough to act on. This is availability, not persuasion: the same text
 * delivered every turn would be context rot, and the research is clear that longer
 * context makes every model worse. Once per compaction is the smallest dose that
 * survives the mechanism that erases it.
 *
 * The rules live in the references; this is the floor, and it says so.
 */
import path from "node:path";

/** The six rules that hold in every phase of implementation work. */
export const CONTRACT = [
  "test-first: tests with the code; every fixed bug gets a regression test",
  "browser-verify every interface the change touches, or record n/a with a reason",
  "bounded waits: explicit timeout, 30 min ceiling, waiver one run only",
  "no stubs, no fake data, no invented facts",
  "health gate: fix the cause, not the threshold",
  "trace before claiming delivered: specs met with evidence",
];

/** The references a phase is held to. Empty means the phase's own reference is enough. */
export const PHASE_READS = {
  implementation: ["06b-testing-qa", "06c-code-quality", "06i-completeness"],
  verification: ["06b-testing-qa", "06i-completeness"],
  release: ["07-release"],
};

/** The reads for a phase, as absolute paths the agent can open. */
export function phaseReads(phase, referencesDir) {
  const refs = PHASE_READS[String(phase || "")] || [];
  return refs.map((r) => path.join(referencesDir, `${r}.md`));
}

/**
 * The steer. `compaction` is the ordinal, and it is in the text on purpose: steers
 * are delivered once per text, so an identical re-statement would be swallowed by
 * the dedupe exactly when it is needed.
 */
export function contractSteer({ phase, compaction, referencesDir }) {
  const reads = phaseReads(phase, referencesDir);
  const lines = [
    `ASF contract (re-stated after compaction ${compaction} — the text you read before it is gone):`,
    ...CONTRACT.map((r) => `  - ${r}`),
  ];
  if (reads.length) lines.push(`  mandatory reads for ${phase}: ${reads.join(", ")}`);
  lines.push("Guidance, not a stop. The rules themselves live in the references.");
  return lines.join("\n");
}
