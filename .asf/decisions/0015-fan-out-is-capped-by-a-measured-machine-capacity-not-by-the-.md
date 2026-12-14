---
id: ADR-0015
status: superseded
superseded_by: ADR-0016
title: Fan-out is capped by a measured machine capacity, not by the core count
decision: Cap concurrent flows at the number the machine can hold, measured at decision time from MemAvailable and cpu.pressure some avg60 divided by the measured cost of one flow, and never below one; the estimate refuses parallelism when that number is one.
decided: 2026-12-13
applies_to: [lib/capacity.mjs, lib/parallel-estimate.mjs, scripts/capacity.mjs, test/run-parallel.sh, skills/aia-asf/references/06d-delegation.md]
tags: [parallel, capacity, memory, psi, measurement]
from_spec: spc-1796663826003-50507
user_instructed: determine what kind of machine the testing environment runs on; run a single testing flow once to estimate per-test resource cost; if free resources allow parallel tests, act as an orchestrator of parallel subagents
plan: 
origin: agent
source: []
supersedes: []
reopens_when: "the machine gains enough memory that four flows fit, or a flow's measured cost changes by more than 30%"
enforced: true
checks: [test/test-capacity.mjs, test/test-delegation.mjs]
---

## Decision

ADR-0008 says fan-out is chosen by a measured estimate and the measured default is serial.
This record adds the measurement ADR-0008 was missing: **the machine**.

`lib/capacity.mjs` reads `MemAvailable` and `cpu.pressure some avg60`, divides by the
measured cost of one flow (700 MB), and returns how many concurrent flows fit. The
estimate takes that number, caps `maxConcurrent` at it, and refuses when it is one. One
flow is always allowed — zero would disable parallelism permanently and nobody would
notice it was off.

## Context and Problem Statement

`parallel-estimate.mjs` reasoned about minutes and files. It could not see the machine, so
on a box with 1.2 GB free it recommended three concurrent packages — and three flows cost
about 2.1 GB. `run-parallel.sh` defaulted `ASF_JOBS` to `nproc`, which on that box is 4.

Measured with `scripts/measure-flow.mjs` (summed RSS of the process tree, sampled every
100 ms):

| arm | wall | peak RSS | speed-up |
| --- | --- | --- | --- |
| full suite, serial | 286.6 s | 838.5 MB | 1.00× |
| full suite, `ASF_JOBS=2` | 223.7 s | 1,136.8 MB | 1.28× |
| full suite, `ASF_JOBS=4` | 269.4 s | 927.0 MB | **0.94× — slower than serial** |

Four jobs were slower than one. The ceiling is memory, not cores, and past it more jobs
make the machine slower while looking busier. A default of `nproc` is therefore not a
neutral choice; it is a wrong one on any machine with less free memory than cores × 700 MB.

## Options considered

- **Default concurrency to `nproc`** — rejected: measured slower than serial at 4 jobs on
  the development box, and it is the default that produced that measurement.
- **Configure concurrency once, in project config** — rejected: free memory changes minute
  to minute on a shared machine (1.2 GB to 1.9 GB within one session here), so a configured
  number is stale by the time it is used. Config is the right place for a *ceiling*; it is
  the wrong place for a *reading*.
- **Read the machine at decision time and cap the estimate** — chosen: the reading is
  cheap (`/proc/meminfo`, `/proc/pressure/*`), it is the number that actually binds, and a
  refusal that names the memory is a refusal someone can act on.
- **Refuse to parallelise at all on a small machine** — rejected: one flow is the serial
  case and must always be allowed, or the feature is silently off forever.

## Consequences

- `estimateParallelism({ packages, capacity })` gains a fourth reason to say serial, and
  `maxConcurrent` is the machine's number rather than the caller's optimism.
- `run-parallel.sh` defaults `ASF_JOBS` from `scripts/capacity.mjs`, so the suite runner and
  the work-package estimator use the same arithmetic.
- The decision function is pure and takes every reading as an argument, so it is testable on
  a machine whose free memory is whatever it happens to be. Only `machineCapacity()` touches
  `/proc`.
- Unmeasurable memory means one flow, never more. Unknown must be conservative.
- `cpu.pressure` reports a `full` line that is always `0.00` — CPU is not a resource where
  every task stalls at once. Only `some` is a usable CPU signal, and a check on `full` would
  silently never fire.
