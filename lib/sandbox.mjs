/**
 * A sandbox for any project, not for this one.
 *
 * ADR-0018: every flow runs in a sandbox that owns its /tmp, network and memory, and a
 * flow is a declared spec the backend must be able to honour — a capability it lacks is
 * refused, never silently downgraded.
 *
 * pi-aia-asf is a factory for general software, so the sandbox cannot assume Node, npm,
 * `test/setup.sh`, a lockfile, or a suite that needs no network. It takes a FLOW SPEC —
 * what to run and what it needs — and a BACKEND declares what it can provide. A flow
 * that asks for something the backend cannot do is REFUSED with the reason, never
 * silently downgraded: a silent downgrade is a flow that passes here and fails where it
 * matters, and nobody can tell which.
 *
 * The spec is the whole interface:
 *
 *   command    what to run (required — there is no default, because a default is a
 *              guess about a project this module has never seen)
 *   network    "none" | "host" | "isolated"   (default "none")
 *   memoryMb   a cgroup cap, or null
 *   image      a container image (docker only)
 *   mounts     [{ host, guest, mode }] — `$CACHE` expands to the flow's private cache
 *   env        { KEY: "VALUE" }
 *
 * **Why "none" is the default.** It is the only default that surfaces a hidden network
 * dependence instead of hiding it: a suite that quietly fetches passes on a machine with
 * network and fails on one without, and the difference is invisible. A project with
 * integration tests declares "host" or "isolated" — and that declaration is what makes
 * the parallel-safety question visible, because two flows sharing a network namespace
 * are not independent.
 *
 * **The bootstrap runs on the host, once, with network.** Installing dependencies is not
 * the test: it happens at `create` time, and the sandbox only runs the command. That is
 * what lets the sandbox have no network at all and still work for a project that needs
 * to install things.
 *
 * **The measurement runs inside.** A host-side sampler sees the sandbox launcher, not the
 * flow, so a sandboxed flow measured from outside looks free and the capacity probe would
 * over-subscribe the machine.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { bwrapArgs } from "./sandbox-args.mjs";
import { dockerArgs } from "./sandbox-args.mjs";

/** What each backend can actually provide. A capability not listed here is not offered. */
export const BACKENDS = {
  bwrap: {
    network: ["none", "host"],
    memoryLimit: true,
    mounts: true,
    env: true,
    image: false,
    platforms: ["linux"],
  },
  docker: {
    network: ["none", "host", "isolated"],
    memoryLimit: true,
    mounts: true,
    env: true,
    image: true,
    platforms: ["linux", "darwin", "win32"],
  },
};

const NETWORKS = ["none", "host", "isolated"];

/** The instrument, resolved from THIS module so it is the copy that shipped. */
export function measureFlowPath() {
  return path.join(path.dirname(new URL(import.meta.url).pathname), "..", "scripts", "measure-flow.mjs");
}

/** The flow's private, persistent cache root — never shared between flows, never /tmp. */
export function flowCacheDir(id) {
  const dir = path.join(os.homedir(), ".cache", "asf", "flows", id);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function have(bin) {
  return spawnSync("which", [bin], { stdio: ["ignore", "ignore", "ignore"] }).status === 0;
}

/** Which backend to use: an explicit request, or the first one this machine has. */
export function pickBackend(requested) {
  if (requested && requested !== "auto") {
    // "none" is a real answer — the sentinel for "this machine has no sandbox" — so it
    // must not be rejected as an unknown backend. It is what makes the refusal below
    // reachable instead of a confusing "unknown backend none".
    if (requested === "none") return "none";
    if (!BACKENDS[requested]) throw new Error(`unknown backend ${requested} — known: ${Object.keys(BACKENDS).join(", ")}`);
    return requested;
  }
  if (have("bwrap")) return "bwrap";
  if (have("docker")) return "docker";
  return "none";
}

/** Fill in the defaults, and refuse a spec that cannot mean anything. */
export function normalizeSpec(spec = {}) {
  const command = spec.command;
  if (typeof command !== "string" || !command.trim()) {
    throw new Error("a flow needs a command — there is no default, because a default is a guess about a project this module has never seen");
  }
  const network = spec.network || "none";
  if (!NETWORKS.includes(network)) throw new Error(`unknown network policy ${network} — known: ${NETWORKS.join(", ")}`);
  return {
    command,
    network,
    memoryMb: spec.memoryMb || null,
    image: spec.image || null,
    mounts: Array.isArray(spec.mounts) ? spec.mounts : [],
    env: spec.env && typeof spec.env === "object" ? spec.env : {},
  };
}

/**
 * Why this backend cannot run this flow, or null when it can.
 *
 * Every gap names the backend, the capability, and what the flow asked for — because the
 * operator's next move is either "use a different backend" or "drop that requirement",
 * and both need to know which one is missing.
 */
export function capabilityGap(backend, spec) {
  const caps = BACKENDS[backend];
  if (!caps) return `unknown backend ${backend}`;
  if (!caps.platforms.includes(process.platform)) {
    return `${backend} does not run on ${process.platform} (it supports ${caps.platforms.join(", ")})`;
  }
  if (!caps.network.includes(spec.network)) {
    return `${backend} cannot provide network "${spec.network}" (it supports ${caps.network.join(", ")}) — use docker, or declare a policy it can provide`;
  }
  if (spec.image && !caps.image) return `${backend} cannot run a container image — use docker`;
  if (backend === "docker" && !spec.image) {
    return "docker needs an image — a universal default image does not exist, because a Python flow needs python and a Go flow needs go; pass the image that has your toolchain";
  }
  if (spec.memoryMb && !caps.memoryLimit) return `${backend} cannot cap memory`;
  return null;
}

/**
 * `$CACHE` is the flow's private cache root, so a spec can name a cache without knowing
 * the id. It expands in mounts AND in env, because the cache is bound at its real path —
 * a tool that wants a cache directory needs that path, not a fixed `/cache`.
 */
function expandCache(value, cacheRoot) {
  return String(value === undefined || value === null ? "" : value).replace(/\$CACHE/g, cacheRoot);
}

function expandMounts(mounts, cacheRoot) {
  return mounts.map((m) => ({
    host: expandCache(m.host, cacheRoot),
    guest: expandCache(m.guest, cacheRoot),
    mode: m.mode === "rw" ? "rw" : "ro",
  }));
}

function expandEnv(env, cacheRoot) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) out[k] = expandCache(v, cacheRoot);
  return out;
}

/** Build the sandboxed command line for a flow spec. */
export function sandboxCommand({ dir, id, spec, backend = "auto" }) {
  const flow = normalizeSpec(spec);
  const chosen = pickBackend(backend);
  if (chosen === "none") {
    throw new Error(
      "no sandbox available: install bubblewrap (a 78 KB binary, no daemon) or docker. " +
        "A flow that is not isolated contaminates every other flow's tests, so this refuses rather than running unsandboxed.",
    );
  }
  const gap = capabilityGap(chosen, flow);
  if (gap) throw new Error(gap);

  const cache = flowCacheDir(id);
  const ctx = {
    dir,
    id,
    cache,
    flow: { ...flow, env: expandEnv(flow.env, cache) },
    mounts: expandMounts(flow.mounts, cache),
    tool: measureFlowPath(),
    toolDir: path.dirname(measureFlowPath()),
  };
  const built = chosen === "bwrap" ? bwrapArgs(ctx) : dockerArgs(ctx);
  return { ...built, backend: chosen, network: flow.network };
}

/**
 * Run a flow in a sandbox and return what it cost.
 *
 * spawnSync, not execFileSync: a failing flow throws, and the throw loses the output. A
 * sandbox run that fails must say why, or the operator cannot tell a code defect from a
 * sandbox defect — which is the whole reason to run it in a sandbox.
 */
export function runSandboxed({ dir, id, spec, backend = "auto", timeoutMs = 60 * 60 * 1000 }) {
  const { cmd, args, backend: chosen, network } = sandboxCommand({ dir, id, spec, backend });
  // A per-flow network is a resource with a lifecycle: create it, use it, remove it. Left
  // behind, the next run of the same id inherits a network with the previous run's state.
  const ownNetwork = chosen === "docker" && network === "isolated";
  if (ownNetwork) spawnSync("docker", ["network", "create", `asf-${id}`], { stdio: "ignore" });
  const run = spawnSync(cmd, args, { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs });
  if (ownNetwork) spawnSync("docker", ["network", "rm", `asf-${id}`], { stdio: "ignore" });
  const out = `${run.stdout || ""}${run.stderr || ""}`;
  const measure = out
    .split("\n")
    .filter((l) => l.startsWith("MEASURE "))
    .map((l) => JSON.parse(l.slice("MEASURE ".length)))
    .pop();
  return {
    id,
    dir,
    backend: chosen,
    network,
    code: run.status === null ? -1 : run.status,
    measure: measure || null,
    output: out,
  };
}
