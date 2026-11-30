# Source scope — what counts as a source change

## The problem

`isSourcePath` answers **"would a programmer write this file?"** It is an extension
list: `.ts`, `.js`, `.sh`, `.json`, and so on. It does not answer the question the
completion gate actually needs, which is **"can the suite tell whether this file is
correct?"**

For application source those two questions agree. For an operational script they do
not. A ticket-scoped deploy script (`.deploy-0567.sh`, `.bmx-0567-verify.js`) is
written by a programmer and is source by extension, but the platform suite never
imports it. So the gate demanded a full suite run — 30 minutes — that validated
nothing about the change. Observed live: four deploy scripts, one full suite, zero
signal.

That is not a bug in the gate's reasoning; it is a proxy that is wrong for a class of
file. The gate's statement ("the green predates the newest commit") was true. Its
implication ("therefore you must re-run the suite") was not.

## The rule

A project may declare what its suite covers:

```json
{
  "gate.source.exclude": [".deploy-*.sh", ".bmx-*.js", "scripts/ops/**"]
}
```

Globs are project-relative and use the same matcher as the decision register
(`lib/decisions/glob.mjs`), so `*` does not cross a directory and `**` does.

A path matching one is still **touched**: it appears in `filesTouched`, in the run
card, and in the evidence trail. It simply does not set `sourceMutated`, so it does
not open a run and does not demand a suite run.

## The guards

An exclusion list is a bypass surface, so two things keep it a declaration rather
than an escape:

1. **`.asf/config.json` is itself a source path.** `.json` is a source extension and
   `.asf/` is not skipped, so editing the config is a source mutation. Adding an
   exclusion therefore cannot escape the gate for the run that adds it — that run
   still owes a suite run. It only helps the next run.
2. **The exclusion is reported every run.** The run card names what is out of scope,
   so a human reading the card sees it. A silent exclusion is the failure mode this
   guard exists to prevent.

## What it does not do

- **It does not widen the scale floor.** ADR-0004 says an unscaled run is judged
  `small` and the default can only narrow, never widen. Excluding a file from the
  source gate narrows what the gate demands; it never raises the floor for anything
  else.
- **It does not bypass the completion gate for real source.** Excluding `src/**`
  would, and that is a visible, durable, human-reviewable act — the same class as
  `gate.mode: warn` and `gate.block.pushGate`, which already exist. The difference is
  that this one is per-glob rather than one switch, which is why it is reported.
- **It does not make the suite cover the excluded file.** The suite still cannot see
  it. The exclusion says so out loud instead of pretending a 30-minute run proved
  something.

## Where it lives

- `lib/gates/config.mjs` — `sourceExclusions(projectDir)`, the one reader (the
  activation observer and the run card must agree, so there is one copy).
- `lib/activation.mjs` — `isExcluded(path, globs, root)`, `isSourcePath(p, exclude,
  root)`, `bashWritesSource(cmd, exclude, root)`, `classifyToolCall(name, input,
  { exclude, root })`. The matcher is `lib/decisions/glob.mjs`, the same one the
  decision register uses.
- `lib/extension/handlers/tool-call.ts` — `observeActivation` reads the config of the
  project the path belongs to (not the session workspace) and, for an excluded path,
  calls `noteOutOfScope` instead of marking the run mutated.
- `lib/run-card.mjs` — the `sourceExcluded` line, in `body` so the byte-ceiling
  fallbacks never drop it.

## Tests

`test/test-source-scope.mjs` (30 checks) pins the matcher, the guards, and the
negative cases: an excluded path is still touched, an unexcluded source path still
sets `sourceMutated`, a config edit is still a source change, and a `**` glob cannot
reach a sibling checkout or a `../` escape. Per ADR-0002 the suite runs under
`ASF_STATE_ROOT`, so none of it writes a developer's live run state.
