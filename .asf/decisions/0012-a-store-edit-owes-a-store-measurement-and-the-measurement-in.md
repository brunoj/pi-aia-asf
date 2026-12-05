---
id: ADR-0012
status: accepted
title: A store edit owes a store measurement, and the measurement includes the query plan
decision: "A run that touches store code must produce a covering health measurement with the model, index-coverage and plan-assertion levels measured, regardless of the run's scale; a skipped level is a gap, not a pass."
decided: 2026-12-05
applies_to: [lib/gates/store.mjs, lib/gates/ledger-facts.mjs, lib/gates/settle.mjs, lib/code-health/index-coverage.mjs, lib/code-health/plan-assertion.mjs, lib/code-health/detect.mjs]
tags: [store, performance, indexes, plan, settlement, scale]
from_spec: 
user_instructed: the live MongoDB server for betamaxx is consuming hundreds of % CPU ... I was assured pi-aia-asf enforces proper database design/data model and software quality, and that this also slipped all performance tests
plan: 
origin: agent
source: []
supersedes: [ADR-0011]
reopens_when: "a project's store cannot be named by path or by driver, so the gate cannot tell whether a run touched one"
enforced: true
checks: [test/test-store-gate.mjs, test/test-index-coverage.mjs, test/test-plan-assertion.mjs]
---

## Decision

`decideSettlement` consults `storeTouched`: when the run's touched files are store code — by path (`modules/mongodb/mongodb.js`, `store.js`, `schema.sql`) or by behaviour (a driver import, a `.collection(...)` call, a SQL statement) — the run owes a `health-run` entry that covers this project and whose `skippedMetrics` contains none of `modelFindings`, `indexCoverage` or `planAssertion`. Scale does not change this.

## Context

The completion gate enforced a green suite, a health verdict when one was recorded, browser verification and clean-room install. `settle.mjs` and `ledger-facts.mjs` contained zero references to `model` or `perf-evidence`: the DoD report printed twenty items and the gate consulted five.

Scale then decided whether a store was examined at all. `healthScopeGap` returns early for small runs, so an auto-opened run owed nothing but a passing test run. One project closed 18 such runs on a green suite while its health gate failed 8 of 9 metrics and its database saturated a CPU.

ADR-0011 fixed the first half of that: a store edit owes a measurement, and collection-level index coverage is computed from the code so it cannot be satisfied by writing a claim. Then the same project's own test file recorded the second half, in its header:

> `index-coverage.test.ts` asks whether a COLLECTION has AN index. It cannot ask whether that index matches the query the store actually sends. `agent_work_queue` had an index, so the check passed — while every claim poll walked all 1,044 pending rows of every project to find nothing, because `Store._scope` injects `project_id` into every condition and the index did not contain it.

That is the limit of static analysis, stated by the project that paid for it: the field that made the query slow was not in the code the query was written in. Coverage passed at 0 findings on that project while 18 collections had no test asserting a plan. So the measurement owes a third level, and this record replaces ADR-0011 rather than sitting beside it — a decision that names two levels when there are three is a decision that will be read as complete.

## Options considered

- **Require health at standard/major only** — rejected: the project that motivated this never ran a standard or major run. A gate that only applies to ceremony nobody performs is not a gate.
- **Make every DoD item blocking** — rejected: it would make every one-file fix carry a release's ceremony.
- **Require the project to record `.asf/perf` evidence** — rejected as the only mechanism: it is a claim the agent can satisfy by writing a file.
- **Keep ADR-0011 and add a second record for the plan level** — rejected: two records that both say "a store edit owes a measurement" invite the reader to follow the older one and stop at two levels.
- **Static ESR analysis of the call site** — rejected: it would have missed the incident that motivated it, because the scope field is injected by a wrapper and never appears at the call site.

## Consequences

A store edit refuses to settle until `asf_health` has measured model, index coverage and plan assertions. The exits are cheap and visible: add the index, add a test that asserts the plan, or waive one collection in-source with `asf-perf-accept: <reason>`, which the report carries. A non-store run is untouched.

This does not change ADR-0004: an unscaled run is still judged `small`, and the small floor still holds. The store rule is orthogonal to scale — it adds facts the gate consults, not a new scale.

Neither metric proves the *strength* of what it measures. `expect(docs).toBeLessThan(2000)` on fifty seeded rows passes and proves nothing, a skipped test is green, and a collection named by a variable is invisible. The report says how many files it read, so "nothing found" is never mistaken for "nothing to find".
