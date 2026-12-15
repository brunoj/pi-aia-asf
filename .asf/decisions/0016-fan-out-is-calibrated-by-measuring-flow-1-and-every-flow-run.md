---
id: ADR-0016
status: superseded
superseded_by: ADR-0018
title: Fan-out is calibrated by measuring flow 1, and every flow runs in a sandbox
decision: Compute the flow count from a measured calibration of one serial flow, never from constants or core count, and run every parallel flow inside a sandbox that owns its /tmp, network and memory.
decided: 2026-12-14
applies_to: [lib/capacity.mjs, lib/sandbox.mjs, lib/parallel-estimate.mjs, scripts/capacity.mjs, scripts/calibrate.mjs, scripts/worktree.mjs, test/run-parallel.sh, skills/aia-asf/references/06d-delegation.md]
tags: [parallelism, capacity, sandbox, isolation, measurement, worktree]
from_spec: 
user_instructed: "\"the tests would have to run in self-contained containers to prevent cross-contamination during parallelism. It won't work without it!\" and \"flow 1 always runs alone (serial) but is measured; that measurement (roughly) estimates how many flows fit, with plenty of safety margin\""
plan: 
origin: agent
source: []
supersedes: [ADR-0015]
reopens_when: "A flow's cost changes by more than 30%, the machine gains cores or RAM, or a sandbox backend other than bwrap or docker becomes available."
enforced: true
checks: [test/test-capacity.mjs, test/test-sandbox.mjs, test/test-worktree.mjs, test/test-delegation.mjs]
---

## Decision

Flow 1 always runs alone and is measured. That measurement is the machine's answer for
every later decision:

```
flows = floor(MemAvailable x USABLE / (measuredPeakRss x MARGIN))   capped by cpuCount, clamped >= 1
```

`USABLE = 0.6` and `MARGIN = 1.25` are safety policy, not machine constants. With no
calibration, or a calibration from a different machine key (cpuCount, total RAM) or from
before a change to the suite (`suiteHash`), the answer is 1 flow and the reason says why.
One flow is the serial case and is always allowed.

Every parallel flow runs inside a sandbox: its own `/tmp`, no network, its own PID
namespace, the host read-only, the worktree bound back writable, and a cgroup memory cap.
If no sandbox backend is available the command refuses rather than running unsandboxed.

## Context

ADR-0015 established that fan-out is capped by measured machine capacity rather than by
the core count, but it shipped with this machine's numbers as constants
(`DEFAULT_PER_FLOW_MB = 700`, `DEFAULT_MAX_FLOWS = 4`, `CPU_PRESSURE_BUSY = 50`). Those
are one machine's measurement wearing a formula's clothes: on a different box they are
wrong in the confident direction, and nothing in the code says so.

The same work established that a worktree isolates files and nothing else. Two flows in
two worktrees still share `/tmp`, the network, the npm cache and the machine's memory, so
the leak check fails for both — each sees the other's `asf-*` temp dirs as its own leak.
That is the specific thing that made flow parallelism impossible.

## Options considered

- **Hardcoded per-flow cost (ADR-0015 as shipped).** Simple, and wrong on any machine but
  the one it was measured on. Rejected: it cannot be right everywhere, and it does not
  say when it is wrong.
- **Core count.** `nproc` is not the ceiling. Measured here: 4 jobs on 4 cores was
  *slower* than serial (269.4 s vs 286.6 s serial, 223.7 s at 2 jobs). The ceiling is
  memory.
- **Calibrate once, cache, invalidate on machine or suite change.** Chosen. The
  invalidation is what makes it honest: a stale measurement is refused rather than
  extrapolated.
- **Docker for isolation.** Works, and costs a 329 MB image, a 153 MB daemon and
  500 ms–2 s per flow. Kept as an option (`--backend docker`) for a different userland.
- **bubblewrap for isolation.** Chosen as the default: a 1.2 MB binary, no daemon, no
  image, uses the host's own toolchain through read-only binds, ~0.8 s of startup.
- **No sandbox, isolate by convention.** Rejected. A list of the resources you remembered
  to isolate is a hypothesis, and the failure it produces is attributed to the code under
  test.

## Consequences

- The probe cannot answer before a flow has run. That is the cost of not guessing, and
  the reason it returns 1 with an instruction rather than a number.
- `scripts/calibrate.mjs` must refuse a non-zero exit: a failed flow's memory is not a
  flow's memory. A trailing `echo` after the suite masks the exit, so `status=$?` must be
  captured first.
- A private `/tmp` breaks three things that must be bound back: jiti's compile cache
  (`/tmp/jiti`, or every run recompiles — 1.6 s becomes 18.5 s), npm's cache (the suite
  calls npm, and `~/.npm` is read-only), and the measurement itself (a host-side sampler
  sees the sandbox launcher, not the flow).
- bwrap has no cgroups, so the memory cap comes from `systemd-run --user --scope`, which
  needs `Delegate=yes` on the user slice. Without it the properties are silently ignored.
- A sandbox surfaces contamination that was invisible before: the first full run inside
  one failed on a suite that wrote into the real `~/.pi/agent/skills/spec-memory` and
  `rm -rf`'d it in cleanup.
