---
id: ADR-0013
status: accepted
title: A store is classified by how it is accessed, never by its product
decision: "Store rules are behavioural invariants over access paths, keyed by access model (document, relational, vector, key-value, wide-column, search, graph, time-series); a driver name is a hint, an ambiguous or unclassifiable store is reported as undeclared, and no rule source may name a product."
decided: 2026-12-05
applies_to: [lib/code-health/store-family.mjs, lib/code-health/store-declaration.mjs, lib/code-health/access-path.mjs, lib/code-health/access-path-scan.mjs, lib/code-health/access-path-vector.mjs, lib/code-health/access-path-partition.mjs, lib/code-health/query-discipline.mjs, lib/code-health/entity-ownership.mjs, lib/code-health/structure-fit.mjs, lib/code-health/migration-safety.mjs, skills/aia-asf/references/06j-data-model.md, skills/aia-asf/references/06k-performance.md]
tags: [store, database, access-model, invariants, classification, families]
from_spec: spc-1796516825579-26887
user_instructed: dont limit soecific solutions, stick to codifying behsbior rules for db families (eith chrcks etc)
plan: PLAN-store-families.md
origin: user
source: []
supersedes: []
reopens_when: "a store family appears whose access behaviour is not one of the eight, or a rule cannot be stated without naming a product"
enforced: true
checks: [test/test-store-families.mjs, test/test-store-discipline.mjs]
---

## Decision

A store family is an **access model**, not a product. The gate classifies a file by
what it does — the query grammar it sends, the shape of its index declarations, the
shape of its predicates, the shape of its writes — and then applies the invariants
for that model. MongoDB, DynamoDB and Firestore are one family because they all
retrieve by predicate over a field map with no declared schema. Postgres, MySQL and
SQLite are one family because they retrieve by predicate over declared columns.

A driver name is a hint with weight, never the classifier. A file that imports a
document driver but sends SQL is relational, and the gate says so.

When the evidence does not decide, the answer is `undeclared` — never a guess. An
undeclared store is a finding, because a store whose access model nobody stated is
a store whose access path nobody can check.

## Context

The betamaxx incident was diagnosed as a missing index. It was not: the collection
had an index, and the index did not contain the field the store injected into every
predicate. A gate built as a list of product-specific rules would have had a MongoDB
rule, and the MongoDB rule would have been "does the collection have an index" —
which is exactly the check that passed while the database saturated a CPU.

The user's instruction was explicit: do not limit this to specific solutions; codify
behavioural rules for database families. A product list is also unmaintainable in a
different way: every new store is a new branch, and the branch is written by whoever
adds the dependency, not by whoever understands the access model.

## Options considered

1. **Per-product rules** (a MongoDB rule, a Postgres rule, a Redis rule). Rejected:
   it grows one branch per dependency, and each branch encodes the product's
   vocabulary rather than the behaviour that makes a query slow.
2. **One generic rule** ("is it indexed?"). Rejected: it is the rule that failed.
   Coverage is not shape, and shape is not the plan.
3. **Behavioural invariants keyed by access model** (chosen). Eight families, one
   set of invariants, a declaration for what code cannot show, and the query plan as
   the proof where static analysis cannot reach.

## Consequences

- A new store is classified by its access behaviour; adding a dependency does not
  add a rule.
- An unclassifiable store is reported, so the gap is visible instead of silent.
- The invariants are stated once (A1-A14) and referenced by both the model standard
  and the performance standard, so the two cannot drift.
- A test asserts that no rule source names a product: the classification stays
  behavioural or the suite fails.
- Static analysis cannot see an injected scope field; that invariant (A3) is a
  declaration plus the plan assertion, not a call-site inference.
