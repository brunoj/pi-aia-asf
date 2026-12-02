/**
 * What a shell will actually execute, with the data removed.
 *
 * Every command-matching gate used to test the raw command string, which made
 * data indistinguishable from code. Two false positives came from that, both
 * observed rather than imagined:
 *
 *   - a bare heredoc that merely MENTIONED a source path counted as a write
 *     (`cat <<'EOF' ... see lib/foo.ts ... EOF`), so a run that changed nothing
 *     was steered toward tests for work it never did (fixed narrowly in 0.21.10);
 *   - a `node -e` script whose SOURCE TEXT contained the words "npx vitest run"
 *     was steered as a test subset. No test ran. The gate fired on its own
 *     documentation.
 *
 * The narrow fixes were special cases of one mistake: matching text instead of
 * matching commands. This module is the general fix — quoted strings, heredoc
 * bodies and comments are data, and are removed before any gate looks.
 *
 * Two things are NOT data and are kept, because a shell really does run them:
 *   - the argument of `sh -c` / `bash -c` (parsed recursively)
 *   - a heredoc body fed to a shell (`bash <<EOF`), for the same reason
 *
 * Deliberately conservative in one direction: a missed match is a gate that does
 * not fire (the completion gate still holds the floor), while a false match is a
 * steer the agent cannot act on — the loop this module exists to end.
 */

/** A quoted string is data. Handles escaped quotes inside each form. */
const QUOTED = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g;

/** A heredoc body is stdin. The delimiter line itself stays, so `cat > x.ts` survives. */
const HEREDOC_BODY = /<<[-~]?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?\n\2(?=\s|$)/g;

/** A shell comment is not a command. */
const COMMENT = /(^|\s)#[^\n]*/g;

/** `sh -c '...'` / `bash -c "..."` — the argument IS a command. */
const SHELL_C = /(?:^|[\s;&|(])(?:ba|z|k|da)?sh\s+-c\s+(['"])([\s\S]*?)\1/g;

/** Depth bound: a command cannot nest shells forever, and neither may we. */
const MAX_DEPTH = 3;

/**
 * How an agent states the impact area of a subset run.
 *
 * Shared so the gate that demands it and the record that notes it cannot drift:
 * the gate used to read a flag nothing ever set, so its steer named an exit with
 * no mechanism behind it. The declaration is a shell prefix (`ASF_IMPACT=billing`)
 * or a comment (`# impact: billing`), and it is read from the RAW command because
 * a comment is stripped by `executedText`.
 */
export const IMPACT_DECLARED = /\bASF_IMPACT=\S+|#\s*impact:\s*\S+/i;

/**
 * Strip the data from one command level.
 *
 * Order matters: heredoc bodies first (they may contain quotes that would
 * otherwise pair with a quote outside them), then quoted strings, then comments.
 */
export function stripData(text) {
  let out = String(text || "");
  out = out.replace(HEREDOC_BODY, " ");
  out = out.replace(QUOTED, " ");
  out = out.replace(COMMENT, " ");
  return out;
}

/** The arguments of every `sh -c` in this text, in source order. */
export function shellCArgs(text) {
  const out = [];
  const raw = String(text || "");
  SHELL_C.lastIndex = 0;
  let m;
  while ((m = SHELL_C.exec(raw))) out.push(m[2]);
  return out;
}

/**
 * The command segments of a shell line, in the order the shell runs them.
 *
 * A shell runs the FIRST word of each segment. `node -e 'x = "git push"'` runs node
 * and passes it an argument; `cd x && git push` runs git. A pattern that matches
 * anywhere in the text cannot tell them apart, and the push gate fired on the first
 * shape repeatedly — blocking edits whose heredoc merely mentioned the words. A gate
 * that cannot tell text from an action blocks the wrong thing.
 */
export function commandSegments(text) {
  return String(text || "")
    .split(/&&|\|\||[;|&\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * The text a gate should match against.
 *
 * Returns the stripped top-level command plus the stripped body of every nested
 * `sh -c`, joined by newlines. A gate that matches on this cannot fire on data.
 */
export function executedText(command, depth = 0) {
  const raw = String(command || "");
  if (!raw) return "";
  const parts = [stripData(raw)];
  if (depth < MAX_DEPTH) {
    for (const inner of shellCArgs(raw)) parts.push(executedText(inner, depth + 1));
  }
  return parts.join("\n");
}
