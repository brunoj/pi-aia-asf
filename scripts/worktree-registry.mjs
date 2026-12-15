/**
 * The worktree registry: which checkouts this project has, and where they live.
 *
 * Split out of `worktree.mjs` so the CLI stays inside the file limit ASF enforces on
 * everyone else. The registry is a plain JSON file under the project's state home —
 * `git worktree list` is the truth about the checkouts, and this is the truth about
 * what the orchestrator asked for.
 */

import fs from "node:fs";
import path from "node:path";
import { homeStateDir } from "../lib/home.mjs";
import { projectKey } from "../lib/project.mjs";

export function registryPath(root) {
  return path.join(homeStateDir(root, projectKey(root)), "worktrees.json");
}

export function loadRegistry(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(registryPath(root), "utf-8"));
    return parsed && typeof parsed === "object" && parsed.worktrees ? parsed : { worktrees: {} };
  } catch {
    return { worktrees: {} };
  }
}

export function saveRegistry(root, registry) {
  const file = registryPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(registry, null, 2)}\n`, "utf-8");
}
