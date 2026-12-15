/**
 * Does an entry recorded at `entryRoot` speak for the project at `root`?
 *
 * Its own module because two readers need it and neither may import the other:
 * `ledger-facts.mjs` asks it about suite runs and baselines, `health-facts.mjs`
 * asks it about health verdicts. Keeping it in one of them made the other import
 * back into it, which is a cycle.
 *
 * Containment counts both ways: a suite run from a parent that covers the project
 * (a monorepo root, a session started above the checkout) really did run it, and a
 * run inside the project is obviously its own. Two sibling checkouts are not each
 * other — and that is the case the per-process ledger used to blur.
 */
export function coversProject(entryRoot, root) {
  if (!root || !entryRoot) return true;
  const a = String(entryRoot).replace(/\/+$/, "");
  const b = String(root).replace(/\/+$/, "");
  if (!a || !b) return true;
  return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
}
