# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.31.1] - 2026-12-19

### The install was not atomic, and a suite could not fail

`npm install` unpacks into `node_modules/<name>` file by file, so a session that
loads a module mid-unpack can read a MIXED package — a new `observe-work.ts` calling
`taskComplete` against an old `tracked.mjs` that does not export it. jiti compiles
ESM to CJS, so the missing export surfaces as `TypeError: (0 , _tracked.taskComplete)
is not a function` inside the tool_call gate, which then reports "the check failed to
execute, that is not a pass". It hit two sessions on two releases. The install now
stages the package and swaps it with two renames: a rename is atomic, an unpack is
not, and the window shrinks from the whole install to two syscalls.

The harness checked `verdict === false`, so a suite returning the string `"FAIL"`
printed its FAILs and exited 0 — a test runner that cannot fail, which is the hole
the harness exists to close. Two suites returned exactly that string. Any string
verdict that is not `"PASS"` now fails, and both suites return a boolean.

## [0.31.0] - 2026-12-19

### ASF's own records are not source, and the language list is one list

Editing a decision record, a health baseline or a state file armed a run and demanded
a test run for a file no test can exercise. They were source because they end in
`.json` and `.asf/` was not in the skip list, so ASF's own bookkeeping counted as the
project's code. `.asf/` is now skipped alongside `.git/`, and the `.bmx-*` artifacts
with it. The guard that made `.asf/config.json` source "so adding an exclusion cannot
escape the run that adds it" is gone with it: bookkeeping is not code, and an
exclusion is a project decision rather than a code change.

The language list was different in every scanner. `index-coverage.mjs` knew Scala but
not C, `run.mjs` knew only JS and TS, `activation.mjs` knew a third set — so a Go
project had its store findings computed over an empty corpus and its suite gate blind
to its test files, not because ASF cannot read Go but because one list was never
widened. `lib/code-health/languages.mjs` is now the one list: the major languages an
enterprise codebase is written in, from JavaScript and Python through Java, Kotlin,
C#, Go, Rust, C and C++, Swift, Dart, Elixir, Erlang, Haskell, Clojure, OCaml, COBOL,
Pascal, Fortran, Ada, SQL, shell and Solidity. Every scanner reads it, and the test
naming conventions follow it — `foo_test.go`, `FooTest.java`, `FooTests.cs`,
`foo_spec.rb`, `FooTest.kt`, `FooTest.php` are tests now, not just `foo.test.ts`.

## [0.30.0] - 2026-12-16

### Three findings whose remedy could not be followed

A project's health report asked for work that could not be done, three times over.
A finding whose documented remedy is a no-op is worse than a false positive: the
reader concludes the agent is not trying, and the metric never moves.

`undeclared-store` said "declare it in .asf/store.json" and the declaration could
not close it — `classifyProject` takes the corpus only and `familyFindings` read
`result.undeclared` and nothing else. A store entry may now name the files it
covers (`files: [...]`, globs allowed), and a declared file is no longer reported
as undeclared. That is what the text always promised, and the only version where a
genuinely mixed file can be declared instead of rewritten to please a scorer.

`entity-ownership` reads `s.owners`, but `KNOWN_FIELDS` did not list it and the
parse built a fresh object without it — so the documented remedy was rejected as a
typo AND dropped. The error said "typo" about the thing the finding asked for. A
field a rule reads is a field the parser must accept.

`sqlReads` reported tables named "both" and "what" from prose in comments. The
cause was not comments: `stringLiterals` did not skip regex literals, so
`/^```/.test(l)` put three backticks into the walk and every quote after it was
paired wrong. The "literal" that came out was 2,020 characters of real code and
comments, and `sqlReads` found `FROM both` across it. A desynchronised scanner does
not produce one wrong answer; it produces garbage for the rest of the file. The
lexer now lives in `lib/code-health/js-lex.mjs` and skips regex literals, with the
heuristic stated honestly: `/` is genuinely ambiguous without a parser, so when it
cannot tell it says "division", because a missed regex only costs a literal that
was not found while a false regex swallows real code.

## [0.29.0] - 2026-12-16

### A debt report the PO can actually reach

The idle debt report told a ticket session to "put the list on the ticket with
`bmx_ticket_progress`". That instruction could not be followed: a real report is
tens of thousands of characters (betamaxx's is 32,261) and a ticket note caps at
2,000. It named a tool and left the reader to discover the constraint by failing —
the vague-instruction defect this project keeps fixing. The line now names the file
that holds the full report, states the cap, and says what to put in the note: the
counts per metric, the worst few locations, and the path. The file is the record
and the note is the pointer.

The report is also written at a fixed path now, `.asf/state/health-debt.json`,
alongside the keyed one. A consumer outside ASF would otherwise have to replicate
`sanitizeRoot`'s rule — including the sha1 suffix it appends when the root path is
longer than 72 characters — and a replicated rule drifts. The path is the contract;
the algorithm is not.

## [0.28.2] - 2026-12-16

### The release shipped a changelog placeholder

`scripts/release.sh` fell back to `- (describe changes for X)` when `[Unreleased]`
was empty, and because the test suite runs BEFORE the changelog is written, no
test ever saw the placeholder. It shipped: 0.28.1 went out with the placeholder,
and the anti-pattern suite only caught it on the NEXT run — after the tag and the
publish. A gate that runs before the thing it checks is not a gate.

The check now runs before anything is bumped and refuses rather than writing a
placeholder nobody will read. It lives in `scripts/changelog-guard.mjs` so it is
testable on its own instead of being an untestable heredoc in a shell script, and
it uses the same regex the writer uses, so the guard and the writer cannot
disagree about what "the unreleased section" means.

## [0.28.1] - 2026-12-16

### The packaging allowlist missed a script, again

`files` in package.json enumerates scripts by name, so a new script is invisible
to it until someone remembers. `scripts/worktree-registry.mjs` shipped missing
once, and `scripts/temp-isolation.mjs` shipped missing again — the installed copy
had no CLI and nothing said why. The rule is now mechanical: every script a
shipped module invokes must be in the tarball. A comment that names a script is
documentation, not an invocation, so the check reads code lines only.

## [0.28.0] - 2026-12-15

### A temp tree inside the repo is not isolated

A project's test helper created a temp tree under `.bmx-tmp` inside the repo, and
a check walked up from that temp tree and found the *real* pack instead of the
temp one. The suite then passed or failed for a reason that had nothing to do
with the code under test — and the workaround was "run the root suite with the
default TMPDIR and the platform suite with TMPDIR inside the repo", a hidden
coupling between a verdict and an ambient environment variable.

Two rules are now checkable instead of remembered. A temp tree lives outside the
project, so anything that resolves a path by walking up from one cannot reach the
real project. And TMPDIR is never inside the project, because if it is, every temp
tree the suite makes is under the repo and the first rule is violated by
construction.

`lib/temp-isolation.mjs` is the rule; `scripts/temp-isolation.mjs` is the CLI the
suite runs before any test, so a dirty project refuses the run instead of producing
a verdict nobody can trust. `lib/scratch.mjs` now refuses to create a temp tree
inside the project rather than falling back to one — falling back is the defect.
`test/leaks.mjs project <root>` reports temp trees left inside the project, which
is a different and worse defect than a leak in /tmp.

## [0.27.0] - 2026-12-15

### A release is a terminal evidence kind

Shipping produced no evidence ASF could read. `npm run release` is not a test
command, so it recorded no `suite-run`; the only release-shaped entry,
`clean-room`, could block on failure but never satisfy anything on success. A run
whose whole deliverable was "publish version X" therefore had no way to say so,
and the completion gate kept demanding the evidence the release had already
produced — while the deploy's own files invalidated what it did produce.

A release is now recorded as its own evidence kind, derived from the pipeline's
own output: the package and version the registry served, the tag, and whether the
published artifact was verified. A verified release satisfies the artifact floor
and names the version and tag a reviewer can check against package.json and the
git tag (07-release). It satisfies the suite floor only when its output showed a
test runner — `suiteRan` is an observation, never an assumption, so a pipeline
that ships without testing still owes the suite. An unverified release is a
finding, not a pass: something was published that nobody installed.

The entry is never guessed. A release whose output cannot be parsed records
nothing, because an entry with an invented version is evidence of a ship nobody
can identify.

## [0.26.0] - 2026-12-15

### A ten-day run, because shipping counted as a code change

A Betamaxx run opened on 5 December and was still open on 15 December, spanning
tickets 636 to 639. Its `filesTouched` held ten files and not one of them was
source: a deploy script, a ticket entry, a run report. Every ticket was judged
against the union of everything the previous tickets had touched, and the run
could not close because the act of delivering kept invalidating the proof of
delivery.

Three things were wrong, and all three are now fixed.

**Shipping is not a source mutation.** The deploy step writes `.deploy-0639.sh`,
`.bmx-entry-639.md` and `.asf/reports/run-0.25.639.md`. ASF adopted those as
source edits, moved the mutation clock, and made the health verdict stale by
definition — so the deploy re-opened the gap it had just closed. Those paths are
now classified as delivery artifacts: still recorded for the subset gate, never
allowed to move the clock. A project can name its own with `gate.deliveryArtifacts`.

**A resolved ticket ends its run.** `bmx_submit_resolution` closed the tracked
item and left the run open, so the next ticket inherited everything the last one
had done. A run now closes when the task it was opened for is resolved — and only
after the gate has judged it, so resolving a ticket is not a way to skip the gate.
A run with an unmet gap keeps being steered.

**A park that says "ASF cannot tell" is a boundary.** When the same gap is asked
a fourth time, ASF parks with `work-outside-run-scope` — and that park now closes
the run, archiving the ambiguity in history instead of leaving the next ticket to
re-enter the identical state. A park for input still keeps the run open: the PO's
answer is what the run is waiting for, and a park for a spent steer budget still
keeps it open because the work is still owed.

## [0.25.0] - 2026-12-15

### Past debt blocked every ticket, forever

A Betamaxx run sat open for ten days. The project had 12 failing health metrics and
about 1,144 violations. Every ticket was measured against the **whole tree**, so every
ticket inherited all of them, was steered to "refactor the flagged code" for work it
never touched, and after three identical asks ASF parked with "work-outside-run-scope"
— then the next ticket re-entered the same state. A successful test and release could
not end the loop, because the gate could never be satisfied.

The gate was missing the distinction it already makes for tests: a red suite is debt
when the baseline was red too, and a regression when it was not. Health now gets the
same rule, against `.asf/code-health-baseline.json`. A violation the baseline already
recorded is **debt** — reported, never blocking. Only a metric that got worse is this
run's regression, and that still blocks.

The ratchet only tightens. Paying debt lowers the baseline, so debt that is paid stays
paid; adding debt never raises it, so today's regression cannot become tomorrow's
baseline and be forgotten. A failing metric with no baseline entry is debt, not a
regression — otherwise the first measurement of any legacy project would be an
unclosable run.

Absolute health is unchanged: the gate still measures the whole tree and the report
still shows every violation. Nothing is waived silently.

### The debt is reported when the session is idle

Not blocking on debt must not mean forgetting it. When no run is open, ASF injects the
full debt report into the TUI: every failing metric, its count, and the points that fix
it, ending with "to fix all of it, say 'fix all debt'". In a ticket session the report
says where to put it — `bmx_ticket_progress` on the claimed item — because a report that
only exists in a TUI the PO is not watching is a report nobody reads. Once per session:
debt does not change between turns, and a report repeated every idle turn is a nag.

Measured on the real project that looped: 14 failing metrics, **0 blocking, 14 debt**.

### Split out of files that outgrew the limit ASF enforces on everyone else

`lib/gates/health-facts.mjs` (the health rule), `lib/gates/project-scope.mjs`
(`coversProject`, which two readers need and neither may import the other for),
`lib/extension/handlers/settle-park.ts` (park and steer) and
`lib/extension/health-debt.ts` (where the ratchet and the report live).

## [0.24.11] - 2026-12-15

### A gate that measured nothing reported 0% duplication

Running the suite with `TMPDIR` pointing at a dot-directory made `test-health-tools` fail,
and the failure was real: jscpd matches its `--ignore` patterns against the **absolute**
path, so `**/.*` — the rule that keeps tool config out of first-party code — also matches
an **ancestor** directory. A project checked out under `~/.cache` (or `dist/`, or
`node_modules/`) was pruned entirely and reported 0% duplication, which reads as perfect
code.

The rules now describe the project's **contents**: a pattern starting with `**/` is
anchored at the project root, so it still excludes every dotfile inside the project and
can no longer reach above it. As a belt, `sources: 0` over a corpus that has something
analyzable is reported as "not measured" rather than as a 0 — `scanned: 0` is
examined-nothing, never a pass. A corpus of one-liners is still a legitimate 0: a file
shorter than `min-lines` is not analyzable.

### The release refused because /tmp was full of other sessions' work

`preflight` refused the release: 411 MB free on a 3.6 GB tmpfs, 512 MB needed. The space
was 1.8 GB of the PO's recordings and 3 GB of another session's `hf-*` trees — not this
run's to delete. The root filesystem had 59 GB free, so the work was pointed at
`~/.cache/asf/tmp` via `TMPDIR`, which is also ASF's own doctrine: temp work does not
belong on tmpfs, because tmpfs is RAM.

That is how the jscpd defect surfaced: a temp dir under `~/.cache` is a dot-directory.

## [0.24.10] - 2026-12-14

### ASF demanded a full release ceremony for a throwaway probe script

Enforcement attached to the first source mutation. Writing one `.mjs` probe file — the
kind of thing research produces and deletes — opened a governed run, and the run then
wanted a full suite, a health verdict, browser evidence and `run_complete`. That is the
strictness for shipping software, applied to a question.

A write no longer opens a run. It **arms** one: the mutation is remembered, and the
blind-edit nudge still fires so an agent that edits without testing hears about it. A run
opens when something **claims** a deliverable — a real test-suite run, an explicit `/asf`
start, or `run_complete` — and the run adopts what was armed before it existed, so the
gate still judges the edits that preceded the claim.

Four defects surfaced while making the claim path carry the same weight as the write path:

- The run's mutation clock was stamped `now` at open, so a green suite that started
  *before* the run opened looked older than the edit it had just proved, and the gate
  demanded a test that had already happened. The clock is now the earliest adopted edit.
- `state.sourceMutated` was never set when adopting, so the gate read `false` and skipped
  every source-dependent floor — the decision gaps, the store check. A run opened by a
  claim looked like a run that had touched nothing.
- Opening a run reset the runtime, throwing away what the agent did while arming it: the
  same run steered twice on the same decision and offered the same register twice. The
  run now adopts the snapshot — but the decision state only when the root matches, because
  decision ids are per-project and a read in one checkout must never look read in another.
- The backfill offer was per session rather than per project, so a session that moved to
  another project never heard about its missing register.

`observeActivation` moved to `lib/extension/handlers/activation.ts` and the run card to
`lib/extension/run-card.ts`; both files had outgrown the limit ASF enforces on everyone
else.

### The sandbox was written for this repo

`lib/sandbox.mjs` hardcoded `npm ci`, `/workspace`, `/tmp/jiti` and this repo's measure
script. A sandbox for a software factory has to run any project: any language, any test
command, any bootstrap, with or without network.

A flow is now a **spec** — `command` (required, no default: a default is a guess about a
project this module has never seen), `network`, `memoryMb`, `image`, `mounts`, `env` —
against a **backend capability model**. bwrap does `none` and `host`; docker adds
`isolated` and a different userland. A capability the backend lacks is refused with the
reason, never silently downgraded. The bootstrap is declared (`--bootstrap`, repeatable)
and runs on the host with network, which is what lets the test run with none at all. The
worktree is mounted at its real path, so a project's absolute paths mean the same thing
inside and outside.

Proven on a stdlib-only Python project: `create --bootstrap "echo bootstrapped > .bootstrapped"`
then `test --command "python3 test_math.py"` — three tests green, network blocked, 0.4 s.

Bugs this surfaced, all fixed: `pickBackend("none")` threw instead of returning the
sentinel; bwrap cannot create a mount point on a read-only root, so the cache is bound at
its own path; a flow shorter than the sampling interval reported `peakRssMb: 0` and would
have computed unbounded flows (an unmeasured flow is not a free flow); a bootstrap failure
reported on stdout produced an empty error.

### Suite timeouts are measured, not guessed

`test-store-audit.mjs` takes 36 s idle and was killed at 120 s under load. The limit is now
4× the recorded cost with a 120 s floor: the limit catches a hang, and a hang is infinite.

## [0.24.9] - 2026-12-14

### The skill told an agent to run commands that were not in the package

`skills/aia-asf/references/06d-delegation.md` says to run
`node ~/.pi/agent/npm/node_modules/pi-aia-asf/scripts/capacity.mjs` — a path resolved
against the **installed** package. `scripts/` was not in package.json's `files`
allowlist, so every one of those commands pointed at a file that did not exist. The gate
stayed green because the suite runs from the working tree, where they do.

`calibrate.mjs`, `capacity.mjs`, `worktree.mjs`, `measure-flow.mjs`, `sweep-temp.mjs` and
`preflight.mjs` now ship. `test-packaging.mjs` gained a check that every
`pi-aia-asf/scripts/*` path named in the skill is in the packed artifact, with a
non-trigger asserting `release.sh` and `mutate.mjs` stay out — they are this repo's tools,
not the consumer's.

### The sandbox assumed the project under test was this repo

`worktree.mjs test` ran `node scripts/measure-flow.mjs` inside the worktree, so it only
worked in a checkout that had that file. It now resolves the instrument from the module
that ships it, and runs `test/setup.sh` only when the project has one.

## [0.24.8] - 2026-12-14

### The flow count was one machine's measurement wearing a formula's clothes

`lib/capacity.mjs` shipped with `DEFAULT_PER_FLOW_MB = 700`, `DEFAULT_MAX_FLOWS = 4` and
`CPU_PRESSURE_BUSY = 50` — numbers measured on this box, hardcoded as if they were the
formula. On any other machine they are wrong in the confident direction, and nothing in
the code says so.

The rule is now measured, not assumed. Flow 1 always runs alone, and while it runs it is
measured: `scripts/calibrate.mjs -- bash test/run-all.sh` records the peak RSS of the
whole process tree and the wall time into `.asf/state/<project>/capacity.json`. Then
`flows = floor(MemAvailable x 0.6 / (measuredPeak x 1.25))`, capped by the CPU count and
clamped to at least one. The `0.6` and `1.25` are safety policy, not machine constants.
No calibration, a calibration from a different machine, or one recorded before a change
to the suite (`suiteHash`) all answer 1 flow with the reason. A failed flow is refused:
a red suite's memory is not a flow's memory.

### A worktree isolates files, and nothing else

Two flows in two worktrees still share `/tmp`, the network, the npm cache and the
machine's memory — so the leak check fails for both, each seeing the other's `asf-*` temp
dirs as its own leak. That is the specific thing that made flow parallelism impossible.

`scripts/worktree.mjs test <id>` now runs a flow's suite in a bubblewrap sandbox: its own
`/tmp`, no network, its own PID namespace, the host read-only, the worktree bound back
writable, and a cgroup memory cap through `systemd-run --user --scope`. bwrap is a 1.2 MB
binary with no daemon and no image and adds about 0.8 s of startup; Docker is available
as `--backend docker` when a different userland is needed. If neither is installed the
command refuses rather than running unsandboxed.

A private `/tmp` breaks three things, each now bound back per flow: jiti's compile cache
(`/tmp/jiti`, or every run recompiles — 1.6 s becomes 18.5 s), npm's cache (the suite
calls npm, and `~/.npm` is read-only in the sandbox), and the measurement itself (a
host-side sampler sees the sandbox launcher, not the flow).

`scripts/worktree.mjs create` bootstraps a detached worktree with `npm ci` and
`test/setup.sh`, and removes it if the bootstrap fails; `prune` clears registrations whose
directory is gone and reports the branches still held.

### A suite deleted the developer's real spec memory

The first full run inside a sandbox failed on `test-input-channel.mjs`, which wrote into
`~/.pi/agent/skills/spec-memory/projects/<key>` and then `rm -rf`'d it in cleanup —
deleting the real spec store for that project key. It now resolves the store through
`ASF_STATE_ROOT` exactly as the extension does, and refuses to run if the resolved path is
inside the real one. The read-only home is what surfaced it.

## [0.24.7] - 2026-12-13

### A checkout could not run its own suite

This was found by trying to do the thing the parallel-orchestration research asks
for — run a development flow in a separate git worktree — which failed immediately,
75 suites of 75, and none of the failures were about parallelism.

- **A fresh checkout could not run its own suite.** `test/setup.sh` linked `jiti`,
  `typebox` and `@earendil-works/pi-coding-agent`; the repo also imports
  `@earendil-works/pi-ai`. This checkout ran because an `npm install` months earlier
  had left a real `pi-ai` directory behind, and a worktree has no such history. The
  bootstrap now links every package the pi install exposes, and `ASF_SETUP_NM`
  redirects the target so a test can bootstrap a scratch tree without repairing the
  checkout it is testing. `test-setup.mjs` is the regression test.
- **A missing tool silently became a system tool of the wrong version.** With no
  `node_modules`, resolution fell through to PATH and `createRequire` walked up to
  `/usr/share/nodejs`, so the gate ran eslint 6.4.0 with the flat-config flags eslint
  9 introduced and reported `Invalid option '--config-lookup'` as code-health
  failures. A PATH binary is now only this tool when it is the declared major
  version, and a resolved package must live inside the base's `node_modules` chain.
  The rejection names both versions.
- **`npm ci` refused to run.** `package-lock.json` was out of sync with
  `package.json` — nine packages, `pi-agent-core@1.5.0` in the lock against `1.6.0`
  in the manifest. `npm ci` is the only reproducible install and it would not run at
  all. Refreshed; a worktree now bootstraps in 17 s.
- **The suite went red on a loaded host.** `test-preflight.mjs` read this machine's
  real free disk and RAM, so it failed at 487 MB free against a 512 MB bar — a true
  statement about the machine and a false one about the code. `probeWritable` takes
  `freeBytes` alongside `memAvailable`, and the test injects both, with a
  non-trigger asserting the real numbers are still read when no override is given.
- **`test-scratch.mjs` was listed twice in `suites.txt`** and ran twice for months.
  `test-module-coverage.mjs` checked that every test file is listed; nothing checked
  that no file is listed twice.

After these, a fresh worktree bootstraps and passes the full suite.

### The parallel decision now asks the machine

`parallel-estimate.mjs` reasoned about minutes and files. It could not see the
machine, so on a box with 1.2 GB free it recommended three concurrent packages — and
three flows cost about 2.1 GB.

Measured with `scripts/measure-flow.mjs`: the full suite took 286.6 s serial, 223.7 s
at 2 jobs (1.28×), and **269.4 s at 4 jobs — slower than serial**. The ceiling is
memory, not `nproc`, and past it more jobs make the machine slower while looking
busier.

- **`lib/capacity.mjs`** reads `MemAvailable` and `cpu.pressure some avg60`, divides
  by the measured cost of one flow (700 MB), and returns how many concurrent flows
  fit — with the reasons. The decision function is pure and takes every reading as an
  argument, so it is testable on a machine whose free memory is whatever it happens to
  be. Unknown memory means one flow, never more; one flow is always allowed, because
  zero would disable parallelism permanently and nobody would notice.
- **`estimateParallelism` takes `capacity`** and refuses when it is 1, naming the
  memory in the reason, and caps `maxConcurrent` at the machine's number rather than
  the caller's optimism.
- **`run-parallel.sh` defaults `ASF_JOBS`** from `scripts/capacity.mjs` instead of
  `nproc`.

`RESEARCH-parallel-orchestration.md` records the machine measured, what one flow
costs, what a worktree does and does not isolate, the four container options pi ships
(three unavailable here), the bwrap profile with its DNS and `clearenv` traps,
conflict rates, failure containment, and seven proposals. `06d-delegation.md` gains
the machine section, the worktree bootstrap, the `asf_baseline`-before-worker rule,
and the worktree recovery sequence.

## [0.24.6] - 2026-12-07

### A handler registered and never fired by a test

`before_agent_start` is the path that puts the run card back after a compaction —
the corpus has 1,588 compactions and 18 library reads near one, so this is the
mechanism that keeps the instructions in context. It was registered, and no test
fired it.

- **`test-active-process.mjs` fires it.** A compaction re-arms the card, the next
  agent start delivers it, and the start after that returns nothing — the card is
  delivered once, not on every start.
- **`test-module-coverage.mjs` asserts the wiring.** Every `register*` export is
  called by `index.ts`, and every event the extension subscribes to is fired by a
  test. A handler nobody calls and an event nobody fires are the same defect the
  code comments describe twice: a mechanism that existed and nothing invoked.

## [0.24.5] - 2026-12-07

### A parameter's default lived in two places and agreed by coincidence

`PARAMS` documents `gate.falsePositiveBudget` as 0.05 and `gate.blocksPerRunBudget`
as 3, and `authority.mjs` wrote `?? 0.05` and `?? 3` beside it. Changing the table
would have changed the documented default and not the behaviour — the two numbers
agreed only because nobody had edited one of them.

- **`authority.mjs` reads its defaults from `PARAMS`.** One number, one place.
- **`consumedBy` is checked.** It is the claim `/asf config` relies on to refuse a
  knob nothing reads; `test-module-coverage.mjs` now asserts every parameter is
  mentioned by the file it names, and that the file exists.

## [0.24.4] - 2026-12-07

### The store audit was the store's; the same shape was everywhere else

The audit that says "no gaps" covered eight store metrics. The rest of the library
had the same defect in a different place, so the check is now library-wide.

- **`test-module-coverage.mjs`** asserts four things about the whole of `lib/`: every
  module has an export a test names, every export is referenced somewhere, every
  `.d.mts` declares every export of its `.mjs`, and every test file is in
  `suites.txt`. Each direction alone is a half-truth — a module no test names is a
  module nobody has run, and an export nothing references is a claim the code does
  not make.
- **`model-patterns.mjs` had no test.** It is a table of cascade dialects
  (`ON DELETE CASCADE`, `onDelete: Cascade`, `dependent: :destroy`,
  `CascadeType.REMOVE`, …) and no test named any of them, so a pattern could stop
  matching and the model gate would report fewer cascades — which reads as a cleaner
  project, not as a broken rule. `test-model-patterns.mjs` gives every marker an
  example and a near-miss, and fails if a table entry has no example.
- **`waivers.mjs` is tested at its boundary.** "The line above" is a rule, and an
  off-by-one makes a waiver cover a finding it was never written for.
- **Thirteen `.tmp-ch-*` directories had accumulated in `test/`.** The suite cleaned
  up at the end of the file, which does not run when the suite throws — and a fixture
  in the repo is invisible to the `/tmp` leak check. It uses `scratchDir` now, and the
  module-coverage test fails on a leftover in `test/`.
- **A stray `.tmp-heredoc.mjs` from November** was sitting in `test/` and would have
  been read as a test file.

## [0.24.3] - 2026-12-07

### Ten of the twenty DoD items named a gate that does not exist

The delivery report prints "enforced by: clean-room-release", "enforced by:
trace-gate", "enforced by: independent-reviewer-gate". None of those names appears
anywhere in the code. A reader had no way to tell which of the twenty claims were
real, so the report overstated the harness by half and the honest items were worth
less for it.

- **Every item now declares a `kind`.** `rule` is a write-time blocker and the name
  must be a rule the gate source defines; `settle` is the completion gate and the
  item carries the regex of the gap it produces; `none` means nothing blocks and the
  item is attested. `test-dod-checks.mjs` asserts all three, and drives the gate to
  prove each `settle` gap is really produced.
- **`ACCEPTANCE_FIELDS` is read, not just exported.** The four ways a decision earns
  `accepted` were listed in a constant and hardcoded again in the check beside it.
- **`checkPromotion`/`checkDemotion` are driven, not described.** Their only test was
  the string "checkPromotion is defined and called". The ladder underneath was tested;
  the wrapper that decides when to call it was not. `test-gate-authority.mjs` drives
  both through the real handler, with the dependencies passed explicitly because jiti
  gives every import its own module instance.
- **The leak detector no longer blames this run for another user's temp file.** It
  counted every `asf-*` entry that appeared during the run; this machine has a second
  account whose pi install writes `asf-eslint-<pid>-<rand>.mjs` into the shared /tmp,
  and a full suite failed on a file no fix in this repo could remove. The temp-hygiene
  rule is "clean only what you created", so the check is the same rule. `test-leaks.mjs`
  tests it, including the foreign-owner case.
- **`scratch.sweep` reports a failed removal** instead of swallowing it — a silent
  catch in a cleanup path is how a leak becomes invisible.
- **Three suites could not report a verdict.** `test-baseline-tool`,
  `test-code-health` and `test-loop-exits` printed their counts and exited 1 on
  failure, but exported no marker, so the runner warned it could not tell. A suite the
  runner cannot read is a suite that can fail silently.
- **Three `.d.mts` files omitted exports** (`TEST_PATH_RE`, `REPEAT_LIMIT`,
  `MAX_RUN_STEERS`, `isSubsetCommand`, `trailingStep`). The typecheck passed because
  nothing imported the missing names, so the declaration claimed to describe a module
  and did not. `test-typecheck.mjs` now compares every `.d.mts` against its `.mjs`.
- **`bypass-requested` is tested.** Invoking `asf-approve` records friction, not
  evidence that the gate is wrong — and the recording had no test at all.

## [0.24.2] - 2026-12-07

### The audit that says "no gaps" was itself the gap

Every run found a new hole in the store surface, and each hole was found by hand.
The holes had one shape: a metric, a rule, a standard sentence and a test that were
supposed to agree and did not. So the agreement is now a test.

- **`test/test-store-audit.mjs`** builds a project that trips all nine store levels
  and one that trips none, and asserts the whole cross-product: every planned metric
  has a runner, receives the corpus, produces a value rather than a silent zero,
  fires on the dirty fixture, stays silent on the clean one, has a report label, is
  named in the standard, and every rule is registered, emitted, stated in 06j/06k
  and named by a test.
- **A metric wired to nothing is an error, not a zero.** `runAll` used to `continue`
  past a plan with no runner, so six store metrics reported 0 on every project for
  a week. It now returns `{ error: "no runner for tool X" }`, and the audit asserts
  no metric is wired to nothing.
- **`lib/code-health/rules.mjs`** is the registry: 26 rules, each with the invariant
  it implements, the standard that states it and the metric that emits it. A finding
  whose rule is not in the registry is an error, so a rename cannot quietly orphan a
  rule from its standard.
- **`STORE_LEVELS` is one list.** The settlement gate required model and
  index-coverage; ADR-0012 added plan-assertion; six more levels were added and the
  gate never noticed — a run could skip seven of nine levels and still settle. The
  gate now reads the same list the metric registry plans, and the audit asserts the
  two cannot drift.
- **A7 is checked.** `derived-copy`: a project that writes to a vector, search or
  key-value store and has no deletion path for it is a finding. Non-triggers: no
  derived family, a deletion path anywhere, or a store declared `appendOnly`.
- **Every rule has a waiver, and the waiver is printed.** `asf-perf-accept: <reason>`
  on the line above a finding excuses it and the reason appears in the report — a
  rule with no escape hatch is a rule that gets switched off, and a waiver nobody
  can see is indistinguishable from a rule that stopped working.
- **The mutation harness stopped depending on `/tmp`.** It called `/tmp/mut.mjs`,
  and when the temp dir was cleaned all twenty-one mutations reported
  "PATTERN MISSING" at once — which reads as "every pattern drifted" and was
  actually "the mutator is gone". `scripts/mutate.mjs` is in the repo now, and it
  reads the pristine copy so one failed restore cannot turn the next mutation into
  a no-op. 24 mutations, all caught.
- **Four dead exports removed** (`SHAPE_CHANGE_RE`, `invariantOf`, `rulesFor`,
  `scopeInjections`) — a helper nothing calls is a claim the code does not make.

## [0.24.1] - 2026-12-06

### The query-discipline rule stopped firing on things that are not queries

On a 200k-line project the rule reported 193 findings and 131 of them were false.
That is the failure mode a rule cannot recover from: a finding list nobody trusts is
a finding list everybody waives, and the waiver is what the report carries.

- **The loop body is brace-matched, not a 600-character window.** 30 of 68 N+1
  findings were queries that ran *after* the loop. One loop is now one finding,
  however many queries it issues.
- **`.find(` is not a store call.** `batch.tickets.find((x) => …)` is an array
  method; `s.find("reports", { title })` is a round trip. The argument decides — a
  collection name or a filter object is a query, a function is a predicate over
  memory.
- **A subquery is part of one statement.** Three `EXISTS (SELECT 1 …)` clauses in one
  constant read as "the same query issued twice". They are one statement.
- **A unit of work is (class, function).** Two functions are two units, and two
  implementations of one interface are two alternatives — only one of them runs.
- **A one-row lookup is not a projection problem.** 35 of 74 `SELECT *` findings were
  `WHERE id = $1`. The cost of `SELECT *` scales with the row count, so the rule now
  exempts `LIMIT 1`, an equality on a key column, and a single-row accessor
  (`.get()`, `.findOne()`, `.one()`, `.first()`). An `OR` defeats the key —
  `WHERE id = $1 OR status = 'open'` is a scan, `WHERE id = $1 AND (a OR b)` is one
  row, and the parenthesis is the difference.
- **SQL is read where it can live.** Only inside a string literal or a `.sql` file,
  so a comment is not a query.

`lib/code-health/query-scope.mjs` computes the scope — function spans, class spans,
brace-matched bodies, statement boundaries — instead of approximating it with a
character window. 193 findings become 62, and the 62 are statements that can return
many rows or round trips that repeat. 26 new checks in `test-store-discipline.mjs`
(68 total) and seven new mutations in `scripts/mutate-store.sh` (15 total).

## [0.24.0] - 2026-12-06

### A store is classified by how it is accessed, never by what it is

The betamaxx incident was diagnosed as a missing index and it was not one: the
collection had an index, and the index did not contain the field the store injected
into every predicate. A gate built as a list of product rules would have had a
MongoDB rule, and that rule would have been "does the collection have an index" —
which is the check that passed while the database saturated a CPU. So the rules are
behavioural invariants over access paths, keyed by access model, and no rule source
names a product (ADR-0013).

- **Eight families, one set of invariants.** Document, relational, vector,
  key-value, wide-column, search, graph, time-series. A file is classified by what
  it does — the query grammar it sends, the shape of its index declarations, the
  shape of its predicates — and a driver name is a hint with weight, never the
  classifier. A file that imports a document driver and sends SQL is relational,
  and the gate says so.
- **Ambiguity is an answer.** A store-ish file whose evidence does not decide is
  reported `undeclared`, never guessed at. A one-point lead between two families is
  still ambiguous.
- **A3 is the incident as a rule.** A store that injects a field into every
  predicate has made that field the leading key of every query. The index that
  starts with `status` is correct for the code written and wrong for the query sent,
  and no static scan can see it — so the rule is a declaration plus the plan
  assertion, not a call-site inference.
- **Nine store metrics, one corpus read.** `asf-family`, `asf-path`, `asf-query`,
  `asf-owner`, `asf-structure`, `asf-migration` join the model, index-coverage and
  plan-assertion levels; all nine share one pass over the files and one index scan,
  so the gate stays fast enough to run on every settle.
- **Query discipline (A11).** N+1, the same predicate issued twice, and `SELECT *`
  are findings — with non-triggers: a loop over an already-fetched set, a seed
  script, `LIMIT 1`.
- **Structures and evolution (A12-A14).** One module owns an entity's access; the
  structure is a decision recorded for a named access pattern, and a declared
  pattern no query reads is the re-tooling trigger; a migration is expand, migrate,
  contract — idempotent, reversible or with a declared rollback, and it says what
  happens to the rows that already exist.
- **SQL is read where it can live.** Only inside a string literal or a `.sql` file.
  Scanning the raw text made a comment that said "a marker from a build this tree
  cannot back" a table called `a`.
- **A schema file is not a migration.** Only `migrations/` and version-prefixed
  files are migrations; `schema.sql` is applied once by a tool, not re-run.
- **The plan metric can see tests.** The corpus carries test files, because the
  plan metric asks what the tests assert — and a corpus without them made it report
  "no test file found" on every project. Each scanner filters for what it needs.
- **06j §8-9 and 06k §11-12** state the invariants once, and the model DoD names
  all nine levels. ADR-0013 and ADR-0014 record the two decisions.

### A process that writes temp files owns their removal

The suite leaked 13,006 temp dirs into `/tmp` and filled it; a full `/tmp` fails an
unrelated `write` with `Unknown system error -122`, which reads as a release bug.
Later a per-user quota on `/tmp` was spent while `statfs` still reported 611 MB
free: 0.23.0 was published and then could not be verified, because the install
gate died on a 400 MB write. Both failures were temp artefacts, and neither was
discovered by the work that caused it.

- **One mechanism.** `lib/scratch.mjs` owns every temp path ASF creates —
  the health tools' eslint config and jscpd output, the baseline worktree, the
  release gates' install trees. Cleanup is registered once, so a caller cannot
  forget it, and it survives a kill: `process.on("exit")` does not run on the
  default `SIGTERM` path, which is exactly how the dirs accumulated.
- **The signal half is opt-in.** A CLI entry point calls `scratchSignals()`; a
  library loaded into a host does not, because it does not own the host's shutdown.
- **Preflight probes the write, not just the disk.** `statfs` cannot see a
  per-user quota. The check now writes — but bounded at 64 MB, because on tmpfs
  the bytes are RAM: the first version wrote the full 512 MB bar and could have
  OOM-killed the machine it was checking. On tmpfs it also compares the bar
  against `MemAvailable`.
- **The release checks its own leaks.** `release.sh` snapshots the temp dir
  before its gates and verifies after them; a release that leaves 500 MB behind
  is how the next one fails with a quota error that looks like a code bug.
- **`scripts/sweep-temp.mjs`** removes only ASF's own prefix, only entries older
  than an age limit, and never anything a live process holds open. Dry run by
  default. `--tmpdir` exists so a test can point it at a fixture: a test that runs
  `--apply` against the real temp dir deletes real data the moment one check
  inside the sweep is wrong.
- **06b Rule 24** states the rule, including what it forbids: sweeping. Clean
  what you created, in your own namespace, never what is open.
- **jscpd's memory is the corpus, not the engine.** v5 is already the Rust
  binary; measured here at 185 files → 52 MB and 1,370 → 390 MB, linear at
  ~285 KB/file, so a 23,787-file project needs ~6.8 GB and jscpd has been
  OOM-killed on this machine at 3–4 GB RSS. Duplication is now refused with a
  "not measured" reason when the corpus exceeds a quarter of available RAM,
  instead of risking the machine.

### The store is named by its driver, not only by its shape

`standardsFor("platform/modules/mongodb/mongodb.js")` returned nothing. The
data-model route matched `models/`, `migrations/`, `prisma`, `mongoose` and `db`,
so a document store wrapped in `modules/mongodb/mongodb.js` and
`modules/*/store.js` — where the data model actually lives — was never pointed at
06j. In one project that was 200 data-model edits and 232 performance edits with
the governing standard in context zero times.

- **The route names the drivers and the wrapper modules:** `mongodb`, `mongo`,
  `store`, `persistence`, `database`, `knex`, `sequelize`, `typeorm`, `drizzle`,
  `dynamodb`, `firestore`, `postgres`, `mysql`, `sqlite`, `table`.
- **06k no longer matches a barrel `index.js`.** It matched `index(es)?` with no
  boundary, so every `index.ts` in a project was told to read the performance
  standard — the kind of false positive that teaches an agent to ignore the
  steer. It now matches `indexes`, plus `query`, `scan`, `sort`, `lookup`, `join`.
- **Segment-anchored:** `restore.ts` is not a store and `feedback.ts` is not a db.

### A store edit owes a store measurement, at every scale

The completion gate enforced a green suite, a health verdict (when one was
recorded), browser verification and clean-room install. It never read `model` or
`perf-evidence`: `settle.mjs` and `ledger-facts.mjs` contained zero references to
either. The DoD report printed twenty items and the gate consulted five.

Scale then decided whether a store was examined at all: `healthScopeGap` returns
early for small runs, so an auto-opened run — every run a project makes when it is
not doing a release — owed nothing but a passing test run. One project closed 18
such runs on a green suite while its health gate failed 8 of 9 metrics and its
database saturated a CPU.

- **`storeTouched`** (`lib/gates/store.mjs`): a run that edits store code owes the
  model and index-coverage levels, at every scale. A store is named by its path
  *or* by what it does — `modules/mongodb/mongodb.js` by name, `src/anything.ts`
  that calls `.collection("x").find()` by behaviour.
- **A skipped level is a gap, not a pass.** If the health gate skipped
  `modelFindings` or `indexCoverage`, the run is refused with the level named.
- **Index coverage** (`lib/code-health/index-coverage.mjs`): every collection the
  code reads must have an index declared anywhere in the project — `createIndex`,
  `CREATE INDEX ... ON`, or a registry object whose key is the collection and
  whose value carries `key:`. This is the gate a project writes for itself after
  the fourth "the database is slow again" incident, generalised.
- **Non-triggers, because a gate that fires on everything is ignored:** an
  `_id`-only read needs no extra index, an insert-only collection needs none, a
  collection named by a variable is invisible rather than guilty, and
  `asf-perf-accept: <reason>` waives one with a reason that appears in the report.
- **The store is detected by usage too.** `hasPersistenceFiles` is name-based, so
  a project whose queries live in `src/anything.ts` had the model level disabled;
  a store driver in `package.json` now makes both levels apply.

Six mutations, each caught: dropping index declarations (4 fails), never treating
a read as by-id (2), ignoring the waiver (1), removing the store branch (9), not
reading touched files (2), never recognising a driver dependency (4).

**The gate was then run against the project that motivated it, and it was wrong
three times.** A broad file list (36,291 entries, 5,685 of them Markdown) made
"from the" a table called `the`; a comment that said "they should be able to
select). ... draws its boxes from it" became a table called `it`; and a SQLite
`CREATE TABLE sessions` covered a Mongo `.collection("sessions")` that had no
index at all. The scan now reads only source files, reads SQL only inside string
literals (skipping comments), and keeps two sets of index names — a SQL index does
not cover a document collection. A table-valued function (`json_each`) is not a
table, and a primary key is an index. Against that project it now reports 0
unindexed collections in 733 files, which is the honest answer: the collections
are indexed, and the CPU problem is query shape, not coverage.


### The data-model standard now says what a query costs

06j's DoD had nine items — ownership, cascade, rebuild-by-delete, invariants,
identity, deletion, health, non-effect tests — and none of them mentioned an
index. The word "index" appeared once in the whole file, about deletion
propagating to caches. So an agent pointed at 06j by the routing steer read a
document about who owns a row when the parent dies, and nothing about what the
query scans. That is how a project can have perfect ownership declarations and a
database at hundreds of percent CPU.

- **M9 — every read has an access path, and the index is what provides it.**
  Coverage is not shape: an index on `{project_id, status, created_at}` does
  nothing for a query filtering on `{project_id, email}`.
- **ESR, stated as an order:** equality fields first, then the sort field, then
  the range — with the ERS exception kept as a measurement rather than a
  preference, because a very selective range can beat it.
- **The DoD carries it:** an index or a declared cold-query waiver, ESR or the
  measurement that justifies ERS, and the plan asserted in a test. A benchmark on
  an empty table is not evidence — a collection scan of zero documents is still a
  collection scan.
- **The standard says who checks what.** `indexCoverage` and the store rule are
  mechanical; the *shape* of an index is not checkable from source, so it stays a
  specification marked `met` with the plan as evidence.

Three mutations, each caught: removing the ESR order (1 fail), removing the
waiver (2), replacing the access-path rule with a slogan (1).


### A collection with no plan assertion is now a finding

The gate that catches the failure no static check can see. A store wrapper
injected `project_id` into every query condition; the index on the hot collection
did not contain it, so every claim poll walked all 1,044 pending rows of every
project to find nothing. The collection *had* an index, so collection-level
coverage passed — and the field that made the query slow was not in the code the
query was written in.

- **`planAssertion`** (model level): every collection the code reads must have a
  test that calls `explain`/`EXPLAIN` and asserts a plan field — `totalDocsExamined`,
  `nReturned`, `IXSCAN`, `Index Scan` — or carry `asf-perf-accept: <reason>`.
  A plan printed is not a plan asserted, and an assertion with no plan field is
  not a plan assertion.
- **Per collection, not "at least one".** A project with one plan test and forty
  collections has looked at one query.
- **No test files is an error, not a pass.** A project that reads collections and
  asserts nothing has looked at nothing; a migration-only project that reads
  nothing is skipped, because it has nothing to prove.
- **One corpus pass, two questions.** The coverage and plan metrics share a
  single index scan; scanning twice is how a gate gets slow enough that people
  stop running it.
- **The report says what it cannot prove:** the *strength* of the assertion.
  `expect(docs).toBeLessThan(2000)` on fifty seeded rows passes and proves
  nothing, and a skipped test is green.

On the project that motivated it: 18 collections read with no plan assertion,
while collection-level coverage reports 0. Six mutations, each caught: dropping
the assertion requirement (4 fails), counting `executionStats` as a plan field
(1), ignoring the waiver (2), ignoring `includeTests` (1), scanning source as if
it were tests (4), and turning "no test file" into a pass (1).

## [0.23.0] - 2026-12-02

### Instructions that survive a compaction, and a check that is not a reading assignment

0.22.0 pointed at the standards. This release answers the next question: why
instructions that *were* in context stopped being followed. Across the same ten
sessions there were 1,588 compactions and 18 library reads within 200 entries of
one: the contract was read once and then erased by the mechanism that keeps the
session alive. And the obligations ASF declares for the loop guard were loaded
zero times.

- **Declared obligations are actually loaded.** pi-vigilant reads
  `~/.pi/agent/obligations.d/`; npm installs ASF somewhere else, so all 17
  declarations were inert. ASF now installs its declaration file there at
  session start — idempotently, recorded as evidence when it changes.
- **The contract comes back after a compaction.** Six rules and the phase's
  mandatory reads, once per compaction, ~700 bytes, guidance not a stop, and
  never in a passive run. The compaction ordinal is in the text, so the steer
  dedupe cannot swallow it exactly when it is needed.
- **Steers are sparse by construction.** One steer per domain per run,
  consequence-ordered, capped at six. The baseline standards travel in the
  contract instead of riding along on every first edit.
- **A steer carries three questions, not just a path.** Each routed standard now
  has a "Questions this answers" block; the steer renders those questions,
  parsed from the file — never paraphrased in code.
- **The standards are declared obligations.** `standard-06h-security`,
  `-06j-data-model`, `-06f-stability`, `-06k-performance`, `-06g-test-design`
  and `-07-release` are path-scoped, class S, recurring: the guard opens a spec
  asking for the artifact ("the change states the trust boundary"), not for a
  read. A test now checks the declaration against the references in both
  directions, which the file's header had claimed and nothing checked.
- **ASF's declaration validator compiles scan patterns as JavaScript.** It
  accepted `(?i)`, which the guard rejects — dropping the whole obligation.
- **Library use is measured.** `scripts/library-audit.mjs` replays session
  traces; the run card shows `standards: X read · Y unread`.
- `test-code-health-ext` used bare `mkdtempSync` and leaked its fixtures when a
  loaded machine killed it at the 120 s limit; it now uses `scratchDir` and has
  the same 300 s budget as its sibling.

## [0.22.0] - 2026-12-02

### The library of standards is pointed at, not just listed

Ten Betamaxx and Conversense sessions — ~203,000 tool calls, ~13,600 source edits —
read ASF's 18 reference standards 27 times in total. `06h-security`, `06j-data-model`,
`06f-stability`, `06k-performance`, `06g-test-design` and `07-release` were never read,
while the agent made 283 security edits, 111 data-model edits, 474 stability edits and
4,499 test edits. Not one of those edits had its governing standard in context.

The routing table in `SKILL.md` ("read 06h when touching untrusted input") did not
reach the work: it is read once, if at all, and lost at the next compaction. What did
work was the run card naming the decisions in force — `asf_decisions get` went from 0
to 40 calls, most of them right after a card. A pointer at the moment of the work is
what gets followed, so the standards now get the same treatment.

- **Standards routing** (`lib/gates/standards.mjs`): the file being changed is matched
  against the standard that governs it — auth and secrets to `06h-security`, store
  writes to `06j-data-model`, external calls to `06f-stability`, queries and caches to
  `06k-performance`, tests to `06g-test-design`, release and CI to `07-release` — plus
  the baseline every change is held to (`06b`, `06c`, `06i`). The steer names the
  absolute path of each standard still unread, once per standard per run, and again
  after a compaction, because the text is gone with it. Guidance, never a stop.
- **A passive run is never steered, including guidance already queued for it**:
  `/asf passive` now drops the steers waiting for that run. A steer queued by the edit
  that opened the run used to arrive after the command and read as the switch failing.
- **The shipped CHANGELOG entry is no longer the release script's placeholder.** The
  0.21.30 section below is written out; the rule that checks it now has something to
  check.

## [0.21.30] - 2026-12-02

### A gate that cannot tell text from an action

The installed command-position gate fired on commands whose heredoc or `node -e`
argument merely *mentioned* `git push`, and escalated to a park at stage 7. It matched
words anywhere in the text; a shell matches command position.

- `commandSegments()` splits a command on `&&`, `||`, `;`, `|`, `&` and newline, and
  `PUSH_CMD` / `DESTRUCTIVE_GIT` are anchored to the start of a segment, so `sudo`,
  `env` and `time` wrappers still match and a quoted mention does not.
- `release.sh` runs `node scripts/preflight.mjs --release` before publishing, so a
  machine without the space for a release says so instead of failing halfway.

## [0.21.29] - 2026-12-02

### The gate that fired 655 times and could not see its own exit

### A piped suite is not a green suite

### Which suites does this change actually affect?

### Why every suite keeps its own process

### A gate that cannot tell text from an action

`push-without-recorded-green` matched the words anywhere in the command text. A shell
runs the *first word of a segment*, so `node -e 'x = "git push"'` runs node and passes it
an argument — but the gate fired on it, and blocked an edit whose heredoc merely mentioned
the words. Three times in one session, on work that had nothing to do with pushing, and
then it escalated to a park because the same refusal kept "repeating".

The rule now matches command position: the start of a line, or after `&&`, `;`, `|`, or a
`sudo`/`env`/`time` wrapper. `commandSegments()` splits the way the shell does, and the
destructive-git gate uses the same split for the same reason.

The release script also runs the release preflight now. 0.21.29 was published and then
could not be verified because `/tmp` was full — the worst state a release can be in, and
one a disk check at the start would have prevented. The suite's own preflight runs at the
suite bar, which is far lower than what a release needs.

### The typecheck is a gate, so it belongs in the suite

A full suite went green while `npm run check` failed with two type errors, and the
failure surfaced only when the release script ran it — after the suite had already been
paid for twice. The typecheck now runs as a suite: the parallel runner overlaps its ~19 s,
and the resume cache skips it when nothing changed.


Each suite pays ~3.9 s of fixed overhead — node start, jiti, the extension load — and
fifty suites is ~195 s of a ~340 s run spent loading the same extension fifty times. So
`test/reentrancy.mjs` asks the obvious question: can they share one process?

Nine of ten can. The tenth is the answer. `test-run-complete.mjs` passes alone and fails
after `test-active-process.mjs`, with the reason printed by the gate itself:

```
a web surface is touched but the browser evidence was recorded for
/tmp/asf-active-browser-evidence-KC0YuU, not /tmp/asf-rc-eJbt56
```

The evidence ledger is process-global. A suite that records browser evidence leaves it
where the next suite's run finds it, and the completion gate correctly refuses evidence
that belongs to another root. That is not a bug in either suite — it is the shape of the
extension, which keeps module-level state (the DOD item list, the parameter table, the
ledger, the runtime object) because a real session has exactly one of each.

The experiment stays in the repo as a report rather than a runner: it names which suites
survive and prints the failure that explains why the rest cannot.


The iteration loop is where the time goes: edit, test, edit, test. `test/select.mjs`
answers the question instead of leaving the agent to guess, and `run-all.sh --targeted`
runs the answer. Across the last ten commits it picks 2%–69% of the suite, median about
a quarter — because most changes touch a handful of files.

It refuses whenever narrowing is not safe, and every refusal runs everything: nothing
changed, a changed file outside the project, a changed file no suite references (we would
be skipping the only test that could catch it). A refusal still lists every suite, so a
caller that forgets to read `full` runs them all rather than none.

A targeted run is recorded as a subset and cannot satisfy the publish floor, which needs
a full green — so the worst case is an iteration run that misses something, never a
publish on a green that did not happen. Seven mutations of the selector were reverted one
at a time and each one failed the suite.


`./test/run-all.sh | grep -c FAIL` exits with grep's status, not the suite's — and grep
exits 0 exactly when the suite printed FAIL. A red suite recorded as green is the worst
direction a gate can be wrong in, because the publish floor then accepts it. The run now
records where its exit code came from, and `greenFullRun` refuses a status that belongs
to a later step. A steer says so at the moment the command is typed, when it can still be
fixed, and names an exit that works: `bash test/run-all.sh; status=$?; echo "$status"`.


`test-subset-without-impact` steered 655 times in one Betamaxx session — 115 on
2026-11-25, 105 on 11-26, 93 on 11-27 — and it was still firing daily at the end of the
session. It could not tell a legitimate one-file run, which is the right thing after a
one-file edit, from a shortcut, so every subset was treated as one and the only exit it
offered was the full suite.

Three defects, each hiding the next:

- The gate carried its own copy of the "is this a subset" rule, narrower than the one
  the ledger uses to record scope. It only recognised `.test`/`.spec` filenames, so
  `npx vitest run test/foo.mjs` — this repo's own convention — was recorded as a subset
  and steered as a full run. The rule now lives in one place (`isSubsetCommand`) and both
  the gate and the recorder call it.
- Nothing checked whether the subset covered the change. It now does: the run records the
  files it touched, and a subset that names a test referencing every one of them is the
  right run, not a shortcut. The steer names the files it does NOT cover, so the exit is
  something the agent can act on rather than "run everything".
- The test index only knew `.test`/`.spec` files, so in ASF's own repo it came back
  empty — which made every file "observable" and quietly disabled the proportionality
  rule this release is about. It now recognises both conventions.

A directory mention is not a file mention: `import "../lib/gates/x.mjs"` names a file
inside `lib/gates`, not the directory, and treating it as the directory made every file
in it look covered — the permissive direction, the one that skips a suite that does not
cover the change. An unreadable selected test vouches for nothing.

The preflight bar was also wrong: 512 MB of free disk refused a suite run on a healthy
machine with 511 MB free, and a suite run needs a few megabytes. Suite and release now
have their own bars, measured rather than guessed.

### The gate that made one session run the full suite 524 times

The traces say it plainly. A Betamaxx session ran the full suite **524 times**; on
2026-12-01 it ran it eight times in five hours — four platform runs at ~25 minutes and
four root runs at ~6 minutes, about two hours of testing in one afternoon. The run card
from that afternoon names the cause:

```
this run has changed: .../auth.js, .../sysadmin-alerts.test.ts,
                      .../tenancy.js, .deploy-alerts.sh
```

`.deploy-alerts.sh` is a deploy script. No test reads it. ASF counted it as a source
mutation, the suite-freshness gate judged the green run stale, and the only exit it
offered was another full suite.

The rule is now proportional, not a list of file types: **a mutation invalidates the
green suite only when a test can observe it.** Observability is decided by reference —
a test file that names the path, the basename, or the directory holding it — which is
checkable and explainable, and fails closed in every direction that matters: no test
files at all, a test file, a manifest, a path outside the project, and any file whose
observability cannot be established all count as observable. The module can only ever
say "no test references this", never "tests are fine with it".

The full clock is untouched. The health and browser gates measure the whole tree and
still need every mutation; only the suite gate reads the observable one. When the
observable clock is absent (a reload, a caller that does not track it) the gate falls
back to the full clock — the conservative answer, never a false green.

### Preflight, so a broken machine fails in two seconds instead of after 340

`npm run release` failed twice with `Unknown system error -122` on `write` — `EDQUOT`,
from a full `/tmp`. Each attempt had already run the full suite before reaching a wall
that had nothing to do with the code. `scripts/preflight.mjs` now checks free bytes,
free inodes, a clean tree, an npm login and a reachable registry *before* anything runs,
and reports every problem at once so one retry fixes them all. A check that does not
apply is not run, and the report says which checks ran rather than implying the rest
were verified.

### Resume, so a late failure does not re-run a suite that already passed

The suite cache is keyed on a hash of every tracked file plus the node version, stored
per suite rather than once for the cache. A suite is skipped only when *its own* recorded
hash matches and its last result was green — a single global hash would let a partial run
skip the suites it never reached on their stale green, reporting a full run that never
happened. Any change at all invalidates everything, so the cache can only skip work when
the code is byte-identical to a run that was already green. A resumed run says how many
suites it actually ran, and the completion gate still demands a recorded green full run,
so resume cannot close a run on its own.

### Temp-dir leaks are now a suite failure, not a surprise a week later

`test/scratch.mjs` registers cleanup in one place and wires the signals as well as
`exit`: the first fix used `process.on("exit")`, which does **not** run when `timeout`
kills a slow suite with SIGTERM — so the dirs survived exactly the runs long enough to be
killed. `test/leaks.mjs` snapshots `/tmp` before the suite and fails the run if anything
is left behind, so the next leak is caught by the run that causes it.

### Parallel runner, longest-first

`test/run-parallel.sh` runs the same `test/suites.txt` across `nproc` jobs, ordered by
recorded duration (LPT) so the tail is short. Every suite keeps its own process and its
own `ASF_STATE_ROOT`: running suites in one process was tried and breaks them, because
they mutate module-level state and expect a fresh extension. The per-suite timeout scales
with the job count — it exists to catch a hang, not to assert a speed, and under 4-way
load a suite that takes 39 s alone cannot finish in 120 s.

## [0.21.28] - 2026-12-01

### The suite filled `/tmp`, and a full `/tmp` looks like a release bug

`npm run release` failed twice with `Unknown system error -122` on `write`. That is
`EDQUOT`, and the cause was 13,006 leftover `/tmp/asf-*` directories: the test harness
created a state root per run and removed none of them, `test-baseline-tool.mjs` created
a git repo per fixture and removed none of them, and `scripts/verify-published.mjs`
cleaned up only in `finish()` — so a throw above it left a 330 MB install tree behind.

None of those is a release bug, but each one reads as one, and the cost is a full suite
re-run to discover it is not. All three now register cleanup on `process.exit`, which
runs on every path including a throw.


## [0.21.26] - 2026-12-01

### Eleven parameters that resolved perfectly and changed nothing

`/asf config --check` reported `perf.target`, `perf.cheapBudgetSeconds`,
`perf.scheduledBudgetSeconds`, all five `bench.*` knobs, `scan.fullScanRows`,
`scan.queryBudgetPerRequest` and `scale.linearity` as *declared but no gate reads it*.
Each one resolved, showed a band, calibrated against project measurements — and was
read by nothing. A project that set one believed it had changed behaviour.

The gates now exist and read them:

- `lib/gates/perf-evidence.mjs` — reads `.asf/perf/*.json`, and enforces
  `valid.scannedZeroIsPass`: a gate that examined nothing returns `no-evidence`, never
  `pass`.
- `lib/gates/perf-tripwires.mjs` — the CI-cheap tier: `queryBudget` (N+1),
  `planScan` (full table scan), `load` (throughput-per-load linearity).
- `lib/gates/bench-gate.mjs` — significance plus effect size, refusing a comparison
  that is not interleaved, whose raw samples were discarded, whose arms are too small,
  or whose machine is busy.
- `lib/gates/perf-placement.mjs` — charges each scenario against its tier budget, and
  resolves the declared target (`no-default: needs a declared target` when there is
  none, never an invented number).
- `lib/gates/perf-dod.mjs` — the Definition of Done item that runs all six gates.

Two of the three non-adaptive constants were also lying about being unconsumed:
`valid.interleavedComparison` and `valid.rawSamplesRetained` are exactly what the
benchmark gate reads, and the exemption that called them unconsumable was hiding a
real consumer. The exemption is now narrower — a non-adaptive constant is exempt only
when its gate is `all`.

`test/test-perf-gates.mjs` proves each parameter changes a verdict in both directions
(147 checks), and every one is mutation-checked: hardcoding the parameter's value in
the gate makes the suite fail. The old `test-performance-gates.mjs` had local
re-implementations of these gates as fixtures, so it proved the fixture and not the
product; it now calls the real gates.

## [0.21.25] - 2026-12-01

### `/asf rules` never worked in an installed copy

`extensionDir()` returned `dirname(fileURLToPath(import.meta.url))` — the module's own
directory, `lib/extension`. But `obligations.d/aia-asf.json` and `skills/` ship at the
package root, beside `index.ts`. So every installed copy answered:

    ASF declaration has problems:
    - …/lib/extension/obligations.d/aia-asf.json: the declaration file is missing —
      ASF without declared obligations has no enforcement surface

The command that answers "what enforces anything around browser testing?" answered
"nothing is declared" in every copy outside the repo. The suite passed because it hands
the repo root in directly, which is the shape of a test that verifies the fixture rather
than the product.

`extensionDir()` now returns the package root, and `cmdRules` passes the skill directory
(`<pkg>/skills/aia-asf`) to the pointer check — the two roots are different directories,
and passing one for both threw `ENOENT` on `references`.

## [0.21.24] - 2026-12-01

### A pointer to a renamed heading made a rule optional

`verifyRulesPreserved` in `lib/skill-budget.mjs` checks that a split lost nothing: every
rule heading, every `P##` marker, and every `file.md §heading` pointer still lands. Only
a test called it. A pointer to a heading that was renamed is how a rule becomes optional
while still looking complete, and nothing in the extension noticed.

`checkPointers(skillDir)` is the half that needs no baseline — it is meaningful at any
moment — and `/asf rules` now runs it alongside the declaration/test drift check.

## [0.21.23] - 2026-12-01

### Two wordings for one rule, and the vague one survived

The settle gate's dangling-work steer was fixed to name the park tool and the item
(`call bmx_request_input on "BMX-42"`), because "park it where a reviewer sees it" is a
description the agent has to interpret rather than an action it can take. The live
narration steer — the one that fires when the agent writes "waiting for the reviewer to
reply" — still said the vague version. Two wordings for one rule is how the vague one
survives: the fix landed in the path that was being tested.

`observeTrackedWork` now takes the channel and uses the same `dispositions()`, so both
paths name the tool and the item when the session has one.

## [0.21.22] - 2026-12-01

### The delivery report said the completion gate passed when it had never run

`/asf report` passed `runtime.lastSettleDecision || { missing: [] }`, and the renderer
read an empty `missing` as "all session facts recorded: health verdict, full-suite green
run, browser verification or structured n/a, delivery-report sections". A session that
had recorded none of those rendered a pass — in the one document whose job is to prevent
exactly that. `/asf gates` had the same line.

`null` now means "the gate never ran" and says so. It is not the same as "it ran and
found nothing", and the renderer is the only place that can tell the difference.

## [0.21.21] - 2026-12-01

### A documented command that printed nothing

`06d-delegation.md` told the agent to run `node lib/parallel-estimate.mjs` to decide
serial-or-parallel from numbers rather than enthusiasm. The module had no entry point,
so the command printed nothing and exited 0 — silence where a verdict should be, which
is worse than no command because it looks like it ran. It also named a path relative to
the ASF package, so from a project root it would not have resolved at all.

`lib/parallel-decide.mjs` reads the work-package table out of `.asf/PLAN.md` (or
`PLAN.md`) and prints the verdict, the serial cost, the critical path, the speed-up and
the reasons. A plan with no table is a serial verdict with the reason, not an error. The
doc now names the installed package path. (Split from `parallel-estimate.mjs`, which is
a pure function over packages and had outgrown the file limit.)

Reading the table exposed a second bug: the section regex used `$` in multiline mode,
which matches before *every* newline, so the section was one blank line and every plan
looked empty — the estimator would have said "serial, no work packages declared" for
every plan that had them.

## [0.21.20] - 2026-11-30

### The independent reviewer gate was a rule in markdown

`lib/review.mjs` (175 lines) decides whether a review actually happened: a citation
that does not resolve is not a weaker citation, it is no finding. Nothing invoked it.
The skill told the agent to treat an unresolvable citation as `not run`, and the code
that decides that was reachable from no path — so the rule was only in markdown, which
is exactly the failure the module's own doc comment argues against.

The `review` DoD item now reads the report the skill says to write (`.asf/review.md`),
parses its findings and runs `verifyCitations` against the project. Small work is
`not applicable` (the gate is large-work only); large work with no report is
`not observed`; a report whose citations do not resolve is `not observed` with the
rejected count. `lib/review.mjs` is now reachable from the extension entry point.

### A documented command that printed nothing

`06d-delegation.md` told the agent to run `node lib/parallel-estimate.mjs` to decide
serial-or-parallel from numbers rather than enthusiasm. The module had no entry point,
so the command printed nothing and exited 0 — silence where a verdict should be, which
is worse than no command because it looks like it ran. It also named a path relative to
the ASF package, so from a project root it would have failed to resolve at all.

`lib/parallel-decide.mjs` reads the work-package table out of `.asf/PLAN.md` (or
`PLAN.md`) and prints the verdict, the serial cost, the critical path, the speed-up and
the reasons. A plan with no table is a serial verdict with the reason, not an error. The
doc now names the installed package path. (Split from `parallel-estimate.mjs`, which is
a pure function over packages and had outgrown the file limit.)

Reading the table exposed a second bug: the section regex used `$` in multiline mode,
which matches before *every* newline, so the section was one blank line and every plan
looked empty — the estimator would have said "serial, no work packages declared" for
every plan that had them.

### Smaller fixes

## [0.21.19] - 2026-11-30

The delivery report was a decoration, and three gate modules were never called.

### The Definition of Done rendered ticks nobody computed

`DOD_ITEMS` carried a hardcoded `verified: true` on eight items, so an empty session
and a finished one rendered the same eight `✓ verified by the harness` lines. A tick
nobody computed is worse than no tick — it reads as coverage, and it was the exact
failure `report.mjs`'s own doc comment forbids ("the report does not convert an
absence into a green tick").

Every item now carries a check and the tick is computed from the ledger. Four states,
each with a reason on the line:

- `✓ verified` — evidence exists and says the item holds
- `? not observed` — the item applies and nothing was measured
- `– not applicable` — the item does not apply to this run
- `⚑ attested` — no producer exists in this install

`attested` is not a pass and not a failure. It is the honest name for an item ASF
cannot check, and it is why the report can be trusted about the ones it can.

### Three gate modules existed and nothing invoked them

`lib/gates/drift.mjs` (192 lines), `lib/gates/measurement.mjs` (223) and
`lib/gates/acceptance.mjs` (110) were tested in isolation and called from nowhere —
the `impactStated` shape, three times over. They are now the producers behind the
`docs`, `perf` and `security` items: drift checks the claims the task's own artifacts
make about the code, the measurement contract checks the task's own specs for a bare
`p95 < 2s`, and the acceptance rules validate a security acceptance when findings
exist. Wiring `docs` also exposed a second bug: the class-S short-circuit returned
before calling the check, so `checkDocs` stayed dead even after it was wired.

### A staleness check that could never fire

`greenFullRun` compared `run.at` — an ISO string on ledger entries — with a
millisecond number. `"2026-11-24T…" < 1796046279065` converts the string to a number,
gets `NaN`, and `NaN < x` is false. The check was present and inert. Both shapes are
now parsed, and the test pins the ISO one because that is what production produces.

### The parameter table had knobs that did nothing, and a guard that could not fail

Fourteen of sixteen parameters were never read by any code. `assertParametersAreConsumed`
derived `knownGates` from the table itself, so every gate name was by definition known
and the check could never fail — a guard that cannot fail is the same shape as a gate
that cannot fire.

Each parameter now declares `consumedBy`, the file that reads it. `null` is allowed and
reported: `/asf config --check` names every knob no gate reads, the settings screen says
`NOT CONSUMED — setting it changes nothing`, and `--set` refuses it rather than writing
a value the config file would carry forever. Non-adaptive parameters are exempt by
design — they are the method's validity rules, not knobs.

### One checklist, not two

`QA_CHECKLIST` in `types.ts` (fourteen items, rendered as `[ ]` boxes nobody filled) and
`DOD_ITEMS` in `report.mjs` (ten items, rendered with ticks nobody computed) were two
vocabularies for one checklist — which is how an item disappears from both. There is
now one list of eighteen items, and `/asf verify` renders the computed state instead of
empty boxes.

### Smaller fixes

- `checkDemotion` recorded a hand-built `{gate, to, reason}` instead of the transition
  `checkBudget` produced, so the transcript could not say what the gate was demoted
  FROM. The real object travels with the verdict now.
- `reportGaps` was a gate fed by a `reportFields` option no caller ever passed, so it
  could never fire. The report renders whatever evidence exists and says what is
  missing, so the gate's premise is gone with it.
- `refreshIndex` was exported and never called; the two call sites that duplicated its
  body now use it.
- The health-run entry records `skippedMetrics` (the metric keys that did not measure),
  so the report can tell "the model metric did not apply" from "it was never run".

### Tests

`test/test-dod-checks.mjs` is new: 102 checks across seventeen sections, every check
exercised in both directions. Mutation-tested — reverting the class-S fix fails 3,
hardcoding the tick fails 5, restoring the raw timestamp comparison fails 2, dropping
root scoping fails 1, ignoring health staleness fails 2, removing the consumption guard
fails 6, letting `--set` write an unconsumed knob fails 3, unmarking the screen fails 2,
dropping the demotion transition fails 2, ignoring review citations fails 2, and
applying the reviewer gate to small work fails 1.

## [0.21.18] - 2026-11-30

Two mechanisms that existed and nothing invoked.

### Gate authority was a ladder with no rungs

`authority.eligibility` and `authority.transition` were never called outside
`authority.mjs`, so every gate stayed on `probation` forever and the delivery report
described an authority ladder that could never move. Promotion is now wired:
`checkPromotion` runs after each verdict and promotes a gate that has been quiet
**and** has caught something — promotion proves power, not quiet, because a gate that
never fires looks exactly like a gate that works.

`blocksThisRun` was cumulative across the session, so a gate that blocked once in each
of four runs was demoted as if it had blocked four times in one. It resets when a run
opens.

### "Examined nothing" was counted as "confirmed false"

`recordVerdict` incremented `confirmedFalse` whenever a gate reported `scanned: 0`, and
the demotion budget reads the false-positive rate. So a gate that could not measure was
demoted as if it had fired on correct work — "I could not look" and "I looked and you
were right" are different facts. They are now separate counters, and the report shows
both.

### Evidence deduplication dropped evidence

`verdictSignature` used `JSON.stringify(rest, Object.keys(rest).sort())`. The array form
of the JSON replacer is a **filter applied to every object in the tree**, not just the
top one, so a nested object serialized as `{}` — two entries differing only in their
nested data produced the same signature and the second was silently dropped as a
duplicate. The signature is now a recursive, key-order-independent serialization.

### Tests

`test/test-gates.mjs` gained 10 checks for the authority ladder and the report line.
`test/test-evidence-kinds.mjs` gained 8 for the signature. `test/test-gate-liveness.mjs`
gained 3 that assert `eligibility`/`transition` are invoked outside `authority.mjs` — a
documented mechanism nothing calls is the `impactStated` shape.

## [0.21.17] - 2026-11-30

Six ways a gate answered a question about the wrong run, the wrong project, or the
wrong code.

### Citing one decision satisfied every governed file

`decisionGaps` asked one question for the whole run — "did it cite anything, or
record anything" — so a run that touched five governed files and cited one unrelated
decision closed with no decision gap at all. Engagement is now per decision: a
decision counts when it was cited, superseded, or named in a decision this run
recorded. Reading alone still does not count (you can read a decision and ignore it;
the separate unread gap is about whether it was ever in context), and the gap names
every unengaged decision rather than only the first.

Superseding had to become a fact of its own: the recorded id is the NEW decision, so
`action=supersede ADR-0004` left ADR-0004 looking untouched and the gap unclosable —
a steer naming an exit it did not implement. `runtime.decisionsSuperseded` records it.

### A decision cited in one run satisfied the next run

`decisionsRead`, `decisionsCited`, `decisionsRecorded` and `decisionsSteered` are
per-process and nothing reset them, while every gate that reads them says "this run".
So a decision cited in run A closed run B's decision floor, a decision read in run A
counted as read in run B, and a web touch in run A demanded browser evidence for a run
that had touched no web at all — a gap the agent could not close because there was
nothing to verify. `resetRuntimeRun()` and `resetRunScoped()` now run when a run opens.

Deliberately not reset: `tracked` (a claimed work item belongs to the session's work,
not to whichever run is open) and the re-anchor pacing counters (they pace the session).

### Decision ids are per-project, and the state was not

`decisionsRead` is a flat list of ids, and ids are per-project: reading ADR-0001 in
one checkout made ADR-0001 look read in another, so the unread gap never fired there.
`noteMeasureRoot()` clears the decision state when the measured root changes, because
the completion gate judges the run against one root.

### The config came from the previous project

`tool_call` read the project config BEFORE `observeActivation` moved the measured
root, so the first call in a new project applied the previous project's config: the
register was read from one root and the switches from another. Activation now runs
first. `measureRootSync()` also refuses a remembered root that is unrelated to the
current workspace — a session that moves to another checkout kept the old root in
memory and read its config.

### A health verdict or browser verification about code that has since changed

The suite gate already refused a green that predates the newest source change; the
health and browser gates did not, so measuring health and then editing closed the run
on a verdict about code that no longer existed. Both now compare against
`lastMutationAt`. A stale `fail` is not this run's violation to fix — it is this run's
measurement to take again. A structured `n/a` is a statement about the run, not a
measurement of a page, so it does not go stale.

### Tests

`test/test-run-scope.mjs` (15 checks) pins the reset and that `openAutoRun` calls it.
`test/test-decisions.mjs` gained 11 checks for per-decision engagement.
`test/test-gates.mjs` gained 8 for evidence staleness. `test/test-decisions-live.mjs`
gained a check that `read_before_edit: false` turns off the steer before the edit and
NOT the completion floor — the old assertion passed for the wrong reason, because a
decision read in an earlier project made this project's ADR-0001 look read.

## [0.21.16] - 2026-11-30

### `gate.source.exclude` — a project declares what its suite covers

`isSourcePath` answers "would a programmer write this file?". That is the right
question for *opening* a run and the wrong one for the completion gate, which needs
"can the suite tell whether this file is correct?". The two agree for application
source and disagree for operational scripts: `.deploy-0567.sh` and
`.bmx-0567-verify.js` are source by extension and invisible to the platform suite, so
the gate demanded a 30-minute full run that validated nothing about the change.

A project may now declare its own layout:

```json
{ "gate.source.exclude": [".deploy-*.sh", ".bmx-*.js", "scripts/ops/**"] }
```

Globs are project-relative and use the decision register's matcher (`*` does not
cross a directory, `**` does). An excluded path is still **touched** — it appears on
the run card and in the evidence trail — it simply does not set `sourceMutated`, so
it does not open a run and does not demand a suite run.

Two guards keep it a declaration rather than an escape hatch:

1. `.asf/config.json` is itself a source path, so the run that adds an exclusion still
   owes a suite run. It only helps the next run.
2. The run card names the exclusion every run, in a section the byte-ceiling
   fallbacks never drop. A silent exclusion is the failure mode this guard prevents.

`test/test-source-scope.mjs` (30 checks) pins the matcher, both guards, and the
negative cases — including that a `**` glob cannot reach a sibling checkout or a
`../` escape. `docs/source-scope.md` records the reasoning.




## [0.21.15] - 2026-11-30

A decision cited in an `edit` call was never credited.

### The citation was in the edit, and only the top level was scanned

`authoredText` read the agent's text from a fixed list of top-level fields
(`content`, `newText`, `text`, `summary`, …). The `edit` tool carries its text in
`edits[]`, so an agent that cited a decision in the text it was writing was never
credited — the gate then asked it to cite a decision it had just cited, which is an
unclosable gap of the same kind the decision gate exists to prevent.

`authoredText` now also scans `input.edits[]`, and drops empty fields instead of
joining them into a string of newlines (an empty call returned `"\n\n\n\n\n\n"`,
not `""`). Six checks in `test/test-decisions.mjs` section 3c pin both, including
that the text being *replaced* is not read as a citation.


A decision cited in an `edit` call was never credited.

## [0.21.14] — 2026-11-23

A ticket session could still stop the TUI to ask a question.

### The steer described a queue instead of naming the tool

When a run ended with tracked work open, the steer said "park it where a reviewer
sees it (the needs-input queue)". That is a description the agent has to interpret.
In a ticket session it has a tool and an item id, and naming them is the difference
between a steer it can follow and one it has to guess at — so the agent asked in the
CLI instead, which blocks the session on someone who is not watching it.

`danglingGaps` now takes the input channel and names the park tool and the item:
`call bmx_request_input on "BMX-42" — that moves it to the needs-input queue where
the PO answers it; a question typed in the CLI blocks the session on someone who is
not watching it`. Without a channel it falls back to the generic disposition, and a
conversation channel names no tool.

`evaluateRun` gained an optional `pi` and passes `channelFor(pi)`; `asf_run_complete`
threads its `pi` through the same way, so the refusal names the tool too.

### The skill says never to block the TUI

`skills/aia-asf/SKILL.md` gained a hard rule above Phase 0: asking is a last resort,
never a way to pause; do not end the turn with a question while open work remains you
could act on. The channel is decided by what the session has — a claimed work item
plus a registered park tool means park it, never type the question into the CLI. And
specifically: never stop with a plan half-executed and many points still open to ask
"shall I proceed?" — proceed.

### Tests

Seven checks in `test-gates.mjs` pin the named steer, the fallback, and that only the
park move changes. Two in `test-gate-liveness.mjs` pin that the settle caller passes
`channel` and `tracked` — the same class as the blocker-context check that caught
`impactStated`. Reverting either fix fails its checks.

## [0.21.13] — 2026-11-23

A file governed by three decisions was judged against one.

### `touchedGoverned` returned the first match per file

`accepted.find(...)` returns one decision. So when a file was governed by several —
`lib/extension/run.ts` by ADR-0004 and ADR-0005, `lib/extension/state.ts` by ADR-0001 and
ADR-0010 — the gate routed the first and silently dropped the rest. The completion gate
never asked for ADR-0005 or ADR-0010 on this repo, and would not have asked however many
times the run touched those files.

Found while closing a steer: after the 0.21.12 glob fix, the gate named ADR-0002 and I
checked which decisions the touched files actually govern. The answer was six; the gate
could see four.

A decision that is never routed is a decision that is never enforced. `touchedGoverned`
now returns every accepted decision that governs each file. Five checks in
`test/test-decisions.mjs`; reverting to `find` fails one.

## [0.21.12] — 2026-11-23

A decision that names a function was never enforced.

### `applies_to: path#symbol` matched nothing

A decision can scope itself to one function: `lib/extension/state.ts#archiveRun`. The
matcher compiled that glob literally, and a touched path is a FILE — so the `#symbol`
never matched and the decision was silently skipped. Three accepted decisions were inert
this way: ADR-0001 (`state.ts#archiveRun`, `session.ts#setPhase`), ADR-0005
(`run.ts#measureRoot`, `specs.ts#validateTrace`, and five more) and ADR-0010
(`state.ts#mergeMonotonic`, `state.ts#restoreFromMirror`).

The completion gate steered at the two decisions that happened to be plain file paths and
never mentioned the three that were scoped to a symbol — a gate that can never fire, which
is the same class as the `impactStated` flag that named an exit nothing implemented.

The symbol is documentation for the human; the file is what gets touched. `globToRe` now
strips `#…` before compiling, so a symbol-scoped decision routes to its file and keeps its
wildcards (`lib/gates/**#decideSettlement` still works). Four checks in
`test/test-decisions.mjs` pin it; reverting the strip fails two of them.

This makes the three decisions fire for the first time. A run that touches those files is
now steered to read them — which is what they were written to do.

## [0.21.11] — 2026-11-23

Six bugs found by reading the session traces of three projects built with ASF
(betamaxx, conversense, aia-asf): ~26,000 gate steers, of which 99.9% were one gap
and 73% of the rest were one rule. Both were unclosable.

### The completion gate's own verdict was rejected on every settle

`settle.ts` emitted a `gate-verdict` without `scanned`, and the validator requires
it. Every settle therefore wrote a rejected entry instead of a verdict — 11,052
rejections in one session. The gate's own verdict was the one piece of evidence the
ledger never held, and the rejection noise it produced is what makes a real rejected
entry impossible to see. Two emitters in `tool-result.ts` ignored the result the same
way; all three now inspect `.ok` and report a refusal.

### The subset gate named an exit that did not exist

`blockTestSubset` read `ctx.impactStated`, a flag declared in `gate-state.ts` and
**never assigned anywhere**. Its steer said "re-issue with the impact area stated" —
an instruction with no mechanism behind it — so the only real exit was the full
suite. 320 of the 440 steers in the corpus were that rule.

The exit is now something the agent can type: `ASF_IMPACT=<area>` as a command
prefix, or `# impact: <area>` as a comment. The steer names the syntax. The dead
flag is gone, and a test asserts no blocker reads a context field the caller never
sets.

### Commands are parsed, not matched as text

Every command-matching gate tested the raw string, so data was indistinguishable
from code. A `node -e` script whose source text contained the words "npx vitest run"
was steered as a test subset — it fired twice while the fix for it was being written
— and `git commit -m "git push"` was refused as a push without a green suite.

`lib/gates/shell-text.mjs` strips quoted strings, heredoc bodies and comments before
any gate looks, and keeps what a shell really runs: the argument of `sh -c`, parsed
recursively. The 0.21.10 heredoc fix was a special case of this.

### A narrated wait invented work that could never be closed

`bmx_set_status` with "waiting for the reviewer to reply" opened a tracked item
called `tool:bmx_set_status` — an id no claim/resolve/park call can ever name, so the
gap was unanswerable and the run could not close on it. A narrated wait is a
confession about work that is ALREADY open; with nothing open there is nothing to
wait on, and the narration is prose. It now annotates an open item and never creates
one.

### The ledger grew without bound on state

88,638 identical `gate-verdict` entries in one session, ~145,000 across three
projects, each scanned by `latest()` in turn. A verdict answers "what does this gate
say now", so the ones it replaces carry nothing the gate reads. `gate-verdict` is now
kept one per gate with a `fires` count; history kinds (suite runs, health runs,
baselines) are untouched.

### A steer that repeats is noise, not guidance

The 320 subset steers were 320 different commands, so the exact-text dedupe never
applied and the budget never existed. A steer-mode gate now speaks once per run; the
rest are recorded, not repeated. The completion gate still holds the floor.

### Dead flags removed

`gate-state.ts` exported `impactStated`, `reanchorsThisRun`, `dirtyCache` and
`lastSettleDecision`; nothing ever assigned them, and every reader used the `runtime`
copy. Two declarations of one piece of state is how a gate ends up reading a value
nobody writes.

### ASF passes its own health gate again

The new code tripped `complexity`, `maxLinesPerFunction` and `maxFileLines`. Fixed by
extracting what the functions were actually about: `decision-facts.ts`,
`measure-root.ts`, `state-history.ts`, `ledger-facts.mjs`, `ledger-render.mjs`,
`gaps.mjs`, plus `noteWait` and `replaceStateful`. Every file is now under 300 lines
and all function-level metrics are 0.

### Tests

Two new suites, both mutation-tested (each fix reverted → the suite fails):

- `test-shell-text.mjs` (29 checks) — the parser, the gates that must not fire on
  data, and the exit the steer names.
- `test-gate-liveness.mjs` (18 checks) — every ledger emitter validates, no blocker
  reads an unset context field, no exported flag is unassigned, verdicts collapse,
  and a narrated wait cannot invent work. Uses the TypeScript AST rather than
  regexes: a regex cannot tell a comment from code, a regex literal from a string, or
  a shorthand property from a missing one.

`test-active-process.mjs` asserted that 20 concurrent touches leave `c10..c19` in the
last-10 window. The 20 calls each await `loadState` before assigning a sequence, so
"the last 10" is a genuine race — the test failed roughly half the time against a
correct merge. It now asserts the real invariant (every touch recorded, exactly 10
kept); the deterministic stale-snapshot case stays in `test-two-writer.mjs`.

## [0.21.10] — 2026-11-23

A heredoc is not a write, and every measurement now says which tree it measured.

### A heredoc that only mentioned a source path counted as a source change

`bashWritesSource` matched ANY heredoc and then only needed a source-looking path
somewhere in the command. So `cat <<'EOF' ... see lib/foo.ts ... EOF` — a command
that reads nothing and writes nothing — set `sourceMutated` on the run, and the
completion gate then demanded tests for work that never happened. Observed live as a
spurious steer on a run whose only action was replying "ok".

A bare heredoc is stdin. Every real heredoc write is still caught by the construct
that actually writes: `cat > x.ts <<EOF` by redirect, `tee x.ts <<EOF` by tee,
`python3 - <<PY` by scripted edit's `needsWrite`. The detector now attributes the
write to that construct instead of to the heredoc.

### Evidence is scoped to the tree it measured

`coversProject` guarded suite and health evidence, but three kinds were unscoped, and
the ledger is one per process — so one checkout's evidence satisfied another's gate:

- **`baseline-run`** — the sharper one. It is what lets a red suite be reported as
  inherited debt instead of a regression, so a baseline from checkout A could excuse
  failures it never measured in checkout B.
- **`browser-verify` / `browser-na`** — `ledger.has("browser-verify")` asked only
  whether SOME entry existed, so a page verified in one checkout closed another's
  browser gap.
- **`clean-room`** — recorded and rendered but never judged, so a failed artifact
  install sat in the report as a line while the run could still close.

All three now record `root`, and the gate only counts an entry that covers the
project. An entry with no root is reported as unattributed rather than charged to the
run — a missing root cannot manufacture a gap the agent cannot answer.

## [0.21.9] — 2026-11-23

pi 1.6.0, and a lost update in the file-touch record.

### pi 1.6.0

The host pins move to 1.6.0. 1.6.0's breaking change is that extension components'
`render()` returns `readonly string[]` and `Container` caches its array while its
children are unchanged — ASF registers no TUI components, so nothing here was
affected. Verified against the real host: typecheck against 1.6.0 types, the full
suite, and a live `loadExtensions()` with zero errors.

### A stale save could erase the newer file touches

`filesTouched` is what tells the completion gate "source changed this run", and it
keeps the last 10 paths in touch order. The merge appended the incoming entries
after the on-disk ones, which assumed the incoming snapshot was always newer. Under
concurrency it is not: a snapshot loaded earlier can be written last, and it pushed
its own older entries into the last-10 window and evicted the newer ones.

Observed as an intermittent suite failure (`missing: c10.ts in 10`) that passed in
isolation and failed under load. The consequence is not cosmetic: if the gate loses
the touches, it reads "no source changed" and can close a run without the tests its
own edits required.

Each touch now records a monotonic sequence (`fileSeqs`/`touchSeq`), and the merge
keeps the genuinely newest 10 whatever order the writes arrive in. State written
before sequences existed still merges on its list order.

## [0.21.8] — 2026-11-18

The gate can now tell you *where* the code is unhealthy, and ASF's own code walks its
own rules.

### The report names the violating code

`✗ complexity 5` told the agent to "refactor the flagged code" while the report
flagged nothing. eslint returned `filePath` and `line` for every violation and the
gate threw them away. Offenders now reach the report (project-relative, capped at 5
per metric so a metric with 400 violations cannot print 400 lines), on the same
channel model findings already used:

```
✗ function  complexity  1  max cyclomatic complexity
      complexity at lib/code-health/report.mjs:9
```

### ASF's own code now passes every function-level metric

`sessionFacts` — the single function tripping complexity, cognitive complexity and
length at once — is split into `healthFacts`, `suiteFacts` and `browserFacts`.
`blockDecision` gives its two parks a `parked()` helper and its steer text a
`continuationText()`; `evaluateRow` gains `unevaluatedRow`/`rowDetails`; `asf_baseline`
loses its five-parameter signature and its duplicated measurement path.

The five reasons a metric never ran (disabled, wrong language, tool missing, threw,
rule unknown) are no longer collapsed into one `skipped` — collapsing them is how a
disabled gate once read as a pass.

`complexity`, `cognitiveComplexity`, `maxLinesPerFunction`, `maxDepth` and `maxParams`
all now report 0 on this repo. Remaining: 5 files over 300 lines.

## [0.21.7] - 2026-11-11

### Fixed — the health gate demanded a refactor and refused to say what
`countByRule` received eslint's `filePath` and `line` for every violation and reduced
them to a number. The report could say `complexity 2` and the completion gate could
demand "refactor the flagged code" while nothing anywhere named a file — a demand with
no object, which is the other half of the health loop: even an agent willing to fix the
code had no way to find it. Model findings already carried file:line for exactly this
reason (06b Rule 4); the eslint metrics were the exception that proved the rule.
Offenders now travel through the existing `row.details` channel, project-relative (an
absolute path is terminal noise, and a path with its leading slash chopped off reads as
relative while being nothing of the sort), capped at five per metric so 400 violations
cannot flood the report — while the count above them still tells the truth.

## [0.21.6] - 2026-11-11

### Fixed — a health verdict counted for a tree it never measured
The 0.21.5 fix covered suite runs; the health gate had the same bleed and the 2,349-steer
loop proved it. `runHealth` knew the root it measured and never returned it, so the
ledger entry could not say what it was about. A `pass` recorded against one checkout
closed another's health gap, and a `fail` produced by measuring `$HOME` blocked a run
for several hundred violations in code that run had never touched. `runHealth` returns
the root, `healthRunEntry` records it, and `sessionFacts` judges a verdict only when it
covers the project the run is about (parent and child count, a sibling does not) — and
when it does not, the gap says so and names both trees, rather than demanding the run
fix someone else's code. A refused root records the path it refused, so a refusal can
never read as a measurement. An unlabelled verdict is still never held against a run.

### Fixed — `.asf/` confirmed itself as a project
`isProjectRoot` accepted a bare `.asf/` as a marker, but ASF creates that directory
itself when it writes run state. Every directory ASF had ever run in — the user's home
included — was therefore a project, and the decision hint could offer to bootstrap a
register for a home directory full of unrelated checkouts. Only durable content counts
now: a register with records, a config, a plan, a baseline. A telemetry-only home does
not.

### Fixed — a suite that reported "0 failed" above a FAIL line
`test-measure-root.mjs` printed its tally mid-file, at a section boundary added after
it, so 25 later checks were excluded from the number a reviewer reads. The returned
verdict was always honest (a late failure exits 1, verified by mutation); the printed
one was not. The tally now prints once, at the end, and matches the PASS lines.

## [0.21.5] - 2026-11-11

### Fixed — one checkout's green suite closed another's gate
The evidence ledger is one per process, and a `suite-run` entry did not say where it
ran. A session that touched two projects could therefore satisfy one run's completion
gate with the other project's passing suite — verification that had nothing to do with
the code under review. The observer now records the directory the command ran in
(honouring `cd x && npm test`), `completeSuiteRun` carries it through the re-derive
step that previously dropped everything learned at call time, and `sessionFacts`
judges only runs that cover the project the run is about (a parent or child directory
counts; a sibling does not). An unlabelled entry is never held against a run, so a
missing label cannot manufacture a gap the agent cannot answer.

The carry-through hop was the near-miss: the first cut set `root` at observe time and
the ledger entry silently lacked it. `test-suite-root.mjs` drives the real
tool_call/tool_result handlers and fails 3 of 5 checks when that hop is removed.

## [0.21.4] - 2026-11-11

### Fixed — tracked work that could never be closed
`noteTrackedCall` identified an item by `itemId(input) || "tool:" + toolName`, so a
project whose tools name the item anything other than `ticket_id`/`id`/... opened a
claim under `tool:bmx_claim` while its resolve closed a key nobody had opened. The gap
stayed open no matter what the agent did — an unclosable gap, the exact defect class the
tracked-work gate exists to prevent, and now bounded only by the new steer budget. A
resolve/park with no readable id closes the open item it was plainly about, and
`gate.tracked.idKeys` lets a project name its own id field so its items stay separate.

A narrated wait had the same shape in miniature: with no readable id it opened an item
literally named `"null"`, which the agent can neither name nor resolve. It now uses the
claim's fallback key and is closeable by the real resolve action.

`MAX_STEERS`' comment still promised "no cap on warranted work, and a real gap is
re-raised forever" after 0.21.3 added one; a bound the code denies is how a fair
escalation reads as harassment, so it names the two bounds that actually exist
(`test-gates.mjs`, 133 checks).

## [0.21.3] - 2026-11-11

### Fixed — the block path had no bound, and a fail claimed the gap was closed
Two holes left under the anti-loop ladder:

**A run steered forever without ever repeating a gap.** The ladder counts per
fingerprint, and the fingerprint is the WHOLE missing set — with a dozen kinds of gap
the subsets run into the thousands, so a gap set that keeps changing never repeats and
never escalates. The 24-continuation cap guards the guidance path only; `handleBlock`
consulted nothing. `MAX_RUN_STEERS` (40) now bounds a run in total: past it the gate
escalates to a PO park that still names every unresolved gap — it never drops them, and
never silently lets the run settle.

**A failing health verdict announced itself as closing the gap.** `recordLine` said
"the completion gate's health gap is now closed" for every recorded verdict, including
`fail` — which the gate contradicts one line later. The line now depends on the verdict:
only a `pass` closes it; a `fail` says it does not and what has to happen next; a
`warn`-mode fail says reported-not-blocking while still refusing to call the code
healthy; `not-measured` says neither pass nor fail.

The continuation also stopped promising "no ceiling on warranted work" — true when it
was written, false once bounds existed, and a bound the text denies is how an agent
ends up believing it has been steered unfairly. It now names the escalation it actually
enforces (`test-gates.mjs`, `test-loop-exits.mjs`, `test-boundary-continuation.mjs`,
`test-health-record.mjs`, `test-active-process.mjs` — including the assertion that a
repeat park does not continue the run, which is what ends the loop).


## [0.21.2] - 2026-11-17

### Fixed — a run working under its session root measured the session root
`measureRootFor` only accepted a touched file's project if that project CONTAINED the
session root, so the ordinary shape — `pi` started in `$HOME`, work happening in a
checkout underneath it — could never answer with the checkout and answered with the
parent instead. Every gate then measured every project in the home directory at once.
The run's own `filesTouched` now decides: the nearest project below the session root is
the measured root. A touched path in an unrelated sibling still cannot drag the
measurement away, and with nothing touched the session root stands as before
(`test-measure-root.mjs`).

## [0.21.1] - 2026-11-11

### Fixed — the health gate measured the home directory, not the project
The 2,349-steer loop had a second cause underneath the missing ladder: its
`verdict: fail` was never about this package. `asf_health` reported max cyclomatic
complexity 714 and 300 model findings from `AiAWorkspace/betamaxx/...` — code under
`$HOME`, which is this session's workspace. `measureRoot()` derived the right root
from the run's state, but `measureRootSync()` answered `runtime.measureRoot ||
runRoot()`, so every sync caller (project config, `/asf inspect`) measured the session
workspace, and the async path had nothing to share its answer with. Now the async path
vouches for a root once and the sync readers use it; the answer is seeded at session
start; and `runHealth` refuses outright to measure a directory that is the user's home
or the parent of several checkouts — it returns NOT MEASURED with the reason, never a
wall of violations that the gated run cannot fix. A plain folder of sources is still
measurable: the refusal is for the shape that manufactured the uncloseable gate, not for
every directory without a manifest. `isProjectRoot`/`isMeasurableRoot` live in
`lib/project.mjs` so the card and the gate cannot disagree about what a project is
(`test-measure-root.mjs`, 30 checks).


## [0.21.0] - 2026-11-11

### Fixed — the completion gate could ask the same uncloseable question forever
A production run was steered at one gap **2,349 times**. The gate knew: `blockDecision`
computed `repeat = seenSteers.includes(fingerprint)` and used it only to change the
wording, then returned `block: true` with a fresh continuation every time. The one exit
that fitted — a park — was reachable only through four regexes matched against ASF's own
gap text, and the steer itself promised that nothing but an unobtainable action is ever
parked. The gate now counts each exact gap set (`state.steerCounts`, since `seenSteers`
is a set and cannot answer "how many times"), steers normally up to `REPEAT_LIMIT`, and
past it **parks for the PO** with "fix it in this run, waive it for this run, or open a
ticket". The ladder belongs to a run: `steerCounts` is cleared when a run opens, so a
fresh run is never parked by its predecessor's history.
`test-loop-exits.mjs` (39 checks) pins the ladder, and `test-active-process.mjs` now
asserts the new contract end-to-end: steer while the agent can act, park when the same
ask stops producing work, stay quiet behind the park.

### Fixed — the code health gate measured files the project had excluded
`ignorePatterns` was matched with `ignorePatterns.some((p) => p.includes(name))`, so
`public/**` and `**/*.min.js` excluded nothing at all, and several call sites passed
`null` anyway: eslint ran with ASF's own `--no-config-lookup --config`, jscpd with a
hardcoded `--ignore`, depcruise with ASF's own config. A 248 KB minified vendor bundle
was measured as first-party source and produced 148 of 158 `maxParams` violations — an
unfixable verdict wearing a real number. Ignore patterns are now real globs
(`lib/code-health/glob.mjs`, `.gitignore`-like: basename patterns match at any depth,
`**` spans segments, `!` un-ignores, last match wins), defaults exclude minified,
bundled, generated and dotfiles, and every spawner receives the project's list.
Exclusions are counted and reported rather than silent.

### Fixed — a gate that measured nothing was a pass
`enabled: false` returned `healthy: true`, and a run where no metric could run was
healthy too, so a project with no toolchain recorded a nine-metric audit. A gate that
did not run is now `not-measured`: never a pass, never a tick on the board, never a
blocker — it is reported as unverified with the reason. `gate.mode: "warn"` is honoured
the same way: a recorded `fail` under warn is reported, not blocked, and the report
still says the code is **NOT healthy**.

### Fixed — a suite that was already red demanded this run fix it
The only question asked was "did the full suite exit 0 this session", so on a legacy
project the gap closed only by fixing someone else's failures or claiming a green that
never happened. Red is now split into *inherited* and *caused*, measured against a
baseline ASF recorded itself: `failuresInheritedFromBaseline` accepts inheritance only
when every failing test in the last full run was already failing at the base commit,
and answers no — with the reason — when the names could not be read. The gate judges the
**last** full run, not "did any full run ever pass", so a session that finished red is
judged red. `asf_baseline` is the new producer: it runs the suite at `HEAD` in a
throwaway detached worktree (never `git stash`, never `git checkout` — one of those has
already destroyed uncommitted work here), and refuses a non-repo, a lint, a subset and a
failed spawn. `test-baseline-tool.mjs` (14 checks) covers it.

### Fixed — runner and scope recognition
`parseFailing` reads the failing test names from pytest, jest, vitest, mocha and
`node --test`, through ANSI colour, and keeps file-level `FAIL` lines only when no
runner named a test — an extra name would make an inherited failure look new. A runner
given a path is a subset (`pytest tests/a.py`, `bash test/test-gates.mjs`,
`node --test test/`), where only `python tests/x.py` was caught before, and
`run-all-tests.sh` is recognised as a suite at all. A subset baseline cannot license
leaving the rest of the suite red.

### Fixed — the register hint described a directory that is not a project
The run card's "(no decision register yet …)" line was computed from the session
workspace when nothing had been touched yet, so a session started in `$HOME` was told to
bootstrap a register for a directory that is not a project. The hint now appears only
where there is a project to have one for.

### Fixed — an orphaned health suite
`test-code-health.mjs` was never in `test/run-all.sh`, and its `fakeExec` identified
tools by `args` while the implementation passes the resolved bin path as `cmd`, so every
eslint metric was an `error` row. It is registered (93 checks) and identifies tools by
`cmd`; its fixtures honour `ASF_STATE_ROOT` so they no longer write into the developer's
real spec memory.


## [0.20.5] - 2026-11-11

### Fixed — a scratch write offered a decision register for the wrong directory
The backfill offer says "this project has no decision register, and this run is changing
code in it". It fired after a write to a scratch file under `/tmp` from a session whose
workspace is a non-repo home directory: the file belonged to no project, the root fell
back to the session workspace, and the agent was told to "adopt" five ADRs from an
unrelated checkout that happened to live under `$HOME`. The offer now requires the
written file to live inside the project it describes, and a write outside it no longer
spends the run's one offer — a real source write later in the run still gets it.
`test-backfill.mjs` gains both checks (65/65); removing the guard, or moving it after the
offer is spent, each fails one.

## [0.20.4] - 2026-11-11

### Fixed — project artifacts resolved against the session workspace, not the project
A completion gate that cannot be satisfied is the worst kind of gate, and this one was
unreachable: `validateTrace` resolved a spec's `testFile` against `runRoot()` — the
directory pi happened to start in — so any session opened above the code it was changing
looked for `<parent>/test/x.mjs`, never found it, and answered "spec(s) marked met this
run without a trace" forever, however complete the trace was. The agent kept adding the
trace; the gate kept refusing it. That was one symptom of a family, and the family is
fixed here: the project's own `.asf/config.json`, Gate 5's `PLAN.md` and the config
screen all read the session workspace too, so a session started in a parent checkout read
the wrong config and refused a plan that existed. All of them now resolve through
`measureRoot()`/`measureRootSync()` (ADR-0005, rewritten to state the rule for the whole
family); run state deliberately stays at `runRoot()`.

The reason this shipped at all is that the trace check had no test. `test-trace-gate.mjs`
(15 checks) now drives the gate through real run state and makes the wrong-root case a
first-class check rather than an afterthought, and `test-measure-root.mjs` gained the
config, plan and config-screen consumers. Six mutations caught, including pinning
`measureRootSync()` back to the session root and putting Gate 5 back on `runRoot()`.

### Fixed — the spec store is redirected with everything else
`specTaskFileFor` now honours `ASF_STATE_ROOT`. It had no override, so the only way to
test the trace gate was to write specs into the developer's real `~/.pi` spec memory —
which is what the suite had been doing, in direct violation of ADR-0002. The fixture now
comes from ASF's own locator and a check asserts it cannot land under `~/.pi`.

## [0.20.3] - 2026-11-11

### Fixed — an open run could be erased by a session that never had it
The 0.20.2 fix made a close survive a stale writer. The opposite direction was still open,
and it is the half that loses work: a session that loaded the state file *before* a run
existed holds no `current`, and its next save wrote that emptiness over the open run for
everybody else. Only the in-process mirror in the session that opened the run could put it
back — so a run survived exactly as long as the session that started it, and a project
left with an open run in one process and none on disk. `mergeMonotonic` now treats
openness as monotonic too: a writer may clear `current` by closing a run (the tombstone),
never by having never known about it. `/asf abort`, the settle gate and `asf_run_complete`
all close through `archiveRun`, so a deliberate close still clears.

`mergeMonotonic` had reached cyclomatic complexity 25 while acquiring these rules; the
monotonic decisions and the gate's field merge are now named helpers (`resolveCurrent`,
`mergeRunFields`) rather than one long function, and the health gate is back to 0 violations.

## [0.20.2] - 2026-11-11

### Fixed — a closed run could be opened again
Two sessions on one project key left the same run archived to `history` twice and still
present in `current`: the run had been settled, resurrected, and settled again, so the
work that followed was judged against a run the completion gate had already closed. A
close is now a monotonic fact. `archiveRun` tombstones the closed `runId`; `mergeMonotonic`
refuses to write a tombstoned run back as `current`, instead of returning the incoming
copy wholesale whenever one side had no run; and `restoreFromMirror` restores a run only
when nothing recorded its close — which is what separates state that vanished outside ASF
(from the mirror's protection) from a run the gate just settled (which stays closed).
The tombstone list is bounded on both the write and the merge path.

The mirror's original job is untouched: a run deleted outside ASF is still restored, with
the disappearance recorded and the steer that says so — there is simply no tombstone for
it. Two new suites make the interleaving a test rather than an incident report.

## [0.20.1] - 2026-11-11

### Fixed — one run could be archived to history twice
Two sessions writing one project's state produced the same finished run twice in
`history`, minutes apart, and nothing in an entry said which run it belonged to — so the
record no longer guaranteed what it exists to guarantee, that the next run is judged
separately. Two causes, both fixed: `mergeMonotonic` merged `current` monotonically but
took `history` wholesale from whichever side wrote last, and the history append had no
notion of run identity. Run history is now written only through `archiveRun`, which keys
each entry by `runId` (falling back to its start for older records), refuses a second
entry for the same run, and reports `duplicate` in the `run-close` evidence so the
condition is visible rather than merely survivable. A merge now unions both sides by run
identity, oldest-first, so neither writer can erase or repeat the other's.

`/asf phase none` was also pushing its own history entry with a different shape and no
`runId`, which made ADR-0001's claim that `closeRun` is the only history writer false in
the code. It now goes through the same single writer and records `by: "phase-none"`, so a
close outside the settle gate is attributable.

## [0.20.0] - 2026-11-10

### Changed — the always-read budget is now the model's context window, not a byte ceiling
The always-read skill set was held to fixed byte ceilings. A byte ceiling can only ever be
met by splitting a rule in half, which weakens the rule to satisfy a number nobody chose,
so the budget is now a share of the model's context window: `session_start` reads
`ctx.getModel().contextWindow`, and an over-share set produces one non-blocking notice
naming the files and the tokens, never a refusal to load them. A model with no usable
context window is judged against the smallest supported window, so an unknown model makes
the check stricter, never switches it off. Token estimates round up — an estimate must not
flatter the set it is measuring.

### Fixed — a failing health verdict can no longer satisfy the gate
A recorded `verdict: "fail"` was accepted as "the health gate ran", so a run could settle
with measured violations on the record. A failing verdict now raises a gap at every scale
and the latest verdict rules, so a later passing run closes it; `warn` is not treated as a
violation. Direct `node test/x.mjs` invocations are recognised as a subset test run —
previously only scripted runners counted, so running one test file by hand looked like
running nothing.

### Added — `asf_decisions action=bootstrap`, and the register follows the code
A project with code and no decision register now gets one bounded, once-per-run offer with
concrete candidates (foreign ADRs, configs, CI, dependencies, plan docs, commits that
changed course) and a ceiling on how many records to write. **ASF never writes a recovered
record itself** — it can prove what exists, not why, and a register of invented rationale
is worse than none. A record with `origin: backfill` is accepted only when it cites
`source: [path or commit]`; without provenance it is demoted to `proposed` and flagged.
The offer is guidance, not a gap: it never says stop and cannot make a run never close.
Register lookup now resolves to the project the changed code lives in (card, settle and
observer), so a session opened in a parent repo is judged against the decisions that
govern the files it touched.

### Fixed — lifecycle events are no longer written as rejected evidence
`run-open`, `steer`, `park` and the rest are transcript history, but they were passed
through the ledger validator, came back `unknown entry kind`, and were written up as
`asf-evidence-rejected` — a fake failure on every event, which is exactly the noise that
makes a real rejection impossible to see. The kind now decides the channel, and a kind in
neither vocabulary is still reported as the bug it is. `test-evidence-kinds.mjs` asserts
both directions: every kind the gates demand has a producer, and every kind ASF emits is
accepted somewhere.

### Fixed — review that cannot say what it checked is not a review
A reviewer returning zero findings with no stated scope was counted as a clean review. It
is now recorded `not run`: agreement you cannot audit is not evidence of anything, and
"the reviewers found nothing" was reachable by a reviewer that read nothing.

### Fixed — a release is not done until the copy pi loads matches the registry
`~/.pi/agent/settings.json` pins the extension package by exact version, and a stale pin
reinstalls an old version over the one you just verified. The local install gate now checks
that pin and repairs it structurally, preserving every other setting and never inventing a
package entry pi was never asked to load.

### Documentation
The M2 planted-assumption experiment is recorded in `docs/experiments/` (2 of 3 reviewers
found the unstated single-writer assumption; the run that failed to engage the artifact is
recorded too). The adoption plan's test attributions are corrected — several named
assertions in files that do not contain them, which is the stale-claim failure the plan
itself warns about.

## [0.19.0] - 2026-11-10

### Added — a required question goes where the answer actually lives

PO policy: a long loop runs until the work is resolved, and stops for input only when
ASF genuinely cannot supply it — and when it does stop, the ask is *context aware*. The
completion gate's park and the third identical refusal previously said "ask the PO
through the project's input channel", which in a live ticket session means a question
in a CLI nobody is watching while the ticket system has a needs-input queue built for
exactly that. `lib/gates/input-channel.mjs` now resolves the channel from what the
session actually has — the items it claimed (the tracked-work observer already knows)
and the tools the host reports via `getAllTools()` — and both park sites render their
message through it. With a work item claimed and a park tool registered the agent is
told to call *that* tool on *that* item and keep going; with no such channel it is
told to ask once in the conversation and keep going. Nothing is hard-coded to
Betamaxx: the park tool is found with the same `gate.tracked.park` matcher tracked work
already uses, so a Linear or Jira project is routed by its own tool, and a missing
integration says so instead of naming a tool that is not installed. A tool that parks
for a verdict (`flag_review`) is never the ask channel — routing a question through it
would tell the PO the work is invalid when it is merely blocked.

Also fixed, found while wiring it: `bmx_flag_review` was missing from the park matcher,
so an agent that legitimately flagged a ticket ("this claim is not a real issue") was
still counted as having work dangling and was steered to park it — a false alarm on a
disposition it had already taken, and the one steer no amount of extra work satisfies.

### Added — a release must prove the copy that runs is the copy it published

`scripts/install-local.mjs`, run as the last gate of `npm run release`: it installs the
just-published version into the live pi extension directory and compares the installed
tree against the registry tarball file-by-file by sha256.

This gap cost a whole release cycle. 0.18.0 passed typecheck, the full suite, the
"publish landed" poll and the published-artifact load test — and this machine kept
running 0.17.13, because `~/.pi/agent/npm/package.json` pinned `^0.17.13` and a caret
on a `0.x` version does not span a minor. Every gate read the registry or the working
tree; none read the copy pi actually loads, so fixes believed installed and verified
were not installed at all. Version equality alone would still pass a hand-patched or
partially installed copy, which is why the check compares bytes.

## [0.18.0] - 2026-11-10

### Added — a run can be completed, and tests can no longer corrupt one

Two defects from the same blind spot: ASF tracked runs but had no honest way to finish
one, and nothing stopped a test suite from writing into the run state a real user reads.

**`asf_run_complete`.** A run used to close only when the completion gate happened to
pass at settle time, or when a human typed `/asf abort`. There was no action the agent
could take, so a run that had genuinely finished stayed open and swallowed the next
piece of work. This project carried a single run opened three days earlier that had
absorbed several releases and unrelated changes in its `filesTouched` — the gate was
judging today's work against Monday's evidence, so nothing settled and the loop never
closed. The user's instruction was to "properly complete and mark as completed every
run, so you judge the next run separately again".

- The tool asks the **same question the gate asks**: `evaluateRun()` is now the single
  judge, called by both `judgeAndSettle` and the tool. Two implementations of "is this
  run done" drift, and the drift reads as a run the agent closed that the gate still
  counts as open.
- It **fails closed**. An unfinished run is refused with its gaps listed and stays open
  with its evidence. A tool that closed runs on request would be an exit around the
  completion gate, which is worse than the bug it fixes.
- `closeRun()` is the only writer of run history and the only clearer of `current`, and
  it records `by` — `auto` from the gate, `asf_run_complete` from the agent — so a close
  that happened outside the gate is visible in evidence.

### Changed — the decision register follows the code

`asf_decisions` wrote to the session workspace. Working in a repository opened from a
parent directory (a home directory that is itself a checkout is the common case) put the
ADRs one level above the project they describe, where nothing would ever read them. The
register is durable knowledge *about* the code, so it now resolves through `measureRoot()`
like every other measurement. `currentRegister()` was deleted: it announced itself as
"exposed for the handlers" and had no callers.

### Fixed — a test suite could not touch a live run

A suite that forgot to `chdir` wrote into the developer's real run state: `/etc/passwd`
and a scratch path appeared in the live run's `filesTouched`, and the reviewer saw them
in the run card. State is the one thing a test corrupts with no visible failure — the
assertion passes and the user's screen is wrong.

- `homeStateDir()` honours `ASF_STATE_ROOT`, and `test/harness.mjs` sets it to a fresh
  temp directory before the extension loads. The whole suite is now provably inert
  against real state, verified by diffing the state tree across a full `run-all`.
- `test-decisions.mjs` pins **both** behaviours — the real `.asf/state/<key>` layout when
  unset, the override when set — so the isolation cannot silently defeat the assertion
  it was added next to.

`scripts/verify-published.mjs` also states its own boundary: `scripts/` does not ship, so
a user cannot run it, which is fine only because every assertion it makes delegates to
shipped code (`lib/gates/evidence-coverage.mjs`, the same module behind
`asf_evidence_check`). A check added there that cannot be reproduced from an install is a
check only a releaser can run.

## [0.17.13] - 2026-11-10

### Changed — no scale means small (PO policy)

PO decision: "If no scale, assume small." `currentScale()` used to judge a run with no
recorded scale as **standard**, unless an earlier `/asf small` in the same process had
flipped a global flag. That meant two things. First, the same unscaled run got a
different verdict depending on what a previous run had done. Second, the run card
printed the raw field ("unset", or "small") while the gate demanded standard's
`/asf health` and full suite. The stuck sessions this produced were unreadable from the
card alone.

- `currentScale()` now returns small for an unset scale. Explicit `large` still judges
  major and explicit `standard` still judges standard, so the change cannot widen.
- The default in `sessionFacts` and `decideSettlement` is small too, so a caller that
  forgets to pass a scale gets the floor rather than a ceremony nobody chose. The floor
  itself still holds: changed source still needs a real test run.
- The run card, `/asf status` and `/asf verify` print the scale the gate judges by.
  Unset reads "unset — judged small", never a bare "unset".
- `runtime.lastScaleWasSmall` and `markSmallScale()` are deleted. With small as the
  default the flag decided nothing, and a field that reads as load-bearing but is not
  is how this disagreement started.

The reachable scale-less path is pinned: `/asf verify` calls `setPhase` without a scale,
and `setPhase` only writes the field when given one. `test/test-scale-policy.mjs` covers
that path end to end, along with the judged scale, settlement and the card. Five
mutations, one per layer, are each caught.

## [0.17.12] - 2026-11-10

### Fixed — the health gate measured the wrong project

`runRoot()` is the git root of the session's cwd. That is right for where run state
lives and wrong for what to measure, and a session launched from a home directory that
is itself a git repo (common: `pi` started from $HOME with checkouts underneath) had
every health gate measure the parent. It did: `asf_health` reported 363 model findings
from an unrelated project checked out under $HOME, and eslint, madge and jscpd each
timed out at 120s scanning a tree nobody was working in — a verdict of NOT healthy on a
repository that is, in fact, healthy.

A gate that measures the wrong directory is worse than no gate: it blocks on findings
in code the run must not touch, or waves through the one project that is actually
unhealthy. `measureRoot()` now answers from what the run already knows — the git root of
the most recently touched file — and is used by the three paths that measure
(`asf_health`, `/asf health`, `/asf verify` Gate 8). It is deliberately **not** used to
locate state: a root that moved mid-run would orphan the run's own ledger, so
`runRoot()` still follows the session for that.

A touched path outside the workspace (a scratch dir, an unrelated checkout) does not
move the measurement either — the session root is the safe answer. `test/test-measure-root.mjs`
pins both on throwaway repos rather than this machine's $HOME, and both guards are
mutation-caught.

## [0.17.11] - 2026-11-10

### Added — the coverage invariant is checkable from the installed package

`test/test-evidence-kinds.mjs` asserts that every evidence kind a gate requires has a
producer, but `test/` is not shipped — so a broken or half-updated install reproduced
the one bug that suite exists to catch, and the session inside it had no way to find
out. It could only be steered, at the same gap, forever. Three callers now ask the one
question, against one definition in `lib/gates/evidence-coverage.mjs`:

- `asf_evidence_check {kind?}` — the agent's own check. An unproducible **required**
  kind is reported as a broken install rather than as work to keep attempting, because
  no amount of effort records evidence nothing in the package can write.
- `scripts/verify-published.mjs` — a fourth release section, run against the copy npm
  just installed. A tarball missing a producer now fails the release instead of
  shipping the loop to every user while the repository stayed green. A section that
  throws is a failed check, never a silent pass.
- `test/test-evidence-kinds.mjs` — asserts the answer, and asserts the shipped module
  derives the same required set an independent derivation in the test does.

### Fixed — the coverage checker could not say "no"

Writing the negatives proved it: five mutations of the new module initially passed the
suite, because every assertion asked only whether a producer was **found**. A checker
whose regex matches everything, or that counts the ledger as the producer of its own
kinds, is invisible to a suite like that — and `requiredOrphans: []` was invisible too.
It is now tested against fixture packages where the answer is known to be no: a kind
nothing writes, and a kind only the ledger mentions. The tool's two paths no session
hits on a good day (broken install, check that threw) were untested for the same reason
and are now driven directly.

### Changed — the code-health config lives under `.asf/`

`.asf/code-health.json` is now read first, with the root `.asf-code-health.json` still
honoured so a project configured before the move does not wake up on defaults after an
upgrade. This was the last ASF-authored file still written to the project root, and
"everything ASF authors lives under `.asf/`" is one decision with one table of names:
the path now comes from `FILES` in `lib/home.mjs` rather than a literal in the reader,
which is how a file ends up written in one place and read from another.

### Fixed — the shipped CHANGELOG said nothing

The 0.17.10 section was the release script's untouched placeholder, twice over: an
empty `### Added` above a second heading for the same version. `CHANGELOG.md` ships in
the tarball, so that is what a user reads. `test/test-antipatterns.mjs` now asserts the
shipped version has a section, that it is not the placeholder, that it has real prose,
and that no version is listed twice — making "Vague commits or CHANGELOG placeholders"
an enforced anti-pattern rather than a listed one.

Also: `test/harness.mjs` passes a jiti loader to suites, since a `.mjs` suite cannot
import ASF's own `.ts` modules and each suite spinning up its own loader is how two
different loaders start disagreeing; `lib/code-health/tools.d.mts` added (an imported
`.mjs` used from `.ts` needs a declaration or typecheck fails).

## [0.17.10] - 2026-11-10

### Added — the browser evidence the completion gate demands can now be produced

The gate required browser verification whenever a UI file was touched (in two places:
the ledger's completeness check and the delivery report), but the only registered
tools were `asf_health` and `asf_decisions`. Any session that edited a tsx/html/css
file was steered at a gap it had no hands for — the health loop, one layer down. Two
agent-callable tools now close it, mirroring `asf_health`:

- `asf_browser_verify {page, action, assertion}` — **refused** unless the session
  actually drove a browser. ASF sees every `tool_call`, so a verification with no
  browser in the room is a claim about a page nobody opened; `browser_diagnose` and
  `browser_logs` do not count, because they report on the daemon, not on the surface.
  All three fields are required: that is the minimum a reviewer can go and repeat.
- `asf_browser_na {reason}` — **refused** when the reason is a placeholder (`n/a`,
  `none`, `not applicable`, one word). A structured n/a is worth having only if a
  reviewer can disagree with it; otherwise it is an exit around the gate.

Recorded, not claimed: a tool that accepted "I verified it" would make the gate
decorative, and a decorative gate reads as coverage. The rules live in
`lib/gates/browser-evidence.mjs` (pure, testable without a browser) with a thin
extension adapter, mirroring the `measure.mjs` / `health-record.ts` split.

### Fixed — five ledger kinds had no producer

`browser-verify`, `browser-na`, `clean-room`, `spec-transition` and `perf-scenario`
could be validated and rendered but never written. Now:

- `spec-transition` is **observed** from the real `update_spec_status` call, so the
  delivery report renders actual transitions without anyone remembering to record them;
- `clean-room` is observed from the release pipeline (`npm run release` /
  `verify-published.mjs`) together with its exit code — the definition-of-done line
  about the shipped artifact no longer promises evidence nothing can produce;
- `perf-scenario` is **dropped**: no producer, no requirement, five mandatory fields
  nobody could fill.

### Added — the runner can no longer read a suite as green when it never checked

`test/harness.mjs` honoured only `export async function run()` returning false. A
suite exposing its verdict as the module's default export was ignored entirely —
which is how a new suite reported "51 passed" while enforcing nothing. The runner now
reads `run()`, a boolean default, or a boolean `ok`; a suite claiming `selfReports`
must contain a real failure channel (`process.exit(1)` or `node:test`) or it warns;
and a suite with none of these is named instead of passing silently. The whole class
is pinned by `test/test-evidence-kinds.mjs`: every ledger kind must have a producer in
the shipped package, and no kind a gate *requires* may be an orphan.

Also: `tool-call.ts` passed the 300-line ceiling and its work observers moved to
`lib/extension/handlers/observe-work.ts`, with pi's `Input`/`Event` shapes declared
once in `observed.ts` instead of three times; `String(undefined)` → `?? ""` in the
evidence builders (the literal "undefined" reads like a value and passes a presence
check); and a redundant guard in `placeholderReason` was deleted because no mutation
of it failed a test — a guard that cannot be failed is decoration, not protection.

## [0.17.9] - 2026-11-10

### Fixed — the health verdict now reports what it measured, not what it planned

`asf_health` recorded `scanned` as `rows.length`, and `rows` contains every metric
the gate **planned** — including the ones that never ran because a tool was not
installed. Three things followed, all reported from the same observation:

- the ledger's `scanned 0` rule ("examined nothing, not a pass") was unreachable
  while any metric was planned, so a run that measured nothing was recorded as a
  nine-metric audit;
- the tool's own summary line contradicted the report printed directly above it —
  `NOT healthy — 8 metric(s) skipped` followed by `9 metric(s) measured`;
- the honest number already existed and was thrown away: `verdict()` returns
  `ran`, counting pass+fail and deliberately **excluding** error rows, but
  `runHealth()` never returned it.

`runHealth()` now returns `ran` and `skipped`, and the recorded count comes from
them. Counting `status !== "skipped"` was the tempting fix and is wrong: it counts
errored rows as measured, which puts the report, the ledger and the summary line
back out of agreement — the exact disagreement being fixed. A metric that does not
apply (no persistence in the project) is neither ran nor skipped.

### Changed — every path that produces a health verdict records it

`/asf health` and the Gate 8 section of `/asf verify` printed the measurement and
left no trace, so a human could run the command, read HEALTHY, and leave the
completion gate's health gap open. Recording was the `asf_health` tool's private
privilege; it is now shared, with `by:` saying who produced the verdict
(`tool` / `command` / `verify`). The counting rules and the summary wording moved
to `lib/code-health/measure.mjs` — pure, dependency-free, and tested without a
harness — so the three callers cannot drift into contradicting each other again.

A verdict over zero metrics says so out loud: *"Nothing was actually measured — a
verdict over zero metrics is not a pass, and installing the missing tools is what
closes this properly."*


## [0.17.8] - 2026-11-09

### Added — the tracked-work vocabulary is the project's to widen

`gate.tracked.claim` / `.resolve` / `.park` / `.wait` in `.asf/config.json` add patterns
(string or array) to the built-in matcher set. They **widen, never replace**: a project
that typos `claim` would otherwise stop tracking its own claims, and a floor that a
stray character in a config file can switch off is not a floor. Non-string entries are
ignored rather than compiled in.

`lib/gates/tracked.mjs` now says plainly what it is — **a tripwire over tool names and
the agent's own prose, not an authority over ticket state**. It cannot see a tracker's
database and its vocabulary is a small illustrative set; a tool named `grabWorkItem` is
invisible until the project says so. The asymmetry is deliberate: a miss costs a run
that settles early, a false alarm costs one steer.

### Fixed — a matcher that matched everything

`matchersFromConfig()` built the wait matcher as `alternatives + "|" + extras` even when
`extras` was empty, leaving a trailing `|`. An empty alternative matches the empty
string, so **every progress message in every project would have been read as a
confessed wait** — a gate that trips on everything is as useless as one that trips on
nothing, and much harder to notice. Every union is now guarded by a length check, and a
test pins that no matcher matches `""`, `"anything at all"`, or a config entry of
`""`/`undefined`/`null`. Caught by the suite that checks a benign progress message is
not a wait, and mutation-verified: restoring the dangling `|` fails two checks.

## [0.17.7] - 2026-11-09

### Fixed — "waiting" is now illegal as a disposition

An agent working a claimed ticket ended its run with this on the reviewer's card:
*"Left In Progress at testing — deliberately not resolved, because the user-visible
outcome still isn't confirmed, and not parked, since you told me not to ask you for
anything."* Nothing blocked it. The run closed and the work stopped. That is a stop
wearing a status report, and it is the failure this whole process exists to prevent.

The agent did not misbehave; it had no legal state to stand in. The stop policy names
four things that may halt a run — plan approval, an irreversible action with no safe
path, an unobtainable credential, a deliverable-shaping either/or — and **"the other
side has not replied" is none of them**. A contract that forbids stopping without
naming what to do instead does not produce persistence, it produces paragraphs. And
the agent had correctly noticed that parking *looks like* asking, so a "don't ask me"
directive seemed to forbid the one move that was legal.

- **New gate: `lib/gates/tracked.mjs`.** Claims, resolutions and parks are read off the
  tool *name* (`bmx_claim`, `submit_resolution`, `request_input`, …) — never off shell
  text, because `git commit` is not a claim. A claimed item with no disposition is a
  gap that keeps the run open, and the agent's own progress text is read for the
  confession ("deliberately not resolved", "not parked", "waiting for their reply",
  "it flips the moment…"), which raises it on the spot.
- **The three dispositions, all of which the agent can take itself**: park it where a
  reviewer sees it (parking is a *marker*, not a question, so "don't ask me" never
  forbids it); take the next action you control; or, if you are genuinely waiting on
  someone else, make the wait end in one step — the test that will confirm the outcome,
  the draft mail — and keep going. The gap text offers all three.
- The gap is worded so it cannot route itself into the report: it names no slash
  command and never says "ask the PO", because a gap that reads like a human action is
  filtered out by `splitGaps` and would make the guard decorative. Pinned by a test.
- **Contract text now lives where the agent reads it.** The no-stops policy existed only
  in a source docstring; `06i-completeness.md` (always-read) now carries the rule and the
  DoD has a line for it, with the case study in `06f-stability.md` §6. The always-read
  load stayed inside its budget (75,953 / 76,000) — detail moved out to 06f rather than
  the budget being raised.

### Fixed — declaration files that lie about their module

`lib/gates/blockers.d.mts` still declared `RULE_TEXT` / `refusalStage` /
`__resetRefusals` after they moved to `refusals.mjs` (0.17.5); `lib/gates/settle.d.mts`
still declared `MAX_IDENTICAL_STEERS` after the cap was deleted; `lib/activation.d.mts`
still declared `SOURCE_EXTENSIONS` after it was removed. A `.ts` importing any of those
typechecks clean and gets `undefined` at runtime — the compiler is the tool that is
wrong. New suite **`test/test-declarations.mjs`** loads every `.mjs` beside each `.d.mts`
and fails on any declared export the module does not have. It found the third case on
its first run.

### Fixed — the test runner could not fail

`test/harness.mjs` carried `const ok = globalThis.__tools = tools` where it meant to
capture the suite's verdict: `ok` was the tools array — always truthy — and the return
value of `run()` was discarded. A suite reporting failure by returning false printed its
FAILs and was still counted green, which is precisely the bug the comment above it
claimed was fixed. The verdict is now captured, and the new declarations suite depends
on it.

### Also

- `06i-completeness.md` still described the old steering rule ("a gap is steered once,
  never twice") after 0.16.0 removed the cap.

## [0.17.6] - 2026-11-09

### Fixed — a gate that crashes is not a gate that passed

Both tool handlers were fenced with `catch { return undefined }`, which had two consequences of
exactly the kind ASF bans:

- A failure inside the **suite recorder** lost the run silently, after which the publish and
  completion floors demanded a run that could never register — an unclosable gap with no visible
  cause.
- Because pi's own semantics for a crashing `tool_call` handler are *block*, returning "allow"
  overrode them: anything that made the earlier code throw — a config read, the activation
  observer — disabled the **irreversibility floor** for that call.

Now:

- `reportGateError(gate, e)` records a `gate-error` ledger entry and tells the agent once, as a
  steer: *"That is not a pass — the check failed to execute."* Guidance, never a stop.
- When the gate dies **before** the blockers ran, `failSafeBlock(input)` re-runs just the rules
  whose `failSafe` is `block`, from the raw tool input alone, with no context to fail on. A secret
  in a tracked file is still refused when the gate itself is broken; ordinary work is never
  stopped by an internal error.
- A fail-safe rule that *itself* throws refuses ("could not run") rather than reporting nothing
  found.

Three assertions pin this, each mutation-tested: removing the report, the fail-closed call, or the
crash-refusal each fails a test.

- `lib/gates/blockers.d.mts` still declared `RULE_TEXT`, `refusalStage` and `__resetRefusals` after
  they moved to `lib/gates/refusals.mjs` in 0.17.5 — a `.ts` could import them, typecheck, and get
  `undefined` at runtime. The declarations now match the modules.

### Removed

- Dead export `SOURCE_EXTENSIONS` from `lib/activation.mjs` (no importer).

### Documented

- **The loaded copy is not the shipped copy** (07-release.md step 7 + hygiene rule): `pi` loads
  extensions once at process start, so a session open across a release keeps enforcing the previous
  version and quoting text that no longer exists in the source. Confirm which build is loaded — a
  string unique to the new release, and the process start time — before concluding a released gate
  is broken. That is the difference between "the fix did not work" and "the fix is not running", and
  it cost hours chasing a phantom bug in 0.17.5.
- `06i-completeness.md` pointed its drift example at `lib/gates/ledger.mjs` / `deriveSuiteRun()`;
  those moved to `lib/gates/suite-runs.mjs` in 0.17.5, and the doc — which is about not trusting
  stale references — was itself stale.

## [0.17.5] - 2026-11-08

### Fixed — the publish floor could be satisfied by a green that proved nothing

`push-without-recorded-green` asked for "a recorded full-suite green run in this
session" and accepted **any** green: a run from before the last edit, or a green
from earlier in the session that a red had since overtaken. It also disagreed
with the completion floor, which already required a passing run *started after
the last source change* — so the two ASF floors had different ideas about what
"green" means, and the weaker one guarded the only irreversible action.

The floor is now the same rule in both places: the **last** full run, green, and
started after the last source mutation. Passive mode keeps it — "no steering"
suspends guidance, not the irreversibility floor. The refusal now names which
condition failed (`no full-suite run recorded` / `the last full suite run exited
1` / `the last full-suite green predates the most recent source change`), so the
autonomous exit is the specific action that closes it.

New assertions drive the real `tool_call`/`tool_result` pair rather than a
hand-built context, which is what pins the *recorder*: a floor whose demanded
action does not actually close it is the 2026-11-07 bug class, and the previous
tests could not see that path at all. Six mutations of the new guards (accept a
red, accept a stale green, take the oldest full run, drop the mutation clock,
never record the run, never set the clock) each fail at least one test.

### Changed — two modules split to stay inside the limit ASF enforces

`lib/gates/ledger.mjs` (327 lines) and `lib/gates/blockers.mjs` (301) crossed the
300-line file limit, so the two halves that changed for different reasons were
separated: `lib/gates/suite-runs.mjs` (suite-run recognition and the green-run
rule) and `lib/gates/refusals.mjs` (the refusal ladder and its per-rule text).
Both are imported explicitly — no re-export shim with two ways to reach one
function.

### Removed — `deriveHealthRun`

It recognised a health run by matching `/asf health` in a command's text, which
is the class of bug that produced the endless loop of 2026-11-07: a human slash
command the agent has no tool for. The `asf_health` tool appends the `health-run`
ledger entry directly, so nothing called it and nothing tested it.

## [0.17.4] - 2026-11-07

### Changed — ASF now passes its own health gate, and the gate measures the right tree

ASF demanded code health of every project and did not meet it itself: 74
violations across `index.ts` and `lib/`. This release is that debt paid, and two
real defects the work exposed.

- `index.ts` is 37 lines of wiring. The extension lives in `lib/extension/`
  (`commands/`, `tools/`, `handlers/`, plus state, specs, evidence, steer, run),
  so no single file is the whole extension any more.
- `lib/gates/`: the parameter table moved to `params.mjs` (the table reads as a
  table), `clamp`/`round2` to `math.mjs` (the table's calibrations use them, and
  importing them from the resolver was a cycle), `ledger.mjs`/`drift.mjs`/
  `settle.mjs`/`blockers.mjs`/`config.mjs`/`declarations.mjs`/`authority.mjs`
  decomposed into named pieces instead of one long function each.
- `lib/code-health/`: `model-scan.mjs` (file selection and I/O), `model-patterns.mjs`
  (the pattern tables), `eslint-run.mjs` (config generation and counting),
  `exec.mjs` (the bounded spawn).
- Functions that took four or more positional arguments now take one options
  object (`deriveSuiteRun`, `deriveHealthRun`, `transition`, `evaluateBlockers`,
  `planMetrics`, `walk`, `resolveParam`'s resolvers, `runBlocker`).

### Fixed — the gate wrote into the repo it was measuring

`jscpd`'s report went to `<project>/.asf-code-health-tmp`, which dirtied the
measured tree (it tripped ASF's own dirty-tree guards) and shipped a committed
temp file. It now writes to a `mktemp`-style directory under the OS temp root and
removes it. A test asserts the `--output` path is outside the project and that
the directory is gone afterwards.

### Fixed — `asf_health` measured the session's cwd, not the run's project

A session started in `$HOME` measured the whole home directory: 960 "handwritten
cascade" findings from `site-packages`, and a fail verdict on a healthy repo.
Every consumer of "the project" (the health tool, `/asf health`, `/asf verify`,
`/asf config`, the project config read, the git-dirty probe, `PLAN.md`, spec
traces) now goes through `runRoot()` — the git work-tree root — instead of
`process.cwd()`. A test fails if any extension module measures
`process.cwd()` as the project.

### Fixed — the tests stopped covering half the extension

The text-assertion helpers in `test-operator-surface.mjs`, `test-browser-touched.mjs`
and `test-model-gate.mjs` read `lib/extension/*.ts` non-recursively, so after the
split the `commands/`, `tools/` and `handlers/` modules were outside every text
assertion. They read recursively now.


## [0.17.3] - 2026-11-07

### Fixed — the tools were installed but never found

0.17.1 declared the toolchain as dependencies and then looked for it in
`<pi-aia-asf>/node_modules`, which does not exist in the layout pi installs: npm
**hoists** a package's dependencies into the shared `node_modules` one level up.
Every tool therefore read as missing, the gate fell back to a system `eslint` (v8,
which rejects `--no-config-lookup`), and eight metrics came back as errors — the
same blindness as before, with a different message.

- Resolution now walks the real `node_modules` chain from ASF's package directory
  upward, exactly as node resolves, so a hoisted install is found. `require.resolve`
  is only a last resort: on Debian it escaped the install entirely and returned
  `/usr/share/nodejs/eslint`.
- Packages with no `main` field (jscpd) can never be found by `require.resolve`;
  the directory walk finds them.
- A regression test builds the hoisted layout on disk and asserts all five tools
  resolve inside the install prefix, with ASF's copy winning over PATH.

## [0.17.1] - 2026-11-07

### Added — the health gate ships its own toolchain

The gate could not measure. `detectTools()` looked only in the **project's**
`node_modules`, so on any repo without eslint/jscpd/madge it produced eight
"tool not installed" skips and reported a level it never examined — and a run
that changed source could be judged by metrics that were all missing.

- **The tools are now ASF's own dependencies**: `eslint`, `eslint-plugin-sonarjs`,
  `@typescript-eslint/parser`, `jscpd`, `madge`. Installing pi-aia-asf installs
  them, so a fresh clone with an empty `node_modules` is still measured.
- **ASF-first resolution** (`lib/code-health/tools.mjs`): ASF's copy, then the
  project's, then PATH. The same metric means the same thing in every repo, and a
  project pinning its own eslint still wins.
- **No more `npx --no-install`.** Every metric tool is spawned by absolute path
  from the resolved install; `npx` could silently run a different version or none.
- **Deterministic eslint.** The gate writes its own flat config to a temp file and
  runs with `--no-config-lookup`, so a project's eslint config cannot change what
  is measured. The sonarjs plugin and TS parser are imported by absolute file URL
  from ASF's install.
- **Missing tools name the package** ("jscpd is not available — it ships with
  pi-aia-asf; reinstall the package") instead of a bare "tool not installed".

### Fixed

- **A sonarjs metric counted the wrong rule id** (`cognitive-complexity` instead
  of `sonarjs/cognitive-complexity`), so it always reported zero violations.
- **Vendored trees were scanned as project source.** The model level walked
  `.local`, `site-packages`, `.venv`, `vendor`, `third_party`, `target`, `Pods`
  and every other dot-directory: from a home directory it produced 958 findings
  from Python packages belonging to nobody's project. Those trees are skipped now.
- **A circular dependency in ASF itself** (`code-health/model.mjs` ↔ `run.mjs`,
  via a dynamic import) — found by madge the moment it could actually run. The
  file walker moved to `lib/code-health/files.mjs`, imported by both.

## [0.16.1] - 2026-11-07

### Fixed — the 2026-11-07 endless completion-gate loop

The gate could steer forever for **no reason the agent could act on**. Two defects
compounded: it demanded `/asf health`, a pi slash command an extension has no tool
to invoke (so the gap could never close), and the "never the same steer twice" rule
keyed on a fingerprint that concurrent saves kept wiping, so the identical ask was
re-issued indefinitely. Both are now structurally impossible.

- **A gate can only block on something the agent can close.** `splitGaps()` sorts
  every gap into blocking (agent-closable) and reported (needs a human), and it
  runs **once, after all gaps are assembled** — splitting earlier let gaps pushed
  afterwards skip the filter. A human-only gap is rendered as "not verified / not
  blocking" and never resumes the run.
- **`asf_health` tool.** The health gate's only demand is now an agent-side tool
  call, which records a verdict in the ledger. No gate asks for a slash command.
- **A warranted loop has no ceiling.** A real, agent-closable gap is steered for as
  long as it stays open; the old `exhausted` paths that settled the run with gaps
  still open are gone. Repeats are worded as repeats ("still open after N previous
  steers") instead of pretending to be new information, and no message claims a
  bound ("of at most 12") the gate does not have.
- **The steer count is in-process memory, and state.json is only its record.** A
  corrupt, raced or hand-edited file can no longer reset the count or erase a
  fingerprint; `Math.max` on read plus a monotonic merge on write make it
  non-decreasing.
- **Saves are serialized per project and merged under the lock.** Eleven paths
  read-modify-write the state file; the write is now queued per project and
  re-reads the file inside the lock, merging the monotonic fields (steer count,
  fingerprints, touched files, last mutation). Write-to-temp-then-`rename` means a
  reader never sees a half-written file.
- **A corrupt state file can no longer disable the gate.** Wrong-typed fields used
  to throw inside the settle handler, and the catch-all returned `undefined` —
  which settled the run as if the gate had passed. Fields are coerced on load and
  on both sides of a merge, and an internal error is now surfaced once as
  `asf-gate-error` (deduped by error class, since an I/O message carries a random
  tmp filename) instead of being swallowed.
- **A park is asked once per (run, reason)**, and guidance-only continuations are
  bounded per run, so no secondary nudge can hold a session open on its own.

Every guard above is pinned by a test that fails when the guard is removed.

## [0.15.1] - 2026-11-06

### Fixed

- **Specs are read under the same project key as run state.** 0.15.0 moved run state
  to the git-root key but still read pi-vigilant's spec store by cwd basename. From
  a subdirectory, the trace floor for specs met in the run therefore looked in the
  wrong store and found nothing. pi-vigilant 0.9.0 writes the store under the root
  key, and ASF reads it there. It falls back to the basename location, so an older
  pi-vigilant does not leave ASF unable to see specs. Both suites pin the same
  key vectors.

## [0.15.0] - 2026-11-06


- **ASF is an active process for all software work.** The first source change in a
  session opens a `small` run automatically. That includes edit/write tools, bash
  writes into source (heredoc, `sed -i`, scripted `open(...,'w')`, redirect, `tee`,
  `patch`, `cp`/`mv` into source) and hand-spawned `pi -p --no-extensions` workers
  that have write tools. It works in non-git directories too. Docs, assets,
  `node_modules` and loose `/tmp` scratch never activate it.
- **Completion floor.** A run that changed source cannot settle until a passing test
  run that started *after the last change* is recorded. A lint or typecheck does not
  count, and neither does a green run from before the edit. A spec marked met during
  the run must carry `trace.outcome` + `trace.codePath`; specs met in earlier runs
  are not re-checked.
- **Run card.** A compact card (≤1.5 KB, registered in the load budget) with the
  phase, the open items and the single next step. It is shown when a run opens and
  again at `session_start` and `session_compact`.
- **`/asf passive`** silences steering for the current run only. The next source
  change re-arms ASF.
- **Refusal ladder.** The same refusal escalates: refuse → refuse with the rule
  text → park for the PO. `/asf status` shows when a run is parked or passive.
- A long stretch of untested source edits gets exactly one steer naming the files.
  It never blocks.
- `test/test-active-process.mjs`: an end-to-end suite that drives the real handlers,
  with a negative control per guard.

### Changed

- **No stops.** The fixed continuation cap (`MAX_CONTINUATIONS = 2`) is replaced by
  de-duplication: each gap is raised once, an identical steer is never issued again,
  and after `MAX_STEERS` (12) gaps are reported as unverified instead of re-asked.
  The run only parks for plan approval, an irreversible step with no safe path, an
  unobtainable credential, or a deliverable-shaping choice.
- `test-subset-without-impact` now steers instead of refusing (71 blocks in 18 days,
  64 of them repeats). The secret, push-without-green and destructive-git refusals
  are unchanged and still apply in passive mode.
- **Run state is keyed by the git work-tree root** (absolute path outside git), not
  the cwd basename. `cd` into a subdirectory no longer loses the run, and two
  checkouts with the same folder name no longer share one. A run saved under the old
  key is migrated once. Spec memory is still read under pi-vigilant's key.

### Fixed

- Deleting or corrupting `state.json` no longer silently ends enforcement. The
  active run is restored from memory and the deletion is recorded. `/asf abort`
  remains the way to end a run.
- A malformed `agent_before_settle` event no longer requests a continuation.
- The test harness ignored a suite's `false` return value, so a suite that reported
  failures still counted as passed.

## [0.14.1] - 2026-11-04

### Fixed

- **The completion gate's continuation now actually runs** (pi 1.5.0). pi 1.5.0 validates
  boundary continuations instead of trusting them: it commits the entries an extension
  returns, rebuilds the context, and only continues when `canContinue` holds. The gate
  returned a bare `{ continue: true }`, which at settle time means an assistant-terminated
  context with nothing queued, so pi refused it —
  `agent_before_settle requested continuation without runnable model context` — the agent
  was never told what was missing, and the gate's one bounded continuation logged an error
  and did nothing. It now returns a `custom_message` entry (pi projects it to role `user`,
  which is what makes the next provider request runnable) carrying the missing list.
- **The gate only judges ASF runs.** `currentScale()` had no "no ASF run" state, so every
  session that loaded ASF was held to the delivery evidence bar. While the continuation was
  inert this was invisible; once it resumed runs, a plain `pi -p` in a scratch directory
  went from 3s to 181s and was told to close its missing evidence. The gate now reads the
  project's ASF state and stays silent unless a run is active.

### Changed

- The pi peers are pinned to 1.5.0, the version that actually loads the extension.
- `jiti` is declared as a devDependency; the test harness imported it without ever
  declaring it, so a clean `npm install` broke the suite.
- The typecheck gate no longer reuses a cached peer at the wrong version. It printed
  `host types 1.2.0` against a manifest declaring 1.5.0 and still reported OK — the failure
  its own header exists to prevent.
- `scripts/verify-published.mjs` polls for the tarball instead of taking one HEAD request,
  which 404s transiently while a fresh release sits in npm's staging queue.

## [0.14.0] - 2026-11-02


- **Zero-context reviewer pass** (Phase 4 and Phase 7, large work): six read-only reviewer
  personas in `skills/aia-asf/agents/` (`design-critic`, `codebase-fitness`, `zoom-out`,
  `comprehension`, `implementation-readiness`, `structural`) plus a `synthesizer`, each
  invoked separately, each answering in a fixed finding format (`Blocker | Major | Nit`,
  scope, rationale, recommendation), critique-first and cite-or-abstain. Reviewers are
  given the artifact and the acceptance criteria only — never the conversation that
  produced it.
- `lib/review.mjs` — the review guards as code rather than as prose: citation verification
  (a report whose cited file or line range does not resolve is recorded `not run`, **never**
  "zero findings"), the per-reviewer status table, the finding schema with dedup and
  severity ordering, and A/B duplication permitted only at the blocker boundary. The
  citation guard exists because a read-only subagent was observed reporting a confident
  reading of a file that was never asked for, and exiting 0.
- `lib/parallel-estimate.mjs` — the serial/parallel decision computed from file ownership,
  interface ownership, dependency cycles, serial cost and a bounded schedule. Parallel
  requires no conflicts, at least 3 fully independent packages and a speed-up of 1.3×; a
  job under 30 serial minutes is refused outright, and a refusal is a recorded decision
  rather than an omission. Also carries the P47 switch (`readParallelSwitch`: default OFF,
  `ASF_PARALLEL=1` for one run that does not persist) and the join contract: one lane, the
  full suite after the rebase, no merge conflict resolved by a model, no thread resolving
  its own ticket.
- `lib/gates/drift.mjs` — task-scoped drift: the claims this task's own artifacts make
  about files and symbols are resolved against the code. `no-claims` and `no-artifacts`
  are reported as examined-nothing, never as clean, and only a stale claim blocks.
- `scripts/audit-docs.mjs` — ASF audits its own normative content: relative links, anchors,
  index/directory agreement, routing ("Read when" or an index row) and frontmatter.
- `lib/skill-budget.mjs` + `test/test-skill-budget.mjs` — an always-read byte ceiling with a
  rule-preservation check: procedure, tables and examples may move out of the always-read
  files; a rule statement may not, and a split that drops one fails the suite.
- `references/06m-antipatterns.md` (the complete forbidden list, with a short always-read
  floor left in `SKILL.md`) and `references/06b-appendix.md` (the Rule 9 browser procedure
  and Rule 15 enforcement-class detail).
- `references/05-plan.md` — a work-package table (files owned, interfaces needed and
  provided, depends on, estimated minutes) and a required parallel verdict with its reason,
  recorded even when the answer is serial.
- Rebuilt `test/test-antipatterns.mjs`, `test/test-parallel-switch.mjs` and
  `test/test-operator-surface.mjs` — these had been in the working tree, were never
  committed, and are gone; they are rewritten against the modules they guard. Added
  `test/test-review-guards.mjs`, `test/test-docs-integrity.mjs`,
  `test/test-skill-budget.mjs`, and task-scoped drift coverage in
  `test/test-improvements.mjs`. Every new guard ships with a control that must fail.

### Changed

- The always-read set is 74,777 bytes across `SKILL.md` and the three mandatory references,
  down from 88,515 (−15.5%), with the per-file ceilings and their reasons recorded in
  `lib/skill-budget.mjs` rather than as a bare number. `SKILL.md` itself went 36,931 →
  25,689 bytes; the reduction is duplicated procedure and the forbidden list, not rules.
- Phase 5 presents `PLAN.md` as an artifact (path plus decision summary) instead of pasting
  the plan into chat; Phase 4 now states a reviewer budget (6 reviewers, 2 re-audits, 3
  concurrent, stop and report at 6× the serial token estimate) so thoroughness is bounded
  without being thin.

### Fixed

- `references/06k-performance.md` linked to a research document that is not in the package —
  a dangling link that no test could see until the doc audit was added.

## [0.13.5] - 2026-10-18


- **`test/test-packaging.mjs` — the artifact gate.** Checks the **packed** file set
  rather than the working tree: `index.ts`, the `skills/aia-asf` skill, its normative
  reference files, the `lib/` modules and the declared `obligations.d/` all really ship;
  every entry `files` allowlists is present in the tarball; `pi.extensions` and
  `pi.skills` point at entries that ship; and no relative import inside the artifact
  points outside it. Nothing could previously see a broken `files` allowlist —
  typecheck reads source files, the suite imports from disk, and `npm publish` only
  reports that the upload was accepted. An ASF release whose skill did not ship is an
  empty deliverable that installs without error.
- **`scripts/verify-published.mjs` — post-publish verification of the published bytes.**
  Installs the just-published version **from the registry** into a throwaway prefix
  (with the peer deps the pi host provides), imports the installed extension, requires
  its default export to be the activate function, and requires the skill and
  `obligations.d/` to be present in the installed copy. Reachable as
  `npm run verify:published`; `BMX_SKIP_PUBLISHED_VERIFY=1` skips it in the release.
- **`scripts/release.sh` now gates instead of announcing.** It used to print
  "✅ Released" on the strength of `npm publish`'s exit code alone. It now polls the
  registry until the version is listed **and its tarball is fetchable**, then runs the
  published-artifact verification, and exits non-zero if either fails.

### Notes

- The import resolver in the artifact gate follows the ESM declaration convention, so a
  `.d.mts` file naming its sibling as `./x.d.mjs` is not reported as a missing module
  (`lib/gates/` ships `.mts` + `.d.mts` pairs).

## [0.13.4] - 2026-10-16

### Fixed

- **The model-blind-spot research (D1/D2) could not be verified against its own
  sources, and now it can.** Both deliverables existed; neither had been audited,
  and the audit found three real problems.
  - **Seven quotations attributed to unnamed sources were removed.** The document
    leaned on block quotes from "a soft-delete design guide", "the tenancy
    source", "a team that learned it the expensive way" and the BEA book — none
    carrying a URL. Checked by exact-phrase search and by fetching the cited
    URLs: `orphans-by-policy`, `humans forget filters … RLS policies forget
    nothing` and `we paid for the trash folder twice` return **zero results**,
    and the InfoQ and O'Reilly fitness-function URLs return **404**. An
    unfindable quotation is worse than no citation — it reads as evidence and
    invites downstream reuse — so each was deleted, and the claims that still
    matter were restated as explicitly-labelled **T3** reasoning. Where a primary
    source says it better, it replaced the paraphrase: the PostgreSQL manual's own
    default-deny text is stronger and checkable than the quote it replaced.
    The deletions are listed in a withdrawn table rather than dropped silently.
  - **What remains is now genuinely T1** — fetched and read this pass, with URLs
    and page numbers: Vernon's four aggregate rules (ArchiLab, ch. 10 pp.
    347–388), the OWASP IDOR methodology, PostgreSQL §5.9, the Thoughtworks
    fitness-function article. `SOURCES.md` gained the Model section with T1/T2/T3
    classes per 02-research.md, including a row that admits the Rails `dependent:`
    option list was **not** read and must be checked before any option name
    reaches normative text.
  - **The inventory had gone stale.** It was measured against `06a–06i` and never
    re-derived after `06j`, `06k`, the gate layer and the model fitness level
    shipped — so it still claimed all 14 classes were invisible. Re-scored against
    the current gate set with the H/M/S enforcement classes: six classes (3
    concurrency, 5 time, 6 numeric/unit, 7 locale, 9 unit-of-work, 12 environment)
    remain **completely uninspected**, and that is now stated as a count instead of
    a mood.
  - **The audit covered only half the mandate.** The spec says "ASF **and
    vigilant**"; vigilant had never been audited. It now has its own table — Loop
    Guardian, spec verification, completeness guard, obligations container,
    tool-timeout abort — and the honest conclusion: vigilant inspects the agent and
    the claim, not the deliverable's design, and by the package boundary it must.
    So for those six classes, **if ASF does not inspect them, nobody does.** There
    is no second line of defence in the other package.
  - **The meta-finding got a status.** "Not one gate asserts the non-effect" was
    written before 06g §3 added non-effect assertions; it now reports itself as
    half-closed — the language exists, the compulsion exists only where a blocker
    was built.
- **`test/test-model-research.mjs` (42 checks) guards all of the above**, because
  the failure mode is recurrence rather than novelty: it asserts the inventory is
  contiguous and fully re-scored, that vigilant is audited, that every sourced
  subsection resolves to a URL or is labelled T3, and that each withdrawn phrase
  survives only as a record and never as a quotation. **Negative control verified**
  — injecting an unattributed quote back into §2.6 makes it fail, and removing it
  passes.

### Notes

- **`npm audit` triage for this line: accepted, not fixed — and the reason is
  recorded rather than skipped.** Three advisories report (1 moderate,
  2 high), all tracing to `undici` and `brace-expansion`. None of them ships
  with ASF: `dependencies` is `{}` and the packed artifact (50 files) contains
  no `node_modules` and neither package. They are reachable only through the
  **peer** host package `@earendil-works/pi-coding-agent`, which is the user's
  own pi installation and is pinned in `devDependencies` solely so typecheck can
  run against a known host version (`host types 1.2.0`).
  - `npm audit fix` would bump that pin. It was deliberately **not** run: it
    would move the host-types version the entire typecheck and suite are
    calibrated against, for no change whatsoever in what an installed ASF
    contains. The fix belongs to the pi release, not to this manifest.
  - Consequence for anyone reading this: an `npm audit` hit on ASF is a signal
    about your **pi install**, and should be resolved by updating pi. Checking
    the shipped surface is the `dependencies: {}` line plus the pack list above,
    not the audit count.

## [0.13.3] - 2026-10-16

### Fixed

- **06j §5 had drifted back into enumerating products.** The section now carries
  the store-agnostic *rule* — the defect is not SQL-shaped, and the distinction
  that makes a hand-written cascade decidable is the **reference** (a row removing
  itself vs one entity deciding the fate of another) — instead of a table of
  store families and a list of ORM dialects. Which dialects the scanner
  recognises is an implementation detail in `lib/code-health/model.mjs`, reported
  per finding so you can see what it looked at; the standard states categories and
  leaves the rest to `model.extraCascadePatterns` /
  `model.extraHandWrittenPatterns`. A recognised dialect is not a coverage
  promise: an unknown persistence shape is a `scanned: 0` you say out loud, not a
  clean bill of health. The fixtures keep naming the concrete dialects — that is
  where a pattern set belongs.

## [0.13.2] - 2026-10-16


- **The model gate is now store-agnostic in fact, not just in intent.** It knew
  SQL DDL and ORM cascade spellings and nothing else, so in a document, key-value,
  wide-column or search store — where there is no constraint to declare a cascade
  in — the gate was blind to the exact defect it exists to catch. A third rule,
  `handwritten-cascade`, catches the cascade that exists only as code someone
  wrote: a multi-delete driven by a reference to *another* entity.
  - Covered by name: **MongoDB/Mongoose** (`deleteMany({ userId })`, including
    ES6 shorthand), **Firestore** (`collectionGroup` / recursive subcollection
    delete, where the field name is an argument, not a key), **DynamoDB**
    (`DeleteItem` / `BatchWriteItem` keyed by a parent), **CouchDB** (`_deleted:
    true` in a `bulkDocs`), **Redis** (the key-pattern wipe — the prefix *is* the
    parent), **Elasticsearch** (`deleteByQuery` on a parent field). ORM
    declarations were already matched: `CascadeType.REMOVE`/`ALL`,
    `orphanRemoval`, `DeleteBehavior.Cascade`, Prisma/Sequelize `onDelete:
    Cascade`, Django `on_delete=models.CASCADE`, Rails `dependent: :destroy` /
    `:delete_all`, SQLAlchemy `cascade = "…delete…"`.
  - **Near-miss fixtures guard the false-positive side**, because a rule that
    fires on ordinary deletes gets switched off and the coverage goes with it:
    deleting a row by its own identity, `updateMany` by reference, a Redis `del`
    of one known key, a Firestore query on a plain field, a CouchDB bulk insert,
    an ES delete-by-query on a non-reference, a DynamoDB point read — all clean.
  - A fire asks for a **declaration**, it does not claim the ownership is wrong;
    `model.handWrittenCascade: false` switches it off and
    `model.extraHandWrittenPatterns` adds a project's own dialect (an invalid
    regex is dropped, never fatal).
  - `test-model-gate.mjs` grew from 73 to **92 checks**, and the assertion that
    recorded this as a *documented gap* ("a hand-rolled document-store cascade is
    not caught — invariant tests carry it") is now inverted to assert it **is**
    caught. The production shape that started this — `deleteMany({ question_id:
    { $in: ids } })` over a child collection — is the fixture.

## [0.13.1] - 2026-10-16

### Fixed

- **A measurement without a target no longer reads as a verdict.** 0.13.0
  shipped the measurement contract but left the last clause of the requirement
  unimplemented: *where no defensible default exists the output is
  `no-default: needs a declared target`, never a silent pass*. Now:
  - **`perf.target` is the one parameter that ships no default.** A latency or
    throughput target is a product decision; a number ASF invented would be a
    fabricated specification. With nobody having declared one, the parameter
    resolves to `value: null, origin: "no-default"` and the verdict text is the
    literal `no-default: needs a declared target`.
  - **`target` is required on latency and throughput claims.** A claim can carry
    a complete measurement contract — percentile, load, samples, environment,
    lab-or-field — and still be judging nothing. That is now reported, with
    `noDefault` set on the result. A **regression** claim still needs no target:
    it compares two arms rather than a threshold.
  - **The parameter guard keeps its teeth.** The flag that exempts a parameter
    from a band is the same flag that *forbids* it from shipping a general
    default, so a fabricated number cannot smuggle itself in as "no default
    needed". Adding `perf.target` also tripped the existing guard for a missing
    `meaning` field — the guard working as intended on its first real test.
  - `SKILL.md`/06k/06b state the rule where the contract is stated, and the
    config screen shows `no-default` as a first-class origin.

## [0.13.0] - 2026-10-16


- **The enforcement layer (`lib/gates/`, wired into `/asf`).** Until now every
  ASF gate was a sentence in a markdown file that the agent was asked to
  remember. These are code that runs, each with the two fixtures that make it
  trustworthy.
  - **`defaults.mjs` — three-tier configuration.** Every tunable ships with a
    researched general default (with its source), a documented adaptation band,
    and project calibration allowed **only inside the band**. A value outside
    the band is explicit user configuration and is labelled `override`, never
    silently obeyed. Statistical-validity constants (`bench.significance`,
    `valid.interleavedComparison`, `valid.rawSamplesRetained`,
    `valid.scannedZeroIsPass`) are **non-adaptive** — a project may not
    calibrate its way out of a valid comparison, only make it more patient.
  - **`ledger.mjs` — the evidence ledger.** Entries are derived from observed
    tool traffic (suite runs, health verdicts, browser verification). There is
    **no model-callable way to append an entry**, malformed entries are rejected
    and recorded, and `scanned: 0` is reported as *examined nothing*, never as a
    pass.
  - **`authority.mjs` — gate authority is earned and revocable.**
    `probation → active` requires clean runs **plus at least one caught fixture
    case** (a gate that never fires looks exactly like a gate that works). An
    active gate is demoted automatically when its false-positive rate or
    blocks-per-run exceeds budget. Every transition is append-only, needs a
    reason, and appears in the delivery report. A bypass request is recorded as
    friction, not as evidence that the gate is wrong.
  - **`blockers.mjs` — objective `tool_call` blockers.** Secrets in a tracked
    file, a test subset run without stating its impact area, push without a
    green full suite, destructive git on a dirty tree. Each declares its own
    `failSafe: "block" | "allow"` — a crashing secret check blocks, a crashing
    convenience check does not stop the loop. Every blocker has an autonomous
    exit the agent can take itself; nothing here opens a UI prompt for approval.
  - **`settle.mjs` — the completion gate**, bounded at `MAX_CONTINUATIONS = 2`.
    Past the cap the gaps are **reported**, not blocked forever.
  - **`measurement.mjs` — the measurement contract and the comparison.** A bare
    numeric claim (`p95 < 2s`) is detected and reported as incomplete rather
    than accepted. Regression verdicts use significance **plus effect size**
    with retained raw samples — a naive ±15% threshold missed a real +10%
    regression in 40/40 local trials where this caught 40/40. On a busy machine
    the verdict is `skipped: machine busy`: no verdict, not a pass.
  - **`acceptance.mjs`, `report.mjs`** — perf/security acceptance validation and
    the delivery report, which is **assembled from the ledger and gate verdicts,
    not written**, and shows each DoD item's enforcement class (H / M / S) so a
    self-attested item cannot read as a verified one.
  - **`config.mjs` + `declarations.mjs`** — the config screen (unknown parameters
    refused, non-adaptive ones reported as ignored, out-of-band values clamped
    and labelled) and the obligation declarations, which carry **no consumer
    vocabulary** and are validated against the tests that enforce them.
- **New commands:** `/asf rules [H|M|S|area]`, `/asf config`, `/asf gates`,
  `/asf report [--checklist]`.
- **`obligations.d/aia-asf.json`** — ASF's 17 standing obligations declared for
  the loop guard, `source: "aia-asf"`, carried verbatim by the guard, which
  never interprets it.
- **`references/06k-performance.md`** — the measurement contract, CI-cheap vs
  scheduled placement, load scenarios (including the arrival-model trap),
  escalation, and the ASVS performance/resource overlap.
- **5 new suites, 292 checks** (`test-gates`, `test-performance-gates`,
  `test-config-screen`, `test-delivery-report`, `test-security-mapping`) on a
  shared `test/gate-harness.mjs` that requires **a fire fixture and a near-miss
  fixture for every gate**, and meta-asserts that gate count equals covered
  gate count so a gate cannot be added and quietly left untested.

### Changed

- **06h is now pinned to real ASVS 5.0 numbering** (`v5.0.0_release`, V1–V17).
  The previous chapter table had been written from memory and was wrong. ASF
  does not maintain a second security checklist alongside ASVS, and one
  abuse-case load run now satisfies both the security and performance DoD.
- **06b gains Rules 21–23** (measurement contract, performance placement, gate
  autonomy/negative-controls/budget) and four new DoD lines; the rule count in
  `SKILL.md` is now asserted to *agree* with the heading count rather than to
  equal a hardcoded number, which is what let the drift through.
- **02-research.md gains T1/T2/T3 evidence classes.** Every shipped default
  cites its class and source; a T3 value is never presented as a rule, and "a
  default that cannot explain itself is a guess with better formatting".
- **06d: a delegated verification prompt must carry its measurement contract**,
  and a returned number without one is a claim, not a result.

### Fixed

- **`obligations.d/` was not in `package.json` `files`** — found by clean-room
  verification, not by the suite. An installed ASF would have shipped the
  enforcement code with no declarations for it to load, so `/asf rules` would
  have reported an empty and perfectly green list.
- **`assertSignalsExist` reported false drift in every consumer project.** It
  ran against the installed package, which ships no `test/`, producing one
  bogus failure per obligation. It now says once that the check was skipped
  because this is not the declaring repo — and still fails hard where a `test/`
  directory exists and a named file or assertion is genuinely missing.

## [0.12.2] - 2026-10-14

### Fixed

- **`npm run check` now checks.** It was `tsc --noCheck …` with a compiler that
  was not even resolvable here — `node_modules` is a hand-built symlink tree
  pointing at the global pi install, which `npm install` cannot reconcile, so
  the declared devDependency was never installed. Three layers of nothing:
  no compiler, no checking, and — even when a compiler was found — the host API
  resolved to `any`.
  - `scripts/typecheck.sh` + `tsconfig.typecheck.json`: strict typecheck of
    `index.ts` against the pinned host API, installed into gitignored `.tools/`
    and mapped explicitly. Prints the compiler **and** host-types versions it
    ran, so the gate cannot silently run something other than what is declared.
  - **`lib/code-health/index.d.mts`** — the Code Health gate stays plain ESM on
    purpose, but at the call site its entire surface was `any`. This is the
    boundary: a field added to `runHealth`'s return that is not declared here is
    now a type error rather than a silent pass. Verified by mutation —
    `h.noSuchFieldOnPurpose` → `TS2339`.
  - **devDependencies were stale**: pinned at pi `0.83.0` while the extension
    runs against pi `1.2.0`. Now `1.2.0`, with `typebox` at the `1.3.27` the
    host ships.

### Changed

- **Releases are gated.** `scripts/release.sh` runs the typecheck and the full
  suite before anything is versioned, tagged or published.

## [0.12.1] - 2026-10-14


- **06j §7 — who enforces the model gate.** The boundary is now written down:
  ASF states the obligation, and the loop guard enforces completion
  **generically**. When a change touches persistence, the model obligations are
  captured as MUST specs (`capture_spec`) and marked `met` with evidence; the
  guard verifies those specs at settle exactly as it verifies any specification
  arriving from any source. What crosses the boundary is the **specification**,
  never the check — the guard does not know what a cascade is and must not have
  to. SKILL.md's Phase 6 model rule now says so directly, and the anti-pattern
  list names the alternative ("asking the loop guard to understand the model").

## [0.12.0] - 2026-10-14


- **The model gate (P27)** — ASF now inspects the data model, not only the code
  shape. A new mandatory reference, `references/06j-data-model.md`, gives the
  factory what it never had: ownership classes (composition / instance /
  ledger), a required `asf-model:` declaration for every relationship a change
  touches (class, owner, survives-parent), model rules **M1–M8**, the legitimate
  exceptions, and a model Definition of Done. The obligation is the point — a
  declaration that concludes "`CASCADE` is correct here" is a pass; what the gate
  refuses is that nobody was asked.
- **Two objective fitness functions in the Code Health Gate** (`model` level,
  `lib/code-health/model.mjs`): a cascade declaration with no ownership
  declaration, and the rebuild-by-delete signature (delete + re-insert of the
  same table/collection in one window). Built in — no tool to install, so the
  level can never be skipped for a missing dependency — reporting `file:line`
  and the fix, waivable only with a greppable `asf-model-accept: <reason>`.
  Documented as **a tripwire, not an authority**: `scanned: 0` is reported, never
  hidden, and a clean scan is not a pass.
- **Store-agnostic by design.** Declarations are recognised across relational,
  ORM-mapped and document forms, and a project adds its own dialect with
  `model.extraCascadePatterns` rather than waiting for a release. Where a store
  exposes no constraint to inspect, the text says plainly that the invariant
  tests are the only hard gate.
- **Invariant and non-effect tests (06g §3)** — the missing half of the test
  doctrine: survival tests with production-shaped data, non-effect assertions on
  the tables the change does not name, zero-row invariant queries, and two-user
  authorization tests. Every other rule asked *did the thing you wanted happen?*;
  these ask *what must not have happened*.
- **06b Rule 20 — the model is asserted, not assumed**, plus the Rule 10 DoD
  model line, the `/asf verify` checklist item, a **Data & model questions** lens
  in `04-adversarial.md`, a **Data model & ownership** table in the plan
  template, test-first step 6 in `06-implementation.md`, and a **Model drift**
  anti-pattern (extending a destructive persistence pattern because the file
  above does it is drift, not precedent).

### Fixed

- **The rule count in `SKILL.md` can no longer silently disagree with 06b.** The
  suite now derives the count from the `## Rule N —` headings instead of
  asserting a hardcoded number, so adding a rule no longer requires editing two
  test files (and a stale index fails).
- **`docs/research/improvement-proposals.md` header** still claimed "research
  phase only — no ASF code or docs have been changed" long after P23–P26 had
  shipped. It now points at `review-decisions.md` as the authoritative record.

## [0.11.0] - 2026-10-12


- **Browser verification now follows what a change TOUCHES, and happens in the
  build (06b Rule 9, strengthened in place)**. The rule already existed, but
  every formulation keyed on *"if the deliverable has a UI"* — which an agent
  editing one helper in an existing app reads as not engaged, and "I only
  changed a helper" is exactly the change that reaches a rendered surface
  unnoticed. The trigger is now **can this change reach a rendered surface**,
  with an explicit touched list: pages, routes, components, forms, templates;
  markup, styling, copy, formatting, truncation, empty and error states;
  client-side state, routing and the fetching a view depends on; **an API,
  serializer or query that a UI consumes** (a server-side diff is not exempt
  for living in `src/server/`); auth/permission paths that gate what a user
  sees; user-triggered uploads and downloads.
- **Moved from final verification into the Phase 6 loop.** "Must be verified"
  was Phase 7 language, which makes the gate the first time anyone has looked —
  by then the cause is buried in the whole change. The touched interface is now
  opened in the browser **before committing that change**, while the context is
  warm and the defect is one edit wide (test-first step 5).
- **Same safety inversion as Rule 19**: uncertain whether the change reaches a
  surface? Then it is touched. "It's only a backend change" is not an argument;
  naming the render path it cannot affect is. Uncertainty costs a browser run,
  never a skipped one.
- **Closes a hole Rule 19 opened**: nothing previously stopped a subset run
  from excluding the browser/E2E suite for the surface just changed. For a
  touched surface that suite is now **never excludable** — selection may drop
  unrelated suites, never the one that looks at what you just changed.
- **Evidence, not assertion.** A run is reported with the page/URL opened, the
  action taken and what was asserted — or `n/a: no rendered surface touched,
  because <reason>`. Bare "browser tested" is named as an assertion rather than
  evidence, and an unavailable `pi-aia-browser` must be said out loud instead of
  reading as a passed check. Backed by the Rule 10 checkbox, the `/asf verify`
  checklist item, four new anti-patterns, and `test/test-browser-touched.mjs`
  (42 assertions, 6 negative controls). Rule 9 keeps its number, its five steps
  and its silent-async paragraph — strengthened, not duplicated.

## [0.10.0] - 2026-10-07


- **06b Rule 19 — test selection for the inner loop (P25)**. Rule 10's
  "full test suite green (not a subset)" is a **gate**, and it stays exactly
  where it is: the run before a commit is always the full suite. What Rule 19
  relaxes is only the **intermediate red-green-refactor runs inside a single
  change** — the runs on code you are still editing. The rule is the user's
  own: **run a partial, impact-area subset only when certain that is
  warranted; if not certain, or the blast radius *might* be larger, always run
  full. Default is full** — so the burden of proof sits on the subset, and the
  cheap direction to be wrong in is also the safe one.
- **"Certain" is evidence, not a feeling.** A subset run must be preceded by a
  stated **impact statement** — changed files, tests selected, and *why nothing
  else can be reached*. Restating the file list does not qualify; no statement
  means not certain, which means full. On top of that, a **mechanical
  disqualifier list** removes judgment wherever "might be bigger" is the
  honest answer: shared/global state, dependencies and lockfile, build/test/CI
  config or the harness itself, schema/migrations/shared fixtures, public
  contracts and shared types, cross-module refactor/rename/move/delete — and
  **any changed file with no entry in the test-impact map**, so a project that
  has not built a map always runs full. The relaxation only ever applies where
  the mapping is known, never where it is guessed.
- **Deliberately not built**: the drafted coin toss and `iteration % N`
  counter are gone. An LLM cannot roll a dice — asked to flip one it picks the
  answer that skips the slow run — and an undefined iteration boundary means
  the trigger silently never fires. A subset streak also cannot survive a
  commit, because every commit is full-gated. Below a measured ~90s full-suite
  runtime the assessment is skipped entirely and the suite is just run.
- **Wired in**: `06b-testing-qa.md` Rule 10's checkbox now says in place that
  the gate never moves; `06-implementation.md` test-first steps 3 and 4 name
  the loop/gate split; `SKILL.md` gains two anti-patterns (a subset run with no
  impact statement, and a subset run passed off as the Rule 10 checkbox) and
  the index count moves to 19 rules. Covered by
  `test/test-test-selection.mjs` (26 assertions), which includes a regression
  guard that **fails if the coin-toss or iteration-counter design ever returns**.

## [0.9.2] - 2026-10-04


- **`references/06i-completeness.md` — the completeness standard (P24, mandatory)**.
  Newer models increasingly ship work that *looks* finished: a function whose body is
  a placeholder, a screen populated with invented records, a report citing a limit
  nobody checked. Green tests do not catch it — the tests get written against the
  stub, so the fake looks verified. The reference states the core rule (**ship the
  real thing, or say out loud what is not real**), the banned patterns (`TODO` /
  `not implemented` / `coming soon` on a user-reachable path, fake or seed data the
  user reads as their own, invented facts stated as checked, silently deferred scope,
  built-but-never-wired, mocks in production paths, config nothing sets), the
  exceptions that must be **declared, never silent** (the user asked for a scaffold,
  an approved deferral, a fake at a test seam), how to prove it is real (exercise each
  part through the entry point the user will use and name that action in the delivery
  report), and a completeness DoD.
- **Wired in, not bolted on**: Phase 6 gains a mandatory read block and discipline
  rule 11; Phase 7 gains the completeness DoD check; the anti-pattern list gains six
  entries (stub wearing a name, fake data the user reads as their own, invented facts
  stated as fact, quietly deferred scope, stub presented as complete because its own
  tests pass, unexplained deliberate stub); the reference index marks 06i as always
  read. Proportionality holds — small work reads only the core rule and the DoD.

### Requires

- The enforcement side lives in **pi-vigilant 0.6.2**, which scans the files a
  session changed for stub / fabricated-data / fact-hole markers at final
  verification and puts the `file:line` evidence in front of the agent. The rule and
  the check are the same proposal: the agent must finish the work or state the
  discrepancy.


## [0.9.1] - 2026-10-03

### Fixed

- **Extension no longer loads on pi >= 1.0** — pi 1.0 changed the command
  contract to `registerCommand(name, { description, handler })`, where
  `handler(args: string, ctx)` returns void and user-visible output goes
  through `ctx.ui.notify()`. `/asf` and `/asf-approve` were registered as bare
  functions taking `(args: string[], ctx)` and returning their text, so pi
  1.0.1 refused to load the package at all:
  `Command "/asf" registered by extension ".../index.ts" must define handler()`.
  Both commands now use the options-object form; the argument string is split
  into subcommand + flags and every gate report is notified. Subcommand
  behaviour is unchanged.

### Tests

- The test harness mock now enforces the real `RegisteredCommand` contract
  (it accepted any shape before, which is how this shipped) and exposes
  `invokeCommand()`, which calls a registered command exactly as pi does and
  captures `ctx.ui.notify()` output.
- New `test/test-command-contract.mjs` (16 checks): contract enforcement with a
  negative control, arg-as-string parsing, case-insensitive subcommands,
  void return, notify-based output, no bare-function registration left.


## [0.9.0] - 2026-09-27


- **Indexed reference structure (P-index)** — SKILL.md now carries a reference
  index table (file → covers → read when) so the agent finds the right
  section on demand; each reference is a small single-concern doc with a
  "Read when / Skip when" header. Default context cost is unchanged (SKILL.md
  only); large work reads at most the 3–4 references its phase needs.
- **`references/06f-stability.md`** — stability patterns (timeouts, bounded
  retries, circuit breaker, bulkheads, bounded result sets, fail fast,
  graceful shutdown) + error-handling design rules + observability DoD for
  service-like deliverables (health endpoint, structured logs, correlation
  IDs, runbook) (P06, P08, P07).
- **`references/06g-test-design.md`** — risk-based test derivation
  (likelihood × impact, technique selection table) + determinism rules
  (P10, P11).
- **`references/06h-security.md`** — one-page threat model (trust boundaries,
  STRIDE, registry), ASVS 5.0-based DoD with chapter/level selection,
  supply-chain & secrets gates, and the agent/tool-surface chapter (P15,
  P16, P17, P18).

### Changed

- **05-plan.md** — PLAN.md template extended: Decisions (ADRs, P01), Quality
  requirements (ISO 25010 scenarios, P02), Architecture evaluation (ATAM-lite,
  P03), optional Views (P04).
- **04-adversarial.md** — added security lens (threat model) and architecture
  lens (ATAM-lite) applied on every review (P15, P03).
- **06c-code-quality.md** — deep-module principle (interface simpler than
  implementation, P05), code smells in 5 groups (P09), characterization
  baseline for refactoring untested code (P13).
- **06b-testing-qa.md** — Rule 16 determinism (flaky = defect, P11), Rule 17
  delivery report fields incl. not-tested register (P14), Rule 18
  escaped-defect feedback loop (P21); DoD extended with delivery-report,
  stability and security lines.
- **06e-code-health.md** — report-only depth metric (P05) + supply-chain
  (npm audit/osv-scanner) and secrets (gitleaks) gates with config (P17).
- **07-release.md** — verify-first now re-runs the dependency/security check
  before every release (P17 RV loop).
- **06-implementation.md** — drift self-correction: named anti-patterns,
  stop → revert → self-correct → continue, escalate only on genuine
  conflicts (P20).
- **06d-delegation.md** — Part 3: independent reviewer gate for large work
  (fresh-context hostile reviewer, blockers vs suggestions, autonomous
  triage, human only on genuine conflicts) (P19).
- **SKILL.md** — ASF self-modification policy: facts may be updated in the
  same change; standards change only via the review process (P22).
- **test/test-improvements.mjs** — new suite (84 checks) verifying the
  indexed structure and that each proposal landed in its designated file.
- **Configurable release policy (P23)** — `.asf-release.json` at the project
  root (optional): `when` (user-stated conditional rules: "when X is true,
  publish automatically; when Y is true, do this…") and `how` (user-stated
  instructions with all technical details that the ASF drives with judgment,
  not a deterministic command list). Default with no file = current stance
  (always send for final review); user definition takes precedence.
  **Test on publish / in production, if applicable — always** (package →
  clean-room registry install + observable end state; deployed app → prod
  smoke test). The ASF's own release procedure is codified via the same
  mechanism (repo `.asf-release.json`).

## [0.8.1] - 2026-09-25


- (describe changes for 0.8.1)


## [0.8.0] - 2026-09-12


- **Code Health Gate** — objective, configurable measurement of code
  convolution at three levels, replacing pure judgment with measurable
  thresholds (references/06e-code-health.md):
  - **function** — cyclomatic complexity (20), cognitive complexity (15),
    lines per function (50), nesting depth (4), parameters (3) via eslint
    (`--rule` flags, not the project's own config);
  - **module** — lines per file (300) via eslint, duplication (5% / min 5
    lines / 50 tokens) via jscpd, circular imports (any cycle = fail) via
    madge;
  - **architecture** — optional dependency-cruiser rules (off by default).
- **`/asf health`** — runs the gate and prints a `metric | value | threshold |
  status` table with a verdict; exit 1 when the gate fails. Flags: `--diff`
  (regression trend vs the committed baseline), `--update-baseline`, `--json`.
- **Gate 8 in `/asf verify`** — large work runs the code health gate after the
  M1 traceability matrix; block mode fails the gate, warn mode reports only.
- **`.asf-code-health.json`** — optional project config, merged over defaults
  (defaults ← project ← CLI). On/off at every level: master `enabled`,
  per-level, per-metric. `gate.mode` block|warn, `gate.scope` large|all|off,
  `missingTool` warn|fail, `toolTimeoutSeconds` (default 120s, Rule 15).
- **Committed baseline** — `.asf-code-health-baseline.json` is committed so the
  trend survives across machines/CI; `--diff` flags any regression.
- **Test suites** — `test/test-code-health.mjs` (73 checks: pure modules,
  pipeline triggers + non-triggers with fake tools, real-exec timeout,
  real-eslint integration) and `test/test-code-health-ext.mjs` (12 checks
  through the real `/asf health` + `/asf verify` command handlers with a real
  eslint).

## [0.7.0] - 2026-09-11


- **Absolute wait ceiling — 30 minutes (06b Rule 15)** — no single wait may
  exceed 30 min (1800s). Addresses the reported failure where tool calls waited
  forever for the system to react and the whole process kept hanging,
  especially during testing. The ceiling is a **backstop, never a substitute**
  for a real per-call bound: a 30s suite still gets ~120s, and a lone 1800s
  bound is treated as not having bounded anything. Hitting the ceiling means
  kill the wait and diagnose the blocking cause — it is a bug signal, not
  patience.
- **Explicit per-run waiver** — the ceiling can be disabled, but only
  deliberately and only for a **single run**: stated before running, with the
  reason and a finite larger bound. A waiver does not persist, does not carry
  over, and resets immediately afterwards. Blanket/standing waivers are
  disallowed; repeated need for waivers is a setup defect to report (Rule 11).
- **"Every waiting call carries its own explicit timeout"** — makes the rule
  cover *every* tool call or command that waits on the system, not just the
  obviously slow ones, with testing called out as the highest-risk area
  (harnesses, servers, daemons, browsers hanging on ports, locks and prompts).
  Bounds are sized from the stated expected duration with headroom.
- New Definition-of-Done item for the ceiling; ceiling applies at **both
  scales** (small work is not exempt).
- **Durable test suite in `test/`** — the ASF suites were previously only in
  `/tmp` and would have been lost. `npm test` now runs 67 checks (timeouts,
  ceiling, delegation, docs-rule) against the real shipped skill text;
  `test/setup.sh` prepares the jiti harness against the installed pi.

### Verification

- 67/67 checks pass (`npm test`): 13 timeouts, 17 ceiling, 19 delegation,
  18 docs-rule.
- The 17 new ceiling checks were confirmed to **fail 11/17 on the pre-change
  text** before implementation, proving they assert real content.
- SKILL.md YAML frontmatter re-verified as parsing (pi silently skips skills
  with malformed frontmatter).


## [0.6.1] - 2026-08-28

### Removed

- **pi-intercom is no longer a dependency** (reversal of the 0.4.0 addition,
  per user decision): removed from `dependencies` in package.json and from the
  runtime dependency check — `/asf` summary is back to the four required
  packages (pi-vigilant, pi-smart-web-search, pi-smart-fetch, pi-aia-browser).
  ASF works fully without it; intercom is documented as an **optional** tool
  (`pi install npm:pi-intercom`) in the README, 06d-delegation.md, and the
  SKILL.md delegation note. Rationale: a hard dependency broke the workspace
  installer's `--skip=pi-intercom` semantics (npm pulled it back in via
  pi-aia-asf), and delegation is a nice-to-have, not a requirement.

## [0.6.0] - 2026-08-28


- **06c Rule 9 — Documents are code: refactor them when they outgrow
  editability** (new mandatory rule, Ai Applied tenet): when a document starts
  causing writing/editing issues (edit-tool matching failures, truncation,
  multi-topic bloat, every change touching the same big file), it is time to
  refactor it — split by topic, keep the parent as an index/map, keep
  cross-references exact, preserve content (Rule 8 applied to documents),
  verify, and refactor before it hurts rather than after.
- **Wiring**: 06c "Where this applies" (Phase 6 + Phase 7), 06c anti-patterns
  (letting a document grow until edits break; wall-of-prose SKILL.md), SKILL.md
  Phase 6 note, Phase 7 modularity DoD (documents too), SKILL.md anti-pattern,
  and the reference index (now 9 rules).

## [0.5.0] - 2026-08-28


- **06b Rule 15 — bound every long-running operation** (new mandatory QA rule):
  state the expected duration before running any long command (package installs,
  platform/test-harness startup, browser/daemon launches, full suites); ALWAYS
  wrap it in a hard timeout (`timeout N …` / tool timeout parameter); exceeding
  the bound is a bug signal — kill and diagnose the root cause; if the bound
  proves too short, raise it deliberately with a reason. Rooted in the user
  report of package hangs lasting up to 50,000 seconds with the agent waiting
  idle. Added to the Rule 10 definition-of-done checklist.
- **SKILL.md discipline rule 6 — Bounded waits — ALWAYS** (renumbered rules
  7–10): the same rule at the phase level, with the 50,000-second hang as the
  anti-example.
- **07-release.md**: "Verify first" step now requires every long-running
  verification command to have run under an explicit timeout with a stated
  expected duration.

## [0.4.0] - 2026-08-28


- **Delegation reference `references/06d-delegation.md`** — codifies the two
  delegation mechanisms available to ASF work: **intercom** (message another
  live pi session that owns relevant context — `list` first, say what you want
  back, treat peer findings as evidence, not proof) and **subagents** (spawn an
  isolated `pi -p` process when the OUTCOME matters more than the trace — scoped
  codebase research, independent parallel fixes, fresh-perspective review).
- **Two verified hard limits, backed by experiment** (both documented as
  anti-patterns in SKILL.md):
  - **Never run parallel subagents against the same file.** Tested: 4 concurrent
    whole-file writers left only 1 of 4 edits, silently, all exiting 0 — the
    no-mutual-dependencies rule is enforced by physics, not preference.
  - **Exit code 0 does not mean success.** Tested: a subagent asked to read a
    non-existent file exited 0. Always validate the returned output.
- **`pi-intercom` as a declared dependency** (`dependencies` in package.json,
  `^0.10.1`) — `npm install` pulls it in. Intentionally **not bundled**: a
  bundled copy conflicts with a top-level `pi install npm:pi-intercom`
  (tool-name collision, verified), so the tool must be installed top-level to
  register. Added to the ASF runtime dependency check (`/asf` summary now lists
  all five: pi-vigilant, pi-smart-web-search, pi-smart-fetch, pi-aia-browser,
  pi-intercom).
- **SKILL.md wiring** — Phase 6 delegation note, reference index entry, and
  three new anti-patterns (same-file parallel subagents, trusting subagent exit
  codes/self-reports, re-deriving context another live session already has).

### Changed

- README dependencies table now lists pi-intercom with the not-bundled rationale.

## [0.3.0] - 2026-08-25


- **Mechanical spec-to-code traceability gate in `/asf verify`** (large work
  only) — reads the shared spec-memory task and validates every `met` spec's
  trace (`outcome → codePath → testFile + assertion`); `testFile` must exist
  and `assertion` must appear in it. Outputs a traceability matrix with
  PASS/FAIL rows and refuses delivery on FAIL (`GATE NOT PASSED`). Small work
  keeps the checklist only — no mechanical gate (scale proportionality).
- **New QA rules (06b-testing-qa.md)**: Rule 12 — test the operator-facing
  outcome, not the machinery (Betamaxx dead-code failure); Rule 13 — nothing
  is delivered until consumed by a surface (UI or API); Rule 14 — every
  feature spec ships an E2E behavioral test through the real entry point.
  Rule 9 extended for silent async paths; Rule 10 DoD extended (traceability,
  consumed-by-surface, E2E).
- **M4 — challenge approved designs during implementation** (06-implementation.md):
  product tension → resolve with the user before implementing.
- **M5 — the delivery log is a claim; the code is the evidence**: trace the
  actual code path before marking anything delivered.
- **M6 — external planning docs are specs, not ground truth** (01-intake.md +
  SKILL.md Phase 1/3): locate IMPROVEMENT-PLAN.md / PLAN.md / requirements
  docs / delivery logs / tickets, ingest every actionable item as a captured
  spec; their ✅ markers are claims, not evidence.
- **Adversarial traceability lens** (04-adversarial.md): operator-facing
  outcome + code path + where dead wiring hides.
- **PLAN.md traceability matrix** (05-plan.md): spec → outcome → code path →
  test.
- DoD checklist extended; anti-patterns added (delivery-log trust, machinery
  without a surface, unit tests as wiring proof, external plan checkmarks,
  literal implementation of tension-creating specs).

### Changed

- `/asf verify` output now shows scale and, for large work, the mechanical
  traceability matrix before the DoD checklist.

### Requires

- pi-vigilant 0.1.3+ (provides the `trace` field on specs).


## [0.2.2] - 2026-08-14


- **Mandatory modularity & maintainability standard** (`references/06c-code-quality.md`) — 8 rules distilled from Bruno's Tunnel-project philosophy (small well-readable modules plugged in where needed; one authoritative implementation for shared functionality with a single escalation path; no hardcoding — config-driven; fully testable outside the host then integrated verbatim, same modules in tests and production; refactor what is too complex to understand; layered with clear one-way boundaries and an architecture writeup; full I/O debug logging with replay of stored data; nothing may break existing functionality) and reinforced by external research (SSOT, testability as design property, ports-and-adapters seams).

### Changed

- **Phase 6** now requires reading `06c-code-quality.md` before structuring code; **Phase 7** verification includes the modularity DoD (no duplicated shared logic, no hardcoded config values, standalone-tested modules, architecture writeup, existing functionality green).
- **Phase 4** adversarial analysis gains a code-quality lens (duplication, single escalation path, standalone testability, hardcoded values); **Phase 5** PLAN.md architecture section now requires the SSOT map, layering rules, and standalone-testability notes.
- Anti-patterns extended: god-objects, copy-pasted shared logic, test copies of modules, hardcoding, per-caller escalation logic, untestable-standalone modules, behavior-breaking refactors.


## [0.2.1] - 2026-08-14


- **Scale-based flow.** Every ASF activation is now classified **small** or **large**:
  - **Small** (small features, minor bugfixes, small refactors) — runs **automatically**: no intake question barrage (at most one clarifying question), no research, no adversarial gate, no PLAN.md, no approval. State the intent, capture specs silently, implement test-first, verify, deliver.
  - **Large** (new projects, significant features, major bugfixes, architectural refactors) — full gated flow unchanged: intake → research → specs → adversarial → PLAN.md → **explicit approval** → implementation → verification.
  - When in doubt, **default to small and start working**; re-classify upward if the work grows.
- **`/asf small`** command — starts a small session directly in implementation phase. `/asf status` now shows the scale (`automatic — no gates` for small).

### Changed

- All gates (1–5) explicitly apply to large work only; Phase 2 (research) and Phase 5 (PLAN.md + approval) are skipped entirely for small work.
- References `01-intake`, `04-adversarial`, `05-plan` annotated with the scale rule.
- Anti-patterns: no question barrage or PLAN.md/approval demand for small work; when in doubt, start small.


## [0.2.0] - 2026-08-14


- **Mandatory testing & QA standard** (`references/06b-testing-qa.md`) — 11 rules distilled from real shipped-broken failures: test the packaged artifact (not just source), assert the observable end state, probe for silent failures, read the actual error before editing, clean-room verification against stale caches, a regression test for every bug fixed, test triggers *and* non-triggers, state-machine deadlock tests, mandatory browser testing for web surfaces, a definition-of-done checklist, and honest reporting.
- **`/asf verify`** — an explicit definition-of-done gate that itemises the 9 required checks, points at the QA standard, and forbids self-certifying unverifiable specs.

### Changed

- Phase 6 and Phase 7 of the skill now require the QA standard; Phase 7 additionally requires verifying the packaged artifact and the observable end state, plus honest reporting of skipped or inconclusive checks.
- Anti-patterns extended: shipping without inspecting the packaged file list, treating "no error" as success, verifying against a stale install, guessing before reading the error, fixing without a regression test, and claiming assumed verification.

### Fixed

- **`/asf-approve` rubber-stamped Gate 5.** It marked the plan approved even when no `PLAN.md` existed — approving a plan the user had never seen. It now refuses unless `PLAN.md` is present, and advances the phase to implementation on success.


## [0.1.1] - 2026-08-14

### Fixed

- **The `aia-asf` skill was never loaded.** Its YAML frontmatter description contained an unquoted colon (`The flow is: classify the work...`); a colon followed by a space starts a mapping in YAML, so the frontmatter failed to parse and pi silently skipped the skill. The extension's `/asf` commands worked, but the workflow skill itself was unavailable. The description is now a YAML block scalar with no inline colon.



- Initial release of the Ai Applied Agentic Software Factory.
- ASF skill with 8 gated phases: classify, intake, research, specs, adversarial analysis, plan (approval gate), test-first implementation, verification & delivery.
- Per-phase reference guides (intake question bank, research playbook, adversarial checklist, PLAN.md template, implementation discipline, release workflow).
- `/asf` commands: new, feature, bugfix, refactor, status, approve, abort.
- Per-project phase state tracking in `~/.pi/agent/skills/aia-asf/projects/<project>/state.json`.
- Dependency checks at startup and on `/asf` (pi-vigilant, pi-smart-web-search, pi-smart-fetch, pi-aia-browser).
- Specs shared with pi-vigilant via `capture_spec` / `get_task_specs` / `update_spec_status`.
- Strict codebase isolation rule (project never touches other repos unless the user says so).
- Mandatory pi-aia-browser testing for any web interface.
- Release workflow: prepare version + CHANGELOG + tag + push; publishing always requires explicit user approval.
