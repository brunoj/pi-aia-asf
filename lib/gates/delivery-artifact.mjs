/**
 * Is this path a DELIVERY ARTIFACT?
 *
 * The principle: a delivery artifact is a file the delivery step writes to PERFORM
 * or RECORD the delivery — a deploy script, a run report, a ticket entry — not code
 * the gate measures.
 *
 * The bug it fixes: shipping counted as a source mutation. A ticket's deploy wrote
 * `.deploy-0639.sh` and `.bmx-entry-639.md`, ASF adopted them as source mutations,
 * moved the mutation clock, and the health verdict became stale by definition — so
 * the act of delivering invalidated the proof of delivery, and every deploy re-opened
 * the gap it had just closed. Measured on 2026-12-15: a Betamaxx run's `filesTouched`
 * held 10 files and **0 of them were source**; the trigger was `bash:scripted edit`.
 *
 * The default set is illustrative, not exhaustive. ASF does not enumerate every deploy
 * tool, and a list of products is the over-specificity this project keeps removing:
 * a project declares its own artifacts with `gate.deliveryArtifacts` (globs), and the
 * defaults cover the shapes seen in real sessions.
 *
 * What this does NOT do: it does not stop the file being written, and it does not hide
 * it from the subset gate. It only says the file is not evidence that the CODE changed.
 *
 * ADR-0019 — a health violation the baseline already recorded is reported debt, never a
 * blocker; only a metric worse than the baseline blocks, and the ratchet never rises.
 * This module is the sibling rule that makes ADR-0019 usable in practice: the debt rule
 * says a run is judged on what IT changed, and a deploy script is not a change to the
 * code the health gate measures. Without this split the debt rule still could not close
 * a run, because the deploy that delivers the fix moved the clock and made the verdict
 * stale — the run would owe a fresh measurement for a file it never edited.
 */

import path from "node:path";
import { globToRegExp } from "../code-health/glob.mjs";

/**
 * The shapes a delivery step writes, as globs relative to the project root.
 *
 * `.asf/reports/**` is ASF's own run report; `.deploy-*` and `deploy-*.sh` are deploy
 * scripts; `.bmx-entry-*` and `.bmx-*-prep.*` are the ticket entries and prep scripts a
 * ticket session writes around a deploy. A project with a different convention adds it
 * in config rather than waiting for ASF to learn its name.
 */
export const DEFAULT_PATTERNS = [".asf/reports/**", ".deploy-*", "deploy-*.sh", ".bmx-entry-*", ".bmx-*-prep.*"];

/** The project's patterns: the defaults plus whatever it declared. */
export function deliveryPatterns(config) {
  const declared = config && config.gate && Array.isArray(config.gate.deliveryArtifacts) ? config.gate.deliveryArtifacts : [];
  return [...DEFAULT_PATTERNS, ...declared.filter((p) => typeof p === "string" && p.trim())];
}

/** The path relative to the project root, with forward slashes, or null if outside it. */
function relativeTo(root, file) {
  const abs = path.resolve(file);
  const base = path.resolve(root || ".");
  const rel = path.relative(base, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/");
}

/**
 * Is `file` a delivery artifact under `root`?
 *
 * A file outside the project is never one: the classifier describes the project's own
 * delivery step, and a path in someone else's tree is not this project's artifact.
 */
export function isDeliveryArtifact(file, root, patterns) {
  if (!file) return false;
  const rel = relativeTo(root, file);
  if (rel === null) return false;
  const list = Array.isArray(patterns) && patterns.length ? patterns : DEFAULT_PATTERNS;
  // `globToRegExp` returns `{ re, negated }`, not a RegExp. Calling `.test` on the
  // object threw, and because this runs inside an observer the throw was swallowed —
  // which silently stopped activation from arming a run at all. A classifier on the
  // hot path must not be able to do that, so a bad pattern is skipped, not thrown.
  return list.some((p) => {
    if (typeof p !== "string" || !p.trim()) return false;
    try {
      return globToRegExp(p).re.test(rel);
    } catch {
      return false;
    }
  });
}
