/**
 * Software-work detection — the trigger that makes ASF an active process.
 *
 * The first draft of this detector watched `edit`/`write` only, inside a git work
 * tree, at the second such call. A bypass audit of the traces
 * (`~/asf-trace-research/bypass-audit.mjs`, output `bypass.txt`) found what that
 * would have missed:
 *
 *   - **117 `.sh` mutations** outside the planned extension list (also absent:
 *     C#, Scala, Dart, Zig, Elixir, Lua, protobuf, GraphQL, Makefile);
 *   - **194 bash commands** matched as source writes an edit/write detector never
 *     sees. That count came from a deliberately loose regex and its samples
 *     include read-only commands and scratch files, so it is an upper bound, not
 *     a measurement; the shipped detector is stricter (see bashWritesSource).
 *
 * So: bash is inspected for write constructs, the language list is widened, the
 * git requirement is dropped (a repo-less directory is still software work — the
 * git-specific gates simply do not apply there), and activation happens on the
 * **first** source mutation, because "at all times" cannot be satisfied by a
 * threshold. Noise is handled by `/asf passive`, not by ignoring work.
 */

/**
 * Source and ships-config.
 *
 * The code extensions come from `lib/code-health/languages.mjs` — ONE list, so the
 * languages ASF can see no longer depend on which file you ask. This module used to
 * carry its own, which is how a Go project could be source here and invisible to the
 * scanners. The config extensions are the second half: a build file is not a
 * programming language but changing it changes what the tests run.
 */
const CONFIG_EXT = [
  "json", "jsonc", "toml", "yaml", "yml", "tf", "tfvars", "hcl",
  "gradle", "cmake", "mk", "pkl",
];
const SOURCE_EXT = [...CODE_EXT, ...CONFIG_EXT];
const SOURCE_EXT_RE = new RegExp(`\\.(${SOURCE_EXT.join("|")})$`, "i");
const SPECIAL_FILES = /^(dockerfile|makefile|gemfile|rakefile|justfile|guardfile|cmakelists\.txt|meson\.build|procfile|containerfile)$/i;

// One definition of "what the shell runs", shared with the tool_call blockers.
import { executedText } from "./gates/shell-text.mjs";
import { matchesAny } from "./decisions/glob.mjs";
import { CODE_EXT } from "./code-health/languages.mjs";

/** Generated, vendored and dependency trees are not anyone's source. */
const SKIP_RE = new RegExp(
  [
    "node_modules", "[/\\\\]dist[/\\\\]", "[/\\\\]build[/\\\\]", "[/\\\\]out[/\\\\]",
    "[/\\\\]target[/\\\\]", "[/\\\\]vendor[/\\\\]", "[/\\\\]\\.venv[/\\\\]",
    "(^|[/\\\\])\\.git[/\\\\]", "[/\\\\]__pycache__[/\\\\]",
    // ASF's own directory is bookkeeping, not source: decisions, state, reports, the
    // health baseline and the store declaration are ASF's records ABOUT the project.
    // They used to count as source because they are `.json`, so editing a decision
    // record armed a run and demanded a test run for a file no test can exercise.
    //
    // ADR-0017 — a source write ARMS a run and a claim OPENS one. Bookkeeping is not a
    // source write at all: it is the record OF the work, and treating it as a mutation
    // made the record of a claim look like the work the claim had to prove.
    "(^|[/\\\\])\\.asf[/\\\\]",
    "(^|[/\\\\])\\.bmx-",
    "package-lock\\.json", "yarn\\.lock", "pnpm-lock\\.yaml", "cargo\\.lock",
    "composer\\.lock", "poetry\\.lock", "\\.min\\.(js|css)$", "\\.pyc$",
    "\\.snap$", "[/\\\\]coverage[/\\\\]",
  ].join("|"),
  "i",
);

/** Scratch probes are not software work; they are a shell being thought with. */
// Scratch: tmp-prefixed dirs/files, and loose files directly in /tmp or
// /var/tmp (a project directory UNDER /tmp is real work and stays source).
const SCRATCH_RE = /(^|[/\\])\.?tmp[-.][\w.-]*[/\\]|[/\\]\.?tmp[-.][\w.-]*$|^\/(var\/)?tmp\/[^/]+$/i;

const MUTATING_TOOLS = new Set(["edit", "write", "multiedit", "multi_edit", "notebook-edit", "apply_patch", "str_replace_editor"]);

/**
 * Is this path source (or ships-config)? Docs, notes and assets are deliberately
 * excluded: a session that only writes markdown is not developing software.
 *
 * `exclude` is the project's declared `gate.source.exclude` (see docs/source-scope.md).
 * This function answers "would a programmer write this file?", which is the right
 * question for *opening* a run. It is the wrong question for the completion gate,
 * which needs "can the suite tell whether this file is correct?" — an operational
 * deploy script is source by extension and invisible to the suite, so a project may
 * declare it out of scope. Excluded paths are still touched; they just do not set
 * `sourceMutated`.
 */
export function isSourcePath(p, exclude = [], root = null) {
  if (typeof p !== "string" || !p) return false;
  const clean = p.split(/[?#]/)[0].replace(/["'`]+$/g, "");
  if (!clean || SKIP_RE.test(clean) || SCRATCH_RE.test(clean)) return false;
  if (isExcluded(clean, exclude, root)) return false;
  const base = clean.split(/[/\\]/).pop() || clean;
  if (SPECIAL_FILES.test(base)) return true;
  if (/\.(md|markdown|txt|rst|adoc|png|jpe?g|gif|svg|webp|ico|mp4|webm|pdf|lock)$/i.test(base)) return false;
  return SOURCE_EXT_RE.test(base);
}

/**
 * The path relative to the project root, or null when it is outside it.
 *
 * An exclusion is a statement about the project's own layout, so a path outside the
 * root cannot be covered by it — `../other/lib/x.ts` is somebody else's source.
 */
function projectRelative(p, root) {
  const clean = String(p || "").replace(/^\.\//, "");
  if (!root) return clean.replace(/^\/+/, "");
  const r = String(root).replace(/\/+$/, "");
  if (!r) return clean.replace(/^\/+/, "");
  if (clean === r) return "";
  if (clean.startsWith(`${r}/`)) return clean.slice(r.length + 1);
  // A relative path is already project-relative; an absolute one that is not under
  // the root is outside the project, and so is a relative escape (`../other/x.ts`).
  if (clean.startsWith("/") || clean === ".." || clean.startsWith("../")) return null;
  return clean;
}

/**
 * Does the project declare this path out of its suite's scope?
 *
 * Returns false for anything outside the project root, so a glob can never reach
 * into a sibling checkout.
 */
export function isExcluded(p, exclude, root = null) {
  if (!Array.isArray(exclude) || !exclude.length) return false;
  const rel = projectRelative(p, root);
  return rel !== null && rel !== "" && matchesAny(rel, exclude);
}

/** A path-looking token in a command that ends in a source extension. */
function commandTouchesSource(cmd, exclude = [], root = null) {
  const m = cmd.match(/[\w./\\~$-]+\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|java|kt|kts|c|cpp|cc|h|hpp|cs|rb|php|swift|dart|zig|ex|exs|lua|sql|proto|graphql|vue|svelte|json|yaml|yml|toml|tf|sh|bash|gradle|mk)\b/i);
  return !!m && !SKIP_RE.test(m[0]) && !SCRATCH_RE.test(m[0]) && !isExcluded(m[0], exclude, root);
}

/**
 * Write constructs a shell uses to create or change source without an edit tool.
 * Each branch is a real form seen in the corpus, not a guess:
 * `cat > x.js <<'EOF'`, `python3 - <<'PY' ... open(p,'w')`, `sed -i`, `printf >`,
 * `tee`, `patch`, `git apply`, `node -e writeFileSync`, `cp/mv/install` to source.
 */
const WRITE_CONSTRUCTS = [
  // A bare heredoc is NOT a write: `cat <<'EOF'` only feeds stdin, and a heredoc
  // that merely MENTIONS a source path (`cat <<'EOF' ... see lib/foo.ts ... EOF`)
  // was counted as a source mutation. That false positive set `sourceMutated` on
  // runs that changed nothing, and the completion gate then demanded tests for
  // work that never happened. Every real heredoc write is caught below by the
  // construct that actually writes: `cat > x.ts <<EOF` by redirect, `tee x.ts
  // <<EOF` by tee, `python3 - <<PY` by scripted edit's needsWrite.
  // `> path.ts` / `>> path.ts`, allowing quotes and ~/$HOME starts
  { re: /(^|[^0-9<>])>{1,2}\s*["']?[^\s|&;)]+\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|c|cpp|cs|rb|php|swift|json|ya?ml|toml|sh|sql|proto|vue|svelte)\b/i, why: "redirect" },
  { re: /\btee\b[^\n|;&]*\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|c|cpp|rb|php|json|ya?ml|toml|sh)\b/i, why: "tee" },
  { re: /\bsed\b[^\n|;&]*\s-i\b/i, why: "sed -i" },
  { re: /\bgit\s+apply\b|\bpatch\b\s+-p/i, why: "patch" },
  { re: /\b(python3?|perl|ruby|node|deno|bun)\b[^\n]*(-c\s|-<<|<<)/i, why: "scripted edit", needsWrite: /open\s*\([^)]*["'][wa]|writeFileSync|appendFileSync|write_text|>>\s*["']|\.write\s*\(/i },
  { re: /(^|\|\||&&|;)\s*(cp|mv|install)\b[^\n|;&]*\.(ts|tsx|js|jsx|py|go|rs|c|cpp|rb|php|json|ya?ml|toml|sh)\b/i, why: "cp/mv/install to source" },
];

/**
 * Does this bash command write source?
 *
 * Deliberately conservative in one direction only: it must not fire on
 * `grep`, `ls`, `cat` of a file, or a test run. That is why every branch needs an
 * actual write construct *and* a source path (the audit's loose regex matched
 * read-only commands too — that version is not what ships).
 */
export function bashWritesSource(cmd, exclude = [], root = null) {
  if (typeof cmd !== "string" || cmd.length < 4) return { writes: false };
  if (SKIP_RE.test(cmd)) return { writes: false };
  // Match what the shell RUNS. A quoted string is data: `echo "see lib/foo.ts" >
  // /tmp/notes.txt` writes a note, not source, and used to count as a mutation
  // because the path appeared in the text.
  const executed = executedText(cmd);
  for (const w of WRITE_CONSTRUCTS) {
    // A scripted edit carries its payload inside the quoted argument, so the
    // construct AND the write it performs are both in the raw text; every other
    // construct writes through the shell itself and is judged on what the shell
    // actually runs.
    const text = w.needsWrite ? cmd : executed;
    if (!w.re.test(text)) continue;
    if (w.needsWrite && !w.needsWrite.test(text)) continue;
    if (!commandTouchesSource(text, exclude, root)) continue;
    return { writes: true, via: w.why };
  }
  return { writes: false };
}

/**
 * A hand-spawned pi worker with extensions OFF and write-capable tools.
 *
 * Such a worker edits source with no ASF in its process, so its edits are
 * invisible to every gate here. It is not refused (delegation is legitimate);
 * it is counted as a source mutation of the PARENT run, so the parent's
 * completion floor — a passing test run — still applies to what it wrote.
 * Read-only workers (`-t read,grep,find,ls`, the documented reviewer fallback)
 * are not mutations and are left alone.
 */
export function delegatesUnguardedWrites(cmd) {
  if (typeof cmd !== "string") return false;
  if (!/(^|[\s;&|(])pi\s+(?:[^\n|;&]*\s)?(-p|--print|--mode\s+json)\b/.test(cmd) && !/(^|[\s;&|(])pi\s+-p\b/.test(cmd)) return false;
  if (!/(\s|^)(--no-extensions|-ne)\b/.test(cmd)) return false;
  const tools = cmd.match(/(?:\s)(?:-t|--tools)\s+["']?([\w,\s-]+?)["']?(?=\s+-|\s*$|\s+["'])/);
  if (!tools) return true; // default tool set includes edit, write and bash
  return /\b(edit|write|bash|multiedit|powershell)\b/i.test(tools[1]);
}

/**
 * Classify one tool call.
 * @param {string} toolName
 * @param {object} input
 * @param {{exclude?: string[], root?: string|null}} [opts]  the project's declared
 *   `gate.source.exclude` and the root those globs are relative to
 * @returns {{mutates: boolean, source: boolean, path: string|null, via: string|null}}
 */
export function classifyToolCall(toolName, input, opts = {}) {
  const name = String(toolName || "").toLowerCase();
  const inp = input && typeof input === "object" ? input : {};
  const path = typeof inp.path === "string" ? inp.path : typeof inp.file_path === "string" ? inp.file_path : null;
  const exclude = Array.isArray(opts.exclude) ? opts.exclude : [];
  const root = opts.root ?? null;

  if (MUTATING_TOOLS.has(name)) {
    return { mutates: true, source: isSourcePath(path, exclude, root), path, via: "tool" };
  }
  if (name === "bash" || name === "powershell") {
    const cmd = typeof inp.command === "string" ? inp.command : "";
    if (delegatesUnguardedWrites(cmd)) {
      return { mutates: true, source: true, path: null, via: "bash:unguarded-worker" };
    }
    const w = bashWritesSource(cmd, exclude, root);
    return { mutates: w.writes, source: w.writes, path: null, via: w.writes ? `bash:${w.via}` : null };
  }
  return { mutates: false, source: false, path: null, via: null };
}

/**
 * Should this call open an ASF run?
 *
 * **Enforcement attaches to a CLAIM, not to a write (ADR-0017).** This used to open a run
 * on the first source mutation, which meant research that wrote a throwaway probe script
 * was gated like a release: full suite, health gate, run_complete. That is not software
 * delivery, and treating it as such made ASF demand proof for questions.
 *
 * A claim is something that says "this is a deliverable": running the project's test
 * suite, an explicit `/asf` start, or `run_complete`. A bare write only ARMS the run —
 * the mutation is recorded so the run a real claim opens still knows what changed.
 *
 * @param {object} o
 * @param {{mutates:boolean,source:boolean}} o.call       classifyToolCall() result
 * @param {object|null} o.activeRun                       state.current, or null
 * @param {string|null} [o.passiveRunId]                  the run the PO marked passive
 * @param {boolean} [o.claim]                             this call claims a deliverable
 */
export function activationDecision({ call, activeRun, passiveRunId = null, claim = false } = {}) {
  if (!call || !call.mutates || !call.source) return { activate: false };
  if (activeRun && activeRun.phase && activeRun.phase !== "none") {
    if (passiveRunId && activeRun.runId === passiveRunId) return { activate: false, reason: "passive" };
    return { activate: false, reason: "already-active" };
  }
  // A run that was closed (phase none) is not a reason to stay passive: the next
  // piece of software work re-arms ASF. Passive silences *this* run, never the
  // project — otherwise one `/asf passive` at 09:00 would disable enforcement for
  // the rest of the day's real work.
  if (!claim) return { activate: false, reason: "write" };
  return { activate: true };
}

