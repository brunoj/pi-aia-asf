/**
 * Put ASF's obligation declaration where the loop guard actually reads it.
 *
 * The guard loads declarations from three places: its own `obligations.d/`, the
 * general drop-in `<agentDir>/obligations.d/*.json`, and every sibling under
 * `<agentDir>/extensions/<name>/obligations.d/`. ASF installs as an npm package
 * under `<agentDir>/npm/node_modules/pi-aia-asf/`, which is none of those — so
 * the 17 obligations ASF ships were loaded zero times. Measured, not assumed:
 * `loadObligations({extensionDir: <guard>, agentDir: ~/.pi/agent})` returned
 * `filesRead: 0, obligations: 0`; with the same file at
 * `<agentDir>/obligations.d/aia-asf.json` it returned 17, and an auth edit
 * triggered `no-secret-in-tracked-file[H]`.
 *
 * The drop-in location is the guard's own documented general path, so ASF writes
 * there rather than asking the guard to know about npm layouts. The write is
 * idempotent and only happens when the installed copy differs from the package's
 * — a session start must not rewrite a file every time.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { extensionDir } from "./run.ts";

/** The pi agent directory: where the guard looks for drop-in declarations. */
export function agentDir(): string {
  return join(homedir(), ".pi", "agent");
}

/** The exact path the guard's loader reads. */
export function obligationsInstallPath(dir = agentDir()): string {
  return join(dir, "obligations.d", "aia-asf.json");
}

/** Where the declaration lives inside the installed package. */
export function obligationsSourcePath(root = extensionDir()): string {
  return join(root, "obligations.d", "aia-asf.json");
}

export interface InstallResult {
  /** True only when this call wrote the file. */
  installed: boolean;
  path: string;
  /** Why, in one line — reported as evidence, never swallowed. */
  reason: string;
}

/**
 * Copy the package's declaration to the guard's drop-in directory when it is
 * missing or stale. Never throws: a session start must not fail because a home
 * directory is read-only, but the failure is returned so it can be recorded.
 */
export function ensureObligationsInstalled(dir = agentDir(), root = extensionDir()): InstallResult {
  const src = obligationsSourcePath(root);
  const dst = obligationsInstallPath(dir);
  try {
    if (!existsSync(src)) return { installed: false, path: dst, reason: "the package has no declaration file" };
    const want = readFileSync(src, "utf8");
    if (existsSync(dst) && readFileSync(dst, "utf8") === want) {
      return { installed: false, path: dst, reason: "already current" };
    }
    mkdirSync(join(dir, "obligations.d"), { recursive: true });
    writeFileSync(dst, want);
    return { installed: true, path: dst, reason: existsSync(dst) ? "written" : "write did not land" };
  } catch (e) {
    return { installed: false, path: dst, reason: `could not install: ${(e as Error).message}` };
  }
}
