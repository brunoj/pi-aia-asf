---
id: ADR-0018
status: accepted
title: Fan-out is calibrated by measuring flow 1, and every flow is a declared spec the backend must be able to honour
decision: Compute the flow count from a measured calibration of one serial flow, never from constants or core count, and run every flow as a declared spec against a backend capability model that refuses a capability it cannot provide rather than silently downgrading it.
decided: 2026-12-14
applies_to: [lib/capacity.mjs, lib/sandbox.mjs, lib/sandbox-args.mjs, lib/parallel-estimate.mjs, scripts/capacity.mjs, scripts/calibrate.mjs, scripts/worktree.mjs, test/run-parallel.sh, skills/aia-asf/references/06d-delegation.md]
tags: [parallelism, capacity, sandbox, isolation, measurement, worktree, network, universal]
from_spec: 
user_instructed: "\"the tests would have to run in self-contained containers to prevent cross-contamination during parallelism. It won't work without it!\" and \"No, sandboxing should work for all imaginable cases! pi-aia-asf is a software factory for writing general software!\""
plan: 
origin: user
source: []
supersedes: [ADR-0016]
reopens_when: "A flow's cost changes by more than 30%, the machine gains cores or RAM, a sandbox backend other than bwrap or docker becomes available, or a backend gains the capability to give a flow its own network with outbound access."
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

Every flow runs inside a sandbox, and a flow is a **declared spec** — `command` (required,
no default), `network`, `memoryMb`, `image`, `mounts`, `env` — resolved against a
**backend capability model**. A capability the backend lacks is refused with the reason,
never silently downgraded. If no backend is available the command refuses rather than
running unsandboxed.

Network is per flow: `none` (default), `host`, or `isolated`. Two flows that both need the
network are not independent.

## Context

ADR-0016 established the calibration and the sandbox, but wrote the sandbox as one
backend's shape: "its own `/tmp`, no network, its own PID namespace". Three things were
wrong with that as a standing rule.

First, `lib/sandbox.mjs` hardcoded `npm ci`, `/workspace`, `/tmp/jiti` and this repo's
measure script. pi-aia-asf is a software factory for writing general software; a sandbox
that only runs its own repo is not a sandbox, it is a fixture.

Second, "no network" is not always right. A flow that installs nothing can run with no
network, and running that way surfaces hidden network dependence. A flow that must reach a
registry cannot. Measured: bwrap can do "no network" (`--unshare-net`, DNS blocked) or
"host network" (shared namespace, not parallel-safe), but not "own network with outbound"
— `slirp4netns` fails `setns(CLONE_NEWNET): Operation not permitted`. Docker can do all
three, at 329 MB of image and 500 ms–2 s per flow.

Third, a capability the backend cannot provide was being silently approximated. That is
the failure mode a sandbox exists to prevent: the flow runs, the isolation is not what was
asked for, and the result is attributed to the code under test.

## Options considered

- **Keep ADR-0016 as written.** Simple, and it makes the sandbox a bwrap-shaped thing that
  cannot run a Python project. Rejected.
- **One backend, one policy.** Rejected: bwrap is the right default (78.5 KB binary, no
  daemon, no image, ~0.8 s startup, the host toolchain through read-only binds) and docker
  is the right answer for a different userland or for `isolated` networking. Choosing one
  loses the other's case.
- **Downgrade silently when the backend cannot comply.** Rejected: a silently weaker
  sandbox is worse than a refusal, because the result still looks valid.
- **Declared spec + capability model, refusal on gap (chosen).** The spec says what the
  flow needs; the backend says what it can do; the difference is an error with a reason.

## Consequences

- The bootstrap is declared (`--bootstrap`, repeatable) and runs on the HOST, once, with
  network. Installing dependencies is not the test — that is what lets the test run with
  no network at all. A failed bootstrap removes the worktree and reports both streams.
- The worktree is mounted at its real path, not `/workspace`: a project's absolute paths
  must mean the same thing inside and outside the sandbox.
- The cache is bound at its own path, not a fixed `/cache`: bwrap cannot create a mount
  point on a read-only root.
- The measurement must run inside the sandbox. A host-side sampler sees the launcher
  (29 MB), not the flow, and the capacity probe would over-subscribe the machine.
- An unmeasured flow is not a free flow: a null or zero peak is refused, never recorded as
  0. A flow shorter than the sampling interval used to report `peakRssMb: 0`, which would
  have computed unbounded flows.
- Suite timeouts are measured, not guessed: 4x the recorded cost with a 120 s floor. The
  limit catches a hang, and a hang is infinite.
- Proven on a stdlib-only Python project: `create --bootstrap "echo bootstrapped >
  .bootstrapped"` then `test --command "python3 test_math.py"` — three tests green,
  network blocked, 0.4 s.
