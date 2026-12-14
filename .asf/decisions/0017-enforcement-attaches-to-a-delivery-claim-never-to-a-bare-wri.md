---
id: ADR-0017
status: accepted
title: Enforcement attaches to a delivery claim, never to a bare write
decision: A source write ARMS a run; only a delivery claim — a real test-suite run, an explicit /asf start, or run_complete — OPENS one, and the run adopts the mutations made while it was armed.
decided: 2026-12-14
applies_to: [lib/activation.mjs, lib/extension/handlers/activation.ts, lib/extension/run.ts, lib/extension/handlers/tool-result.ts, lib/extension/runtime.ts]
tags: [activation, gating, scope, research, claim]
from_spec: 
user_instructed: ONLY ENFORCE TESTING AND GATING AND SO ON when writing actual software!!!!
plan: 
origin: user
source: []
supersedes: []
reopens_when: 
enforced: true
checks: [test/test-active-process.mjs, test/test-backfill.mjs, test/test-contract.mjs, test/test-decisions-live.mjs, test/test-input-channel.mjs]
---

## Decision

A source write **arms** a run. Only a **delivery claim** opens one:

- a real test-suite run (the strongest signal — the agent is validating a deliverable),
- an explicit `/asf` start,
- `run_complete`.

When a claim opens a run, the run adopts every mutation made while it was armed, so the
gate still judges the edits that preceded the claim.

## Context

Enforcement attached to the first source mutation. That is correct for software and wrong
for everything else, and ASF cannot tell the two apart at write time: a `.mjs` probe
script written during research is byte-for-byte the same kind of act as a feature file.

The cost was concrete. Research that wrote one throwaway helper opened a governed run, and
the run then demanded a full suite, a health verdict, browser evidence and `run_complete`.
The PO's words: *"ONLY ENFORCE TESTING AND GATING AND SO ON when writing actual
software!!!!"*

`skills/aia-asf/SKILL.md` Phase 0 already said research-only and simple Q&A are not ASF
work. The table was right; the enforcement did not read it. The defect was not the
classification, it was where the gate was attached.

## Options considered

- **Gate on the write (the status quo).** Catches untested software work, which is the
  thing the gate exists for. Also gates research, which is the bug. Rejected: it makes the
  common case wrong to protect the rare one.
- **Gate on a git commit.** Closer to "delivered", but ASF does not observe commits, and a
  commit is a poor signal anyway — a research spike gets committed too, and a real fix may
  never be committed at all.
- **Gate on the agent's own classification.** The skill already classifies. But a
  self-declared exemption is exactly the bypass a gate exists to prevent: an agent that
  wants to skip the suite declares its work research.
- **Gate on a delivery claim (chosen).** A claim is an act, not a declaration: running the
  suite, starting a run, or asking to close one. It is observable, it cannot be asserted
  cheaply, and it is the moment the agent itself says "this is a deliverable".

## Consequences

Positive: research, questions and throwaway probes are not gated at all. Software work is
gated from the moment the agent claims it, and the claim adopts the edits that came before
it, so nothing is smuggled in ahead of the gate.

Negative: software work that is never tested, never explicitly started and never closed is
not gated. That is the honest trade — ASF cannot distinguish it from research at write
time, and the alternative was gating all research. The blind-edit nudge still fires on an
armed run, so an agent editing without testing hears about it before the claim.

The claim path had to carry the same weight as the write path, which it initially did not:
the mutation clock, `sourceMutated`, the runtime snapshot and the backfill offer all had to
be adopted rather than reset. Each of those was a real defect found by a test that encoded
the old contract.
