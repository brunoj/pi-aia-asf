---
id: ADR-0014
status: accepted
title: A structure is a decision with an access pattern, and a migration is expand-migrate-contract
decision: "Every entity records the structure chosen for a named access pattern and is revisited when that pattern changes; a migration is expand, migrate, contract, idempotent, reversible or with a declared rollback, and states what happens to the rows that already exist."
decided: 2026-12-05
applies_to: [lib/code-health/structure-fit.mjs, lib/code-health/migration-safety.mjs, lib/code-health/entity-ownership.mjs, skills/aia-asf/references/06j-data-model.md]
tags: [store, structure, normalisation, migration, backfill, ownership]
from_spec: spc-1796516978460-61447
user_instructed: efficient design, elegant architecture, well-chosen data structures with re-tooling triggers, and safe migrations of existing data
plan: PLAN-store-families.md
origin: user
source: []
supersedes: []
reopens_when: "a structure decision cannot be recorded where the entity lives, or a migration tool makes expand-migrate-contract automatic"
enforced: true
checks: [test/test-store-discipline.mjs]
---

## Decision

**A structure is a decision, not a default.** Normalised or denormalised, embedded
or referenced, materialised or computed — the shape is chosen for a named access
pattern and recorded where the entity lives (`asf-structure: <entity> = <shape>;
pattern: <pattern>`). When the pattern changes, the structure is revisited. A
declared pattern whose fields no query reads is the re-tooling trigger.

**A migration is expand, migrate, contract.** Add the new shape and write both;
backfill and verify; remove the old shape only after no code reads it. It is
idempotent, reversible or carries a declared rollback, and it states what happens to
the rows that already exist (`asf-migration: backfill …`, `discard …`, `rollback …`).

**One module owns an entity's access.** An entity read and written from many modules
cannot be reshaped safely, because nobody can see all the callers. A migration or a
seed script is not a caller.

## Context

The betamaxx incident had a structural half. The store's scope field was injected by
one module, the indexes were declared in another, and the queries were issued from a
third — so the index that was correct for the code written was wrong for the query
sent, and no single file could see the contradiction. The same project had a schema
file that could not be re-run and a cascade over human-authored state.

The user asked for "efficient design, elegant architecture, well-chosen data
structures with re-tooling triggers, and safe migrations of existing data". Those are
not style preferences; each one is the reason a store is slow or a migration is
unrecoverable.

## Options considered

1. **Leave structure to review.** Rejected: the review sees the diff, not the access
   pattern, and the pattern is what makes a structure right or wrong.
2. **Require a schema document.** Rejected: a document drifts from the code, and the
   gate cannot read intent from prose. The declaration lives next to the entity.
3. **Declare the decision where the entity lives, and check it against the queries**
   (chosen). The declaration is small, it is checked against what the code actually
   reads, and drift is a finding rather than a surprise.

## Consequences

- A structure that outlived its access pattern is reported, which is the earliest
  visible signal that a database is about to be asked to do something it was not
  shaped for.
- A migration that cannot be re-run, cannot be undone, or does not say where the old
  data went is three findings, not one.
- An entity touched from many modules is reported before it is reshaped, not after.
- The declarations are optional for append-only logs and ledgers, where there is no
  shape to choose.
