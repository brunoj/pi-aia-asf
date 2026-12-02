/**
 * Type surface for test observability — the rule that decides whether a change can
 * invalidate a green suite. The implementation is plain ESM JavaScript; this is what
 * `observe-mutation.ts` may rely on.
 */
export interface TestFile {
  /** Path relative to the project root. */
  rel: string;
  /** The file's text, read once when the index was built. */
  text: string;
}

export interface ObservabilityVerdict {
  /** True when a test could observe the change — the conservative answer. */
  observable: boolean;
  /** Why, in a sentence a reviewer can check. */
  why: string;
}

/** Is this path a test file? Both conventions: `foo.test.ts` and any code file in a test directory. */
export function isTestFile(rel: string): boolean;

/** Every test file in the project, cached per root. */
export function testIndex(root: string): TestFile[];

/** Does this text name `dir` as a directory (not a file inside it, not the word)? */
export function mentionsDir(text: string, dir: string): boolean;

/** Test hook: the index must not leak between fixtures. */
export function __clearTestIndex(): void;

/** Can a test observe a change to this file? Fails closed: uncertain means observable. */
export function testObservable(file: string, root: string): ObservabilityVerdict;

/** The sentence a gate prints when it declines to invalidate a green run; "" when observable. */
export function observabilityReport(file: string, verdict: ObservabilityVerdict): string;
