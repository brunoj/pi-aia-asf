---
id: ADR-0011
status: superseded
title: A store edit owes a store measurement at every scale
decision: "A run that touches store code must produce a covering health measurement with the model and index-coverage levels measured, regardless of the run's scale; a skipped level is a gap, not a pass."
decided: 2026-12-04
applies_to: [lib/gates/store.mjs, lib/gates/ledger-facts.mjs, lib/gates/settle.mjs, lib/code-health/index-coverage.mjs, lib/code-health/detect.mjs]
tags: [store, performance, indexes, settlement, scale]
from_spec: []
user_instructed: the live MongoDB server for betamaxx is consuming hundreds of % CPU ... I was assured pi-aia-asf enforces proper database design/data model and software quality, and that this also slipped all performance tests
plan: []
origin: agent
source: []
supersedes: []
superseded_by: ADR-0012
reopens_when: "a project's store cannot be named by path or by driver, so the gate cannot tell whether a run touched one"
enforced: true
checks: [test/test-store-gate.mjs, test/test-index-coverage.mjs]
---

## Decision

`decideSettlement` consults `storeTouched`: when the run's touched files are store code — by path (`modules/mongodb/mongodb.js`, `store.js`, `schema.sql`) or by behaviour (a driver import, a `.collection(...)` call, a SQL statement) — the run owes a `health-run` entry that covers this project and whose `skippedMetrics` contains neither `modelFindings` nor `indexCoverage`. Scale does not change this.

## Context

The completion gate enforced a green suite, a health verdict when one was recorded, browser verification and clean-room install. `settle.mjs` and `ledger-facts.mjs` contained zero references to `model` or `perf-evidence`: the DoD report printed twenty items and the gate consulted five.

Scale then decided whether a store was examined at all. `healthScopeGap` returns early for small runs, so an auto-opened run — every run a project makes when it is not doing a release — owed nothing but a passing test run. One project closed 18 such runs on a green suite while its health gate failed 8 of 9 metrics, its model level reported 55 cascade findings and nothing about indexes, and its database saturated a CPU. Its indexes had been added ticket by ticket after four "the database is slow again" incidents, and it eventually wrote its own collection-level coverage test — after the damage.

## Options considered

- **Require health at standard/major only** — rejected: the project that motivated this never ran a standard or major run. A gate that only applies to ceremony nobody performs is not a gate.
- **Make every DoD item blocking** — rejected: it would make every one-file fix carry a release's ceremony, and the report's other items (observable, surface, e2e) have no agent-side action.
- **Require the project to record `.asf/perf` evidence** — rejected as the only mechanism: it is a claim the agent can satisfy by writing a file. The index scan is computed from the code, so it cannot be claimed.
- **Detect the store by file name only** — rejected: a project whose queries live in `src/anything.ts` would have both levels disabled, and the gap would be unclosable.

## Consequences

A store edit now refuses to settle until `asf_health` has measured it, and a failing health verdict already blocks at every scale — so an unindexed collection is a failing run, not a report line. The exit is cheap and closable: add the index, or waive one collection in-source with `asf-perf-accept: <reason>`, which appears in the report. A non-store run is untouched, so a UI-only fix still settles on its test run alone.

This does not change ADR-0004: an unscaled run is still judged `small`, and the small floor (changed source with no passing test run is blocked) still holds. The store rule is orthogonal to scale — it adds a fact the gate consults, not a new scale, so the two records govern `settle.mjs` without contradicting.

The scan is conservative by design: a collection named by a variable is invisible, and the report says how many files it read, so "nothing found" is never mistaken for "nothing to find".
