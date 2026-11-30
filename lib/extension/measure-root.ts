/**
 * Which tree a gate should MEASURE.
 *
 * Split out of `run.ts` (0.21.11): opening a run and deciding what to measure are
 * different questions, and `run.ts` had outgrown the file limit ASF enforces on
 * everyone else. Re-exported from `run.ts`, so no caller changed.
 *
 * `runRoot()` is the git root of the session's cwd, which is right for where state
 * lives and wrong for what to measure: a session started in a parent repository (a
 * home directory that is itself a git repo is the common case) would have every
 * gate measure that parent. It did — `asf_health` reported 363 model findings from
 * an unrelated project checked out underneath $HOME, and every measurement tool
 * then timed out scanning a tree nobody was working in. A gate that measures the
 * wrong directory is worse than no gate: it blocks on findings in code the run must
 * not touch, or waves through the one project that is actually unhealthy.
 */

import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import { runRoot, projectName } from "./paths.ts";
import { gitRoot, isProjectRoot, isMeasurableRoot } from "../project.mjs";
import { loadState } from "./state.ts";
import { runtime } from "./runtime.ts";

export function projectOf(file: string, ws: string): string | null {
  try {
    const abs = isAbsolute(file) ? file : resolve(ws, file);
    const cand = gitRoot(dirname(abs));
    if (!cand) return null;
    if (!(cand === ws || cand.startsWith(ws + "/"))) return null;
    if (!abs.startsWith(cand + "/")) return null;
    return cand;
  } catch {
    return null;
  }
}

export function measureRootFor(state: { filesTouched?: unknown } | null | undefined): string {
  const fallback = runRoot();
  try {
    const touched = (Array.isArray(state?.filesTouched) ? state!.filesTouched : []) as string[];
    for (let i = touched.length - 1; i >= 0; i--) {
      const f = touched[i];
      if (typeof f !== "string" || !f.includes("/")) continue;
      const root = projectOf(f, fallback);
      // Only a root related to the workspace counts as a better answer: a stray
      // touched path outside it must not drag the measurement to someone's scratch
      // directory.
      if (root) return root;
    }
    // Nothing passed the containment rule, but the run did touch real files. Walk up
    // from the most recent one to the nearest directory that IS a project — but only
    // one BELOW the session root. That is the ordinary shape that broke: a session
    // started in $HOME working in a checkout underneath it, where answering with
    // $HOME measured every project in the home directory at once and produced a
    // completion gate nobody could close. A touched path in an unrelated sibling is
    // still not allowed to drag the measurement away.
    for (let i = touched.length - 1; i >= 0; i--) {
      const f = touched[i];
      if (typeof f !== "string" || !f.startsWith("/")) continue;
      if (!f.startsWith(fallback + "/")) continue;
      const near = nearestProject(dirname(f));
      if (near && near.startsWith(fallback + "/") && isMeasurableRoot(near)) return near;
    }
  } catch {
    /* measurement falls back to the session root; a broken guess is worse than none */
  }
  return fallback;
}

/** Nearest ancestor (inclusive) that is a project, or null. */
function nearestProject(dir: string): string | null {
  let cur = dir;
  for (let i = 0; i < 12; i++) {
    if (isProjectRoot(cur)) return cur;
    const parent = cur.replace(/\/+$/, "").replace(/\/[^/]*$/, "");
    if (!parent || parent === cur) return null;
    cur = parent;
  }
  return null;
}

/**
 * A root worth measuring.
 *
 * The 2,349-steer loop's verdict was produced by measuring `$HOME`: the session
 * workspace here is a home directory, the fallback when nothing credible is known
 * is the session root, and home is full of other projects — so the gate demanded
 * that a run about one small package refactor several hundred violations in code
 * nobody was touching. A wrong tree is worse than no measurement: it produces
 * numbers that are real, unfixable here, and presented as this run's.
 */
export function isCredibleRoot(cand: string | null | undefined): boolean {
  if (!cand || !isAbsolute(cand)) return false;
  if (cand === resolve(homedir())) return false;
  return isProjectRoot(cand);
}

/**
 * The last root the async path vouched for. `measureRoot()` can read the run's
 * state, `measureRootSync()` cannot — without this shared answer the two disagree
 * silently, and the sync callers (project config, /asf inspect) measure the
 * session workspace while the gate measures the project.
 */
let lastCredibleRoot: string | null = null;

/**
 * The sync form of measureRoot(), for the places that read a project artifact on a
 * path where an async state read does not belong (config reads happen on every tool
 * call). It answers from what THIS session has touched; with nothing touched yet it
 * is the session root, so a config sitting in some other checkout cannot hijack a
 * session that is not working there.
 */
export function measureRootSync(): string {
  // The runtime value is set when a source file is touched; the shared answer is
  // what the async path last vouched for. Neither may be the home directory.
  //
  // Both must also be RELATED to the current workspace. `runRoot()` is the git root
  // of the session's cwd, and a session that moves to another checkout keeps the old
  // root in memory — so the first call in the new project read the OLD project's
  // config while reading the NEW project's decision register. One call, two projects,
  // and `read_before_edit: false` set in one was invisible in the other.
  const here = runRoot();
  const related = (c: string | null) => !!c && (c === here || c.startsWith(`${here}/`) || here.startsWith(`${c}/`));
  if (isCredibleRoot(runtime.measureRoot) && related(runtime.measureRoot)) return runtime.measureRoot as string;
  if (isCredibleRoot(lastCredibleRoot) && related(lastCredibleRoot)) return lastCredibleRoot as string;
  return here;
}

export async function measureRoot(): Promise<string> {
  try {
    const state = await loadState(projectName());
    const cand = measureRootFor(state?.current);
    if (isCredibleRoot(cand)) {
      lastCredibleRoot = cand;
      return cand;
    }
    // Nothing credible this time: keep answering with the last one that was, so a
    // settle that briefly lost its filesTouched cannot silently re-point the gate
    // at the home directory.
    return lastCredibleRoot || cand;
  } catch {
    return lastCredibleRoot || runRoot();
  }
}
