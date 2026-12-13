# Parallel development orchestration

**What this machine can actually do, and how to do it safely.**

Written after measuring the testing environment rather than assuming it, running the
suite three ways, and then trying to do the thing the proposal asks for — run a
development flow in a separate worktree — which failed immediately and exposed four
defects that had nothing to do with parallelism and everything to do with the suite
never having been run outside this one checkout.

The short answer: **this machine supports two concurrent flows, not four, and the
binding constraint is memory, not CPU.** The longer answer is below, because the
interesting part is what a worktree does *not* isolate.

---

## 1. The machine, measured

| | |
|---|---|
| CPU | 4 vCPU, Intel Celeron N5105 @ 2.00 GHz |
| RAM | 7,210 MB total, **1,203–1,663 MB available** during measurement |
| Swap | 16 GB, **11.4 GB in use** |
| Disk | 232 GB, 70 GB free (69%) |
| `/tmp` | 3.6 GB tmpfs, **487 MB–1.1 GB free** |
| Load | 1.68 / 1.89 / 1.86 |
| `cpu.pressure` some | avg10 6.74%, **avg60 41.03%**, avg300 56.35% |
| `memory.pressure` some | avg10 0.00%, avg60 0.21%, avg300 0.47% |
| `memory.pressure` full | avg60 0.14% |
| `io.pressure` some | avg60 1.85% |

The box is not idle and not dedicated. It also runs minio, dockerd, mongod, and three
to four `pi` sessions totalling ~1.4 GB. A second user account runs its own pi install
that writes into the shared `/tmp`.

**Read the pressure numbers, not the load average.** `cpu.pressure some avg60 = 41%`
means that for 41% of the last minute, *something* was waiting on a CPU. That is
already a contended machine. `memory.pressure full avg60 = 0.14%` means almost nobody
is stalling on memory *yet* — but 11.4 GB of swap in use says the machine has been
living at its limit for a while, and the 1.2 GB "available" is the residue.

`cpu.pressure` reports a `full` line, but it is always `0.00`: CPU is not a resource
where every task stalls at once the way memory is. So `some` is the only useful CPU
signal — worth knowing before writing an admission controller, because a check on
`cpu.full` would silently never fire.

---

## 2. What one flow costs

A "flow" here is one agent working in one checkout: a `pi` process plus the test
suites it runs. Measured with `scripts/measure-flow.mjs`, which samples the summed RSS
of the whole process tree every 100 ms.

| Flow | Wall | Peak summed RSS | Peak procs |
|---|---|---|---|
| `pi --help` (startup floor) | 6.3 s | **196.3 MB** | 1 |
| full suite, serial | 286.6 s | **838.5 MB** | 8 |
| full suite, `ASF_JOBS=2` | 223.7 s | **1,136.8 MB** | 14 |
| full suite, `ASF_JOBS=4` | 269.4 s | **927.0 MB** | 18 |

Live `pi` sessions on this box range from 16 MB to 570 MB; the working ones sit at
165–570 MB. So a flow's cost is:

```
pi session     196 MB floor, 300–600 MB while working
suite run      270–840 MB depending on concurrency
─────────────────────────────────────────────────────
one flow       ~470 MB minimum, ~700 MB realistic, ~1.4 GB worst case
```

**The speedup is not linear and it turns around.** Two jobs gave 1.28× (286.6 → 223.7 s).
Four jobs gave **0.94× — slower than serial** (269.4 s). The suite is not CPU-bound at
four jobs; it is competing for the same 1.2 GB and the same four cores as everything
else on the box, and the timeouts scale with `ASF_JOBS` so a starved suite waits longer
before it is killed.

That is the single most important number in this document: **adding jobs past two made
this machine slower.** Any orchestrator that defaults to `nproc` is wrong here, and
`run-parallel.sh` already defaults to `nproc`.

---

## 3. The ceiling

```
available RAM        1,203–1,663 MB
one flow             ~700 MB realistic
────────────────────────────────
flows that fit       1.7 – 2.3  →  2
```

Two flows. Not four, not `nproc`. And two flows only when the machine is otherwise
quiet — the 1.2 GB figure already has three pi sessions and a docker daemon in it.

The honest recommendation is **one flow plus the orchestrator**, with a second flow
only when `memory.pressure full avg60` is near zero and available RAM is above ~1.5 GB.
The orchestrator itself is a `pi` process: 196 MB floor.

This is why the answer to "if free resources allow parallel tests" is *conditionally
yes, at two* — and why the condition has to be measured at the moment of the decision,
not configured once.

---

## 4. What pi-aia-asf already has

Do not rebuild these. They exist, they are tested, and they are better than what a
first draft would produce:

- **`lib/parallel-estimate.mjs`** — computes serial cost, critical path under a
  concurrency cap, the speed-up that cap yields, and the conflicts. Requires all of:
  no file conflict, no unowned shared interface, ≥3 fully independent packages, ≥1.3×
  speed-up. Otherwise it says serial and records why.
- **`lib/parallel-decide.mjs`** — reads the work-package table from `.asf/PLAN.md` and
  returns `verdict: "parallel" | "serial"` with reasons.
- **`test/run-parallel.sh`** — suite-level parallelism: longest-first (LPT) scheduling,
  every suite its own process, its own `ASF_STATE_ROOT`, durations from the resume cache.
- **`skills/aia-asf/references/06d-delegation.md`** — the worker brief, the file
  partition, the no-mutual-dependencies rule (with the verified experiment: four agents
  editing one file, one of four edits survived, all exited 0), the join lane, and the
  rule that the full suite runs after the rebase.
- **`asf_baseline`** — measures pre-existing failures in a throwaway worktree at the base
  commit, so "the suite was already red" is distinguishable from "this run broke it".

**The gap is not the decision or the join. It is the machine and the checkout.** The
estimator reasons about *minutes*; nothing reasons about *memory*. And nothing said how
a worker gets a checkout it can actually run.

---

## 5. Four defects found by trying it

The proposal says "run development and basic testing on separate worktrees". So I made
a worktree and ran the suite. It failed — 75 of 75 suites — and none of the failures
were about parallelism.

### 5.1 A fresh checkout could not run its own suite

`test/setup.sh` linked `jiti`, `typebox` and `@earendil-works/pi-coding-agent`. The repo
also imports `@earendil-works/pi-ai`. This checkout ran anyway because an `npm install`
months earlier had left a real `pi-ai` directory behind; a worktree has no such history:

```
Error: Cannot find module '@earendil-works/pi-ai'
  Require stack: /tmp/wt-probe/lib/extension/tools/health.ts
```

**Fixed.** `setup.sh` now links every package the pi install exposes, not a hardcoded
list, and `ASF_SETUP_NM` redirects the target so a test can bootstrap a scratch tree
without repairing the checkout it is testing. `test/test-setup.mjs` is the regression
test (12 checks), including a non-effect assertion that redirecting the output leaves
this checkout's `node_modules` unchanged.

### 5.2 A missing tool silently became a system tool of the wrong version

With no `node_modules`, tool resolution fell through to PATH and `createRequire` walked
up the whole filesystem to `/usr/share/nodejs`. The gate then ran **eslint 6.4.0** with
the flat-config flags eslint 9 introduced:

```
eslint failed: Invalid option '--config-lookup' - perhaps you meant '--config'?
```

reported as code-health failures that were not code defects. The metric stopped meaning
what it says, silently.

**Fixed.** A PATH binary is only this tool when it is the declared major version, and a
resolved package must live inside the base's `node_modules` chain. The rejection names
both versions: `system eslint 6.4.0 is not the declared ^9.39.5`. Three new tests in
`test/test-health-tools.mjs`, with the non-trigger (a matching PATH binary is still
accepted) and the case where `--version` fails.

### 5.3 `npm ci` refused to run

`package-lock.json` was out of sync with `package.json` — `pi-agent-core@1.5.0` in the
lock against `1.6.0` in the manifest, and eight more. `npm ci` is the only reproducible
install, and it would not run at all:

```
npm ERR! `npm ci` can only install packages when your package.json and
package-lock.json or npm-shrinkwrap.json are in sync.
```

**Fixed.** Lockfile refreshed (68 insertions, 64 deletions). A worktree now bootstraps
in **17 s / 332 MB**.

### 5.4 The suite went red on a loaded host

`test/test-preflight.mjs` read this machine's real free disk and RAM. In the worktree it
failed at 487 MB free against a 512 MB bar — a true statement about the machine and a
false one about the code.

**Fixed.** `probeWritable` takes `freeBytes` alongside `memAvailable`; the test injects
both, with a non-trigger asserting the real numbers are still read when no override is
given. Mutation-verified: removing the injection produces 4 failures.

### 5.5 And one that was just wrong

`test-scratch.mjs` was listed twice in `suites.txt`, so it ran twice for months.
`test-module-coverage.mjs` checked that every test file is listed; nothing checked that
no file is listed twice. Added, mutation-verified.

**After all five, a fresh worktree bootstraps and passes the full suite:**

```
git worktree add --detach /tmp/wt-probe HEAD   # instant, 4 MB of source
npm ci --prefer-offline                        # 17 s, 332 MB
ASF_RESUME=0 bash test/run-all.sh              # ALL SUITES PASSED
```

That is the foundation the rest of this document stands on. It did not exist before.

---

## 6. What a worktree isolates — and what it does not

A git worktree shares the object store and gives each checkout its own HEAD, index and
working tree. That is enough to stop two agents from overwriting each other's files, and
it removes index-lock contention entirely.

It does **not** isolate:

| Resource | Shared across worktrees | Consequence |
|---|---|---|
| `.git/hooks` | yes | a hook one flow installs runs for every flow |
| `.git/config` | yes | credentials, remotes, `rerere` settings |
| Branch names | yes | two flows cannot both hold `main`; a stale registration blocks a name |
| Ports | yes | two suites binding 3000 collide |
| `/tmp` | yes | **the leak check fails** (see below) |
| Databases | yes | two flows migrating one DB corrupt it |
| The network | yes | rate limits, external APIs |
| CPU and RAM | yes | the ceiling in §3 |

### The leak check is the specific blocker

`test/leaks.mjs` snapshots `/tmp` for `asf-*` entries before a run and fails if new ones
appear, filtered by uid so another user's files are not counted. Two flows under the
**same uid** each see the other's `asf-harness-state-*` directories as new leaks, and
both fail — for a file neither of them leaked.

This is not a bug in the leak check; it is the leak check answering a question that only
makes sense for a whole run. **The leak check belongs to the orchestrator, not the
worker.** Snapshot before spawning, verify after merging, and let workers run with the
check off.

### What the suite already isolates

Worth stating because it is more than expected: `test/harness.mjs` gives every suite its
own `ASF_STATE_ROOT` scratch directory, `run-parallel.sh` keeps every suite in its own
process, and the suite binds no ports and touches no database. So *suite-level*
parallelism is already safe. The collision is at *flow* level, and only through `/tmp`.

---

## 7. Containerization: four options, and what each costs

pi ships four isolation methods. None of them is free, and on this machine three of them
are not affordable.

| Method | What it isolates | Cost here | Verdict |
|---|---|---|---|
| **Plain Docker** | whole pi process, files, network, credentials | a container is another 200–400 MB; `dockerd` is already running at 153 MB | possible for **one** flow, not two |
| **Docker Sandboxes** | managed sandbox, credentials stay on host | needs `sbx` and a proxy; not installed | not available |
| **OpenShell** | filesystem, process, network, credential, inference policies | needs a gateway; not installed | not available |
| **Gondolin** | built-in tools and `!` commands in a micro-VM | needs QEMU + Node 23.6+; this box has Node 22 | not available |
| **bubblewrap** | filesystem, network, PID namespace | installed; ~5 MB per sandbox | **the affordable option** |

`bwrap` is present and unprivileged user namespaces are enabled
(`unprivileged_userns_clone=1`, `max_user_namespaces=28565`). A profile that gives a
worker its own filesystem view, no network, and its own `/tmp`:

```bash
bwrap --ro-bind / / \
      --bind "$WORKTREE" "$WORKTREE" \
      --tmpfs /tmp \
      --unshare-net --unshare-pid \
      --die-with-parent \
      --clearenv --setenv PATH /usr/bin:/bin \
      --chdir "$WORKTREE" \
      bash test/run-all.sh
```

**Two traps, both real:**

1. **`--tmpfs /tmp` is the point, not a detail.** Without it the worker shares `/tmp` and
   the leak check collides exactly as in §6. With it, the worker's temp files vanish with
   the sandbox — which also means a leak inside the sandbox is invisible. That is the
   right trade for a worker and the wrong one for the orchestrator.
2. **`--unshare-net` does not stop DNS.** The resolver socket at
   `/run/systemd/resolve/io.systemd.Resolve` is a Unix socket, not a network call, so a
   sandboxed process can still resolve names unless you also `--tmpfs /run/systemd/resolve`.
   A network boundary that leaks DNS is not a network boundary.
3. **`--clearenv` or the environment leaks.** Provider keys in the parent environment are
   visible inside the sandbox otherwise.

And the honest caveat: **a sandbox profile that has not been driven end to end is a
hypothesis, not a control.** The suite must be run inside it, green, before anyone claims
the worker is isolated. On this box that is one more 286 s run per profile.

**Recommendation: do not containerize yet.** Worktrees plus a per-flow `/tmp` are enough
for two flows, and a sandbox that has not been verified is worse than none because it
invites trust. Revisit when the machine has more RAM or the flows need different
dependency trees.

---

## 8. Conflict detection and the merge lane

The measured conflict rates from practitioners who have run this at scale:

| Strategy | Conflict rate |
|---|---|
| Naive merge of parallel branches | 15–20% |
| Upfront conflict detection before spawning | 5–10% |
| Task partitioning by file | **0%** (with reduced parallelism) |
| Supervised merge | 2–5% |

ASF already mandates the 0% row: partition by file, and if you cannot name the partition
you do not have independent work. What it does not have is the *detection* step — a
read-only check that two planned packages will not collide, before any agent starts.

`git merge-tree` does this without touching the working tree:

```bash
git merge-tree --write-tree main feature-a feature-b   # exits non-zero on conflict
```

That is cheap enough to run for every pair before spawning, and it catches the textual
conflicts the estimator's file-overlap check already predicts — so its value is as a
*verification* that the partition was right, not as a new signal.

**The semantic conflicts are the ones that matter**, and no merge tool catches them: A
changes a signature, B calls the old one, the merge is clean and the build is broken.
That is why `parallel-estimate.mjs` treats an unowned shared interface as a dependency.
The only defence is the full suite in the rebased state, which 06d already requires.

### The merge lane, as it should run

```
for each branch, one at a time:
    git rebase main                      # onto the updated main
    run the FULL suite in the rebased state
    fast-forward only if every check passed
```

Forbidden, and already written down in 06d: an LLM resolving a merge conflict, merging
without the full suite in the rebased state, two joins in flight. Conflicts are for a
human who can see both intents.

**One addition this research argues for:** the join lane should run the suite **once per
branch, in the rebased state**, not once at the end. A failure after the third merge is
attributable to the third branch only if the first two were green in their rebased state.
Otherwise the orchestrator is bisecting by hand.

---

## 9. Failure containment and attribution

The failure modes that actually happen, and the control for each:

| Failure | What it looks like | Control |
|---|---|---|
| Worker exits 0 without doing the work | verified: a subagent explained a missing file conversationally and exited 0 | validate the output against the brief; read the file, run the test |
| Worker's suite is red for a pre-existing reason | the base commit was already failing | `asf_baseline` before spawning — the worktree at the base commit, measured |
| Two workers edit one file | 1 of 4 edits survives, all exit 0 | file partition, stated in the brief |
| A killed worker leaves a worktree | `git worktree list` shows `prunable`; the branch name is still held | see below |
| A worker OOMs the machine | everything dies, including the orchestrator | admission control (§3), not hope |
| A worker leaks temp files | `/tmp` fills, unrelated writes fail with `-122` | orchestrator-level leak check (§6) |

### The worktree that outlives its directory

Tested directly:

```bash
git worktree add -b feat .t1     # ok
rm -rf .t1                       # the directory is gone
git worktree add -b feat2 .t1    # fatal: '.t1' is a missing but already registered worktree
git worktree prune               # clears the registration
git worktree add -b feat .t2     # fatal: a branch named 'feat' already exists
```

So a killed worker leaves **two** things behind: a registered worktree pointing at a
missing directory, and a branch name that is still held. Recovery is `prune` **and**
`branch -D`, in that order — and this repo already had one such leftover
(`/tmp/asf-base-3863237`, from an older `asf-base-` prefix, pruned during this research).

The control: **the orchestrator owns the worktree lifecycle, not the worker.** Create,
record, and remove in a `finally`; prune on start; and never let a worker name its own
branch.

---

## 10. Proposals

Ordered by evidence strength and cost. Each states what it buys and what it risks.

### P1 — Measure the machine before deciding to parallelise (highest value)

`parallel-estimate.mjs` reasons about minutes and files. It should also reason about
memory, because on this box memory is what turns a 1.28× speedup into a 0.94× slowdown.

Add a capacity probe that reads `/proc/meminfo` (`MemAvailable`), `/proc/pressure/memory`
and `/proc/pressure/cpu`, and returns the number of flows that fit:

```
flows = floor(MemAvailable / perFlowMb)   capped by cpu.pressure and by 2
```

with `perFlowMb` measured, not guessed — `scripts/measure-flow.mjs` already produces it.
The verdict gains a fourth reason: `"serial — the machine has 1.2 GB available and a flow
costs 700 MB"`. A refusal that names the resource is a refusal someone can act on.

**Cost:** one module, one test, ~100 lines. **Risk:** low — it only ever refuses more.
**Evidence:** P2 = 1.28×, P4 = 0.94× on this machine.

### P2 — Make the leak check an orchestrator property

Workers run with the check off; the orchestrator snapshots `/tmp` before spawning and
verifies after merging. Add `ASF_LEAK_CHECK=0` to `run-all.sh`/`run-parallel.sh` and
document that a worker flow sets it.

**Cost:** a flag and a paragraph. **Risk:** a worker that leaks is caught one level up,
later — acceptable, because the orchestrator is the only process that can tell whose leak
it is. **Evidence:** §6, and the second-account incident that made the check uid-aware in
the first place.

### P3 — Specify the worktree lifecycle

A short section in 06d: create detached, bootstrap with `npm ci`, run `asf_baseline`
before handing it to a worker, remove in a `finally`, prune on start, never let a worker
name its own branch. Include the recovery sequence from §9.

**Cost:** documentation. **Risk:** none. **Evidence:** the prunable worktree this repo
had, and the branch-name trap above.

### P4 — Record the bootstrap as a tested contract

`test/test-setup.mjs` now asserts that a bootstrapped tree resolves what the repo
imports. Extend the idea: a `scripts/worktree-bootstrap.sh` that does `npm ci` +
`setup.sh` and prints the cost, so the orchestrator has one command and one number.

**Cost:** small. **Risk:** none. **Evidence:** §5.1–5.3 — three defects, all in the
bootstrap, all invisible until a worktree was tried.

### P5 — Give each flow its own `/tmp`

`TMPDIR=<flow dir>` per worker. Cheap, and it removes the leak collision at the source
rather than by policy. Note that it also moves the preflight probe's target, which is
correct — each flow should prove *its own* temp space.

**Cost:** one environment variable. **Risk:** low. **Evidence:** §6.

### P6 — Containerize only after a profile is driven end to end

Not now. The bwrap profile in §7 is a starting point, and the DNS leak and `--clearenv`
trap are the two things that will bite. A sandbox that has not run the suite green is a
hypothesis, and trusting it is worse than not having it.

**Cost:** one 286 s run per profile, plus the profile itself. **Risk:** medium — a
sandbox that silently breaks the suite produces failures nobody can attribute.
**Evidence:** pi's four documented isolation methods, three unavailable here.

### P7 — Do not default `ASF_JOBS` to `nproc`

`run-parallel.sh` defaults to `nproc` = 4, and 4 jobs measured **slower than serial** on
this machine. Default to 2, or to the capacity probe from P1.

**Cost:** one line. **Risk:** low. **Evidence:** 269.4 s at 4 jobs vs 223.7 s at 2 vs
286.6 s serial.

---

## 11. What not to do

- **Do not run four flows because there are four cores.** Measured: slower than serial.
- **Do not let an LLM resolve a merge conflict.** It drops peer changes or leaves markers.
- **Do not merge without the full suite in the rebased state.** A clean merge is not a
  working build.
- **Do not trust exit code 0.** Verified: a subagent reported a missing file
  conversationally and exited 0.
- **Do not containerize before the profile is verified.** An unverified sandbox invites
  trust it has not earned.
- **Do not let a worker own its worktree or its branch name.** The orchestrator does, or
  a killed run leaves a name nobody can reuse.
- **Do not parallelise work that shares an interface.** Disjoint files are not
  independence; the merge is clean and the build is broken.

---

## 12. The one-paragraph version

This machine has four cores and 1.2 GB of headroom, and two concurrent flows is its
ceiling — four is measurably slower than one. A flow costs about 700 MB: a `pi` process
at 196 MB floor plus a suite at 270–840 MB. Worktrees are the right isolation primitive
because they are instant and free, but they isolate files only — not `/tmp`, not ports,
not the leak check, not memory. Before any of this could be tried, a fresh worktree had
to be able to run the suite at all, and it could not: three defects in the bootstrap and
one non-deterministic test, all now fixed and tested, and a worktree now bootstraps in
17 s and passes. The remaining work is a capacity probe so the decision is made on
memory rather than enthusiasm, a leak check that belongs to the orchestrator, and a
written worktree lifecycle. Containerization is available and affordable only as
bubblewrap, and should wait until a profile has been driven end to end.
