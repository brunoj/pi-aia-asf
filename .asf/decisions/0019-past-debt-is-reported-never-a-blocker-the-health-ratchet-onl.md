---
id: ADR-0019
status: accepted
title: Past debt is reported, never a blocker — the health ratchet only tightens
decision: A health violation the baseline already recorded is reported debt, never a blocker; only a metric worse than the baseline blocks, and the ratchet never rises.
decided: 2026-12-15
applies_to: [lib/code-health/debt.mjs, lib/gates/health-facts.mjs, lib/extension/tools/health.ts, lib/extension/handlers/idle-debt.ts, lib/extension/health-debt.ts]
tags: [health, debt, baseline, ratchet, completion-gate, loop]
from_spec: spc-1797331656532-26970
user_instructed: "\"Absolute health is a GOOD thing, but PAST debt shouldn't create a loop\" — and \"If the system is idle, report the full debt and what needs to be solved to the user to TUI by injection; in case of Betamaxx, this can also be a message to betamaxx. In any case, there should be all actionable points to fix ALL debt on user instruction to do so.\""
plan: 
origin: agent
source: []
supersedes: []
reopens_when: A ticket that fixes one violation and adds another in the same metric needs to be told apart — that requires per-violation identity, which line numbers cannot provide.
enforced: false
checks: []
---

## Decision

The health gate measures the whole tree absolutely and reports every violation, but a
violation the recorded baseline already contains is **debt**: reported, never blocking.
Only a metric that got worse than the baseline is the run's regression, and that blocks.

The ratchet only tightens — paying debt lowers `.asf/code-health-baseline.json`, adding
debt never raises it. A failing metric with no baseline entry is debt, not a regression.

When no run is open, ASF injects the full debt report into the TUI (once per session),
listing every failing metric with its count and the points that fix it, so a single
instruction — "fix all debt" — has a complete work list behind it. In a ticket session
the report names where to put it (`bmx_ticket_progress` on the claimed item).

## Context

A Betamaxx run sat open for ten days. The project had 12 failing health metrics and
about 1,144 violations. Every ticket was measured against the whole tree, so every
ticket inherited all of them, was steered three times to "refactor the flagged code"
for work it never touched, and then parked with "work-outside-run-scope" — after which
the next ticket re-entered the same state. A successful test and release could not end
the loop because the gate could never be satisfied.

The asymmetry was exact and already solved elsewhere: tests have `asf_baseline` →
`baseline-run` evidence, and `failuresInheritedFromBaseline` reports a red suite as
inherited debt rather than a blocker. Health had `--diff` in
`lib/code-health/index.mjs` but the tool never passed it and the ledger had no
health-baseline kind. So a red suite could close a run; failing health never could.

The PO's instruction: "Absolute health is a GOOD thing, but PAST debt shouldn't create
a loop" and "If the system is idle, report the full debt and what needs to be solved to
the user to TUI by injection; in case of Betamaxx, this can also be a message to
betamaxx. In any case, there should be all actionable points to fix ALL debt on user
instruction to do so."

## Options considered

- **Waive debt silently** — rejected: the loop disappears but the debt does too, and
  "fix all debt" would have nothing behind it. The PO asked for absolute health, not
  for the debt to be forgotten.
- **Baseline at run open, refreshed every run** — rejected: a ticket that adds three
  violations would record 248 as the next baseline, so the regression is absorbed and
  the gate stops being a ratchet.
- **Per-violation identity (file + rule + line)** — rejected for now: line numbers
  shift, so a moved function would read as one violation fixed and one added. The
  metric count is coarser but stable, and it is the number the report already shows.
- **Block on debt but auto-waive after N asks** — rejected: that is the park that
  already failed. The park recorded the ambiguity without resolving it, and the next
  ticket re-entered it.

## Consequences

A ticket that adds no violations closes its run on a project with any amount of
inherited debt, while the report still shows all of it. The debt is surfaced at the one
moment the PO can act on it. A regression still blocks, and because the ratchet never
rises, a regression cannot be laundered into the baseline by a later run.

The cost: a metric count is not a violation identity, so a ticket that fixes one
complexity violation and adds another shows no change and does not block. That is the
known limit of this rule, and it is the price of a stable number.
