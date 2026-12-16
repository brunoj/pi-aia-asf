/**
 * The character-level lexer the store scanners share.
 *
 * It lives here rather than in `index-coverage.mjs` because it is not about index
 * coverage: it is the one place that knows what a comment, a string and a regex look
 * like in source text, and three scanners depend on that answer being the same.
 *
 * ADR-0012 — a store edit owes a measurement whose levels are computed from the code, so
 * the code has to be read correctly. A scanner that mis-pairs a quote reports a table
 * that does not exist, and a measurement built on it is not a measurement of the store.
 *
 * The failure it exists to prevent: `stringLiterals` did not skip regex literals, so
 * `/^```/.test(l)` put three backticks into the walk, every quote after it was paired
 * wrong, and the "literal" that came out was 2,020 characters of real code and comments.
 * `sqlReads` then found `FROM both` in the prose and reported a table named "both". A
 * desynchronised scanner does not produce one wrong answer; it produces garbage for the
 * rest of the file.
 */

/**
 * Words after which a `/` starts a regex rather than a division. `return /re/` is a
 * regex; `a / b` is a division. The previous character alone cannot tell them apart —
 * `return` ends in an identifier character, exactly like a variable name — so the
 * preceding word is the signal.
 */
const REGEX_PREV_WORDS = new Set([
  "return", "typeof", "case", "in", "of", "delete", "void", "instanceof",
  "new", "do", "else", "yield", "await", "throw",
]);

/** Characters after which a `/` starts a regex: an expression is expected here. */
const REGEX_PREV_CHARS = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);

/**
 * Is the `/` at `i` the start of a regex literal, or a division?
 *
 * A heuristic, not a parser: JavaScript's grammar is not regular and `/` is genuinely
 * ambiguous without one. It is deliberately conservative — when it cannot tell, it says
 * "division", because a missed regex only costs a literal that was not found, while a
 * false regex would swallow real code.
 */
function looksLikeRegexStart(text, i) {
  let j = i - 1;
  while (j >= 0 && /\s/.test(text[j])) j--;
  if (j < 0) return true;
  const prev = text[j];
  if (REGEX_PREV_CHARS.has(prev)) return true;
  if (!/[A-Za-z0-9_$]/.test(prev)) return false;
  let k = j;
  while (k >= 0 && /[A-Za-z0-9_$]/.test(text[k])) k--;
  return REGEX_PREV_WORDS.has(text.slice(k + 1, j + 1));
}

/**
 * Skip a regex literal starting at `i`, returning the index after its closing `/`.
 *
 * A `/` inside a character class does not close the regex — `/[/]/` is one literal — so
 * the class is tracked. An unterminated regex returns the end of the text rather than
 * looping, because a scan that never finishes is worse than a scan that finds nothing.
 */
function skipRegex(text, i) {
  let j = i + 1;
  let inClass = false;
  while (j < text.length) {
    const c = text[j];
    if (c === "\\") j += 2;
    else if (c === "[") { inClass = true; j++; }
    else if (c === "]") { inClass = false; j++; }
    else if (c === "/" && !inClass) return j + 1;
    else if (c === "\n") return j;
    else j++;
  }
  return j;
}

function skipLineComment(text, i) {
  let j = i;
  while (j < text.length && text[j] !== "\n") j++;
  return j;
}

function skipBlockComment(text, i) {
  let j = i + 2;
  while (j < text.length && !(text[j] === "*" && text[j + 1] === "/")) j++;
  return j + 2;
}

function readQuoted(text, i) {
  const quote = text[i];
  let j = i + 1;
  while (j < text.length && text[j] !== quote) j += text[j] === "\\" ? 2 : 1;
  return { value: text.slice(i + 1, j), offset: i + 1, next: j + 1 };
}

/**
 * The string literals in a source file, skipping comments and regex literals.
 *
 * A regex over the whole file was O(n²) on a 4,500-line module and the scan
 * timed out; a character walk is linear and cannot backtrack. Comments are
 * skipped because a quote in a comment is not a string, and a comment is where
 * the prose that produced a table called "it" lived.
 *
 * Regex literals are skipped for the same reason, and the failure they caused was
 * worse: `/^```/.test(l)` put three backticks into the walk, every quote after it was
 * paired wrong, and the "literal" that came out was 2,020 characters of real code and
 * comments. `sqlReads` then found `FROM both` in the prose and reported a table named
 * "both". A desynchronised scanner does not produce one wrong answer; it produces
 * garbage for the rest of the file.
 */
export function stringLiterals(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") i = skipLineComment(text, i);
    else if (c === "/" && text[i + 1] === "*") i = skipBlockComment(text, i);
    else if (c === "/" && looksLikeRegexStart(text, i)) i = skipRegex(text, i);
    else if (c === '"' || c === "'" || c === "`") {
      const lit = readQuoted(text, i);
      out.push({ text: lit.value, offset: lit.offset });
      i = lit.next;
    } else i++;
  }
  return out;
}

