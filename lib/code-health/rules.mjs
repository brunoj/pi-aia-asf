/**
 * ADR-0013: these rules are behavioural invariants over access paths, never product
 * rules — a driver name is a hint, an unclassifiable store is reported undeclared.
 *
 * Every rule the store gate can emit, and the invariant it implements.
 *
 * The registry exists because a rule that fires with no standard behind it is a
 * finding nobody can act on, and a rule that is emitted but never asserted is a
 * rule that can silently stop firing. `test-store-audit.mjs` asserts the
 * cross-product: every emitted rule is here, every rule here is stated in a
 * standard, and every rule here is named by a test.
 */
export const RULES = {
  // 06j — the model (M1-M3, M9)
  "undeclared-cascade": { invariant: "M1", standard: "06j", metric: "modelFindings" },
  "handwritten-cascade": { invariant: "M2", standard: "06j", metric: "modelFindings" },
  "delete-then-reinsert": { invariant: "M3", standard: "06j", metric: "modelFindings" },
  "unindexed-collection": { invariant: "M9", standard: "06j", metric: "indexCoverage" },

  // 06j §8 — access models (A7, A8) and the declaration (ADR-0013)
  "undeclared-store": { invariant: "ADR-0013", standard: "06j", metric: "storeFamily" },
  "store-declaration": { invariant: "ADR-0013", standard: "06j", metric: "storeFamily" },
  "derived-copy": { invariant: "A7", standard: "06j", metric: "storeFamily" },

  // 06k §11 — access-path invariants (A1-A6, A9, A10)
  "unbounded-read": { invariant: "A1", standard: "06k", metric: "accessPathShape" },
  "key-prefix": { invariant: "A2", standard: "06k", metric: "accessPathShape" },
  "scope-not-leading": { invariant: "A3", standard: "06k", metric: "accessPathShape" },
  "vector-metric": { invariant: "A4", standard: "06k", metric: "accessPathShape" },
  "vector-dimension": { invariant: "A5", standard: "06k", metric: "accessPathShape" },
  "vector-filter-index": { invariant: "A5", standard: "06k", metric: "accessPathShape" },
  "partition-scan": { invariant: "A6", standard: "06k", metric: "accessPathShape" },
  "partition-key": { invariant: "A6", standard: "06k", metric: "accessPathShape" },
  "time-range": { invariant: "A6", standard: "06k", metric: "accessPathShape" },
  "vector-probes": { invariant: "A9", standard: "06k", metric: "accessPathShape" },
  "no-plan-assertion": { invariant: "A10", standard: "06k", metric: "planAssertion" },

  // 06k §12 — query discipline (A11)
  "n-plus-one": { invariant: "A11", standard: "06k", metric: "queryDiscipline" },
  "repeated-query": { invariant: "A11", standard: "06k", metric: "queryDiscipline" },
  "select-star": { invariant: "A11", standard: "06k", metric: "queryDiscipline" },

  // 06j §9 — structures and evolution (A12-A14)
  "entity-ownership": { invariant: "A12", standard: "06j", metric: "entityOwnership" },
  "structure-undecided": { invariant: "A13", standard: "06j", metric: "structureFit" },
  "structure-drift": { invariant: "A13", standard: "06j", metric: "structureFit" },
  "migration-destructive": { invariant: "A14", standard: "06j", metric: "migrationSafety" },
  "migration-idempotence": { invariant: "A14", standard: "06j", metric: "migrationSafety" },
  "migration-backfill": { invariant: "A14", standard: "06j", metric: "migrationSafety" },
  "migration-rollback": { invariant: "A14", standard: "06j", metric: "migrationSafety" },
};

/**
 * The levels a store edit owes, in the order the report prints them.
 *
 * One list, because the settlement gate and the metric registry drifted: the gate
 * required model and index-coverage, ADR-0012 added plan-assertion, and six more
 * levels were added without the gate noticing — a run could skip seven of nine and
 * still settle.
 */
export const STORE_LEVELS = [
  "modelFindings", "indexCoverage", "planAssertion", "storeFamily",
  "accessPathShape", "queryDiscipline", "entityOwnership", "structureFit", "migrationSafety",
];

/** The rule names, for a test that asserts the registry and the code agree. */
export const RULE_NAMES = Object.keys(RULES);

/**
 * The rules a finding set uses that the registry does not know.
 *
 * `runAll` turns a non-empty list into an error, so a rule that was renamed in the
 * code and not in the registry is a visible failure rather than a finding the
 * report renders with no standard behind it.
 */
export function unregisteredRules(findings) {
  const out = new Set();
  for (const f of findings || []) if (f && f.rule && !RULES[f.rule]) out.add(f.rule);
  return [...out];
}

