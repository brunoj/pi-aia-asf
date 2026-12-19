/**
 * One list of what a programming language file is.
 *
 * The defect this replaces: every scanner carried its own extension list, so the
 * languages ASF could see depended on which file you asked. `index-coverage.mjs` knew
 * Scala but not C; `run.mjs` knew only JS and TS; `activation.mjs` knew a third set
 * again. A project in Go had its store findings computed over an empty corpus and its
 * suite gate blind to its test files — not because ASF cannot read Go, but because one
 * list was never widened.
 *
 * The list is the major languages an enterprise codebase is written in. It is a
 * heuristic like every extension list: it says "a programmer writes this file", not
 * "this file is correct". A project whose language is missing adds it here, once.
 */

/** Code extensions, without the dot. Ordered by family so the list stays readable. */
export const CODE_EXT = [
  // JavaScript / TypeScript
  "js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts",
  // Python
  "py", "pyi",
  // JVM
  "java", "kt", "kts", "scala", "groovy",
  // .NET
  "cs", "fs", "vb",
  // C family
  "c", "h", "cc", "cpp", "cxx", "hpp", "hh", "m", "mm",
  // Systems
  "go", "rs", "zig", "nim", "d",
  // Scripting
  "rb", "php", "pl", "pm", "lua", "r", "jl", "tcl",
  // Functional
  "ex", "exs", "erl", "hrl", "hs", "clj", "cljs", "ml", "mli",
  // Mobile
  "swift", "dart",
  // Enterprise legacy
  "cob", "cbl", "pas", "dpr", "f", "f90", "f95", "ada", "adb", "ads",
  // Data and schema
  "sql", "proto", "graphql", "gql", "prisma", "avsc",
  // Shell
  "sh", "bash", "zsh", "fish", "ps1",
  // Web components
  "vue", "svelte", "astro",
  // Contracts
  "sol",
];

/** The same list as a regex over a basename. */
export const CODE_EXT_RE = new RegExp(`\\.(${CODE_EXT.join("|")})$`, "i");

/** Is this path a code file by extension? */
export function isCodeFile(file) {
  return typeof file === "string" && CODE_EXT_RE.test(file);
}
