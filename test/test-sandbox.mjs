/**
 * The sandbox, tested.
 *
 * The failure this exists for: a worktree isolates files and nothing else. Two flows in
 * two worktrees still share `/tmp`, the npm cache, the network and the machine's memory,
 * so the leak check sees the other flow's scratch dirs and reports a leak that is not
 * one — and a flow that fills `/tmp` fails the other flow's unrelated write. A list of
 * the resources I remembered to isolate is a hypothesis; a sandbox is structural.
 *
 * Risk derivation (06g §1):
 *   H×H  a flow runs with no sandbox at all → it contaminates every other flow, and the
 *        failure is attributed to the code under test. This refuses rather than running.
 *   H×H  `/tmp` is shared → the leak check collides, which is the specific thing that
 *        made flow parallelism impossible.
 *   H×H  the network is reachable → a test that quietly fetches passes here and fails
 *        on a machine without network, and the difference is invisible.
 *   H×H  a private `/tmp` with no persistent compile cache → jiti recompiles every
 *        module on every run. Measured: 1.6s becomes 18.5s, a 12x slowdown that looks
 *        like the sandbox is expensive rather than the cache being cold.
 *   H×H  the suite calls npm and the cache is read-only → EROFS, and the suite dies
 *        before it tests anything.
 *   M×M  a memory limit that is silently ignored → worse than no limit, because it
 *        looks like one.
 *   M×M  the pi install bound is the worktree's own npm copy → `setup.sh` fails with
 *        `.../pi-coding-agent/node_modules/jiti not found`.
 *
 * Deterministic (06g §2): every case passes an explicit backend, so nothing here reads
 * whether this machine happens to have bwrap or docker installed. The one auto case
 * asserts membership in the closed set, never a particular answer.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pickBackend, sandboxCommand, flowCacheDir, defaultPiRoot } from "../lib/sandbox.mjs";

let pass = 0;
let fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) {
    console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`);
    pass++;
  } else {
    console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`);
    fail++;
  }
};

const DIR = "/home/dev/checkout";
const PI = "/usr/local/lib/node_modules/@earendil-works/pi-coding-agent";

/** The args of a bwrap command, with the memory wrapper stripped if present. */
function bwrapArgs(opts) {
  const { cmd, args } = sandboxCommand({ dir: DIR, id: "flow-a", command: "bash test/run-all.sh", backend: "bwrap", piRoot: PI, ...opts });
  return cmd === "systemd-run" ? args.slice(args.indexOf("--") + 1) : args;
}

/** Does the arg list contain this exact pair, adjacent? */
const pair = (args, a, b) => args.some((x, i) => x === a && args[i + 1] === b);

console.log("=== 1. no sandbox means no run ===");
{
  let threw = null;
  try {
    sandboxCommand({ dir: DIR, id: "flow-a", command: "true", backend: "none", piRoot: PI });
  } catch (e) {
    threw = e;
  }
  chk("an unavailable sandbox refuses instead of running unsandboxed", !!threw, threw ? threw.message.slice(0, 80) : "it ran");
  chk("and the refusal says what to install", /bubblewrap|docker/.test(String(threw && threw.message)));
  chk("and it says why isolation is not optional", /contaminat/i.test(String(threw && threw.message)));
}

console.log("=== 2. backend selection ===");
{
  chk("an explicit bwrap is honoured", pickBackend("bwrap") === "bwrap");
  chk("an explicit docker is honoured", pickBackend("docker") === "docker");
  const auto = pickBackend("auto");
  chk("auto picks one of the three known backends", ["bwrap", "docker", "none"].includes(auto), auto);
  chk("auto never invents a backend", !["", null, undefined].includes(auto));
}

console.log("=== 3. bwrap isolates the resources that collide ===");
{
  const args = bwrapArgs({});
  chk("the network is unshared", args.includes("--unshare-net"));
  chk("the PID namespace is unshared", args.includes("--unshare-pid"));
  chk("the sandbox dies with its parent", args.includes("--die-with-parent"));
  chk("/tmp is a fresh tmpfs", pair(args, "--tmpfs", "/tmp"));
  chk("the host is read-only", pair(args, "--ro-bind", "/") && args[args.indexOf("--ro-bind") + 2] === "/");
  chk("the worktree is bound back writable", pair(args, "--bind", DIR));
  chk("the run starts in the worktree", pair(args, "--chdir", DIR));
  chk("the command runs through bash", args.includes("bash") && args.includes("-c"));
  chk("the measurement runs inside the sandbox", args.some((a) => /measure-flow\.mjs/.test(a)));
  chk("setup.sh runs inside, so the links resolve there", args.some((a) => /test\/setup\.sh/.test(a)));
  chk("NON-TRIGGER: the host's real /tmp is never bound", !args.some((a) => a === os.tmpdir() && a !== "/tmp"));
}

console.log("=== 4. the caches that must survive a private /tmp ===");
{
  const args = bwrapArgs({});
  const cache = flowCacheDir("flow-a");
  chk("the jiti cache is bound at /tmp/jiti", pair(args, "--bind", path.join(cache, "jiti")));
  chk("and it lands exactly where jiti looks", args[args.indexOf(path.join(cache, "jiti")) + 1] === "/tmp/jiti");
  chk("the npm cache is bound", pair(args, "--bind", path.join(cache, "npm")));
  chk("and npm is told where it is", pair(args, "--setenv", "npm_config_cache") && args[args.indexOf("npm_config_cache") + 1] === "/tmp/npm-cache");
  chk("PI_ROOT is set, so setup.sh never calls npm", pair(args, "--setenv", "PI_ROOT") && args[args.indexOf("PI_ROOT") + 1] === PI);
  chk("the resume cache is off, so the flow really runs", pair(args, "--setenv", "ASF_RESUME") && args[args.indexOf("ASF_RESUME") + 1] === "0");
  chk("the jiti dir exists on disk", fs.existsSync(path.join(cache, "jiti")));
  chk("the npm dir exists on disk", fs.existsSync(path.join(cache, "npm")));
  chk("the cache is not under /tmp", !cache.startsWith("/tmp"));
}

console.log("=== 5. each flow gets its own cache ===");
{
  const a = flowCacheDir("flow-a");
  const b = flowCacheDir("flow-b");
  chk("two flows do not share a cache directory", a !== b, `${a} vs ${b}`);
  chk("and neither is the other's parent", !b.startsWith(a + path.sep) && !a.startsWith(b + path.sep));
  chk("calling it twice is the same directory", flowCacheDir("flow-a") === a);
}

console.log("=== 6. the memory limit is real, or it is not claimed ===");
{
  const plain = sandboxCommand({ dir: DIR, id: "flow-a", command: "true", backend: "bwrap", piRoot: PI });
  chk("with no limit asked for, no wrapper is added", plain.cmd === "bwrap", plain.cmd);

  const limited = sandboxCommand({ dir: DIR, id: "flow-a", command: "true", backend: "bwrap", piRoot: PI, memoryMb: 1500 });
  chk("a limit is applied through systemd-run, which owns cgroups", limited.cmd === "systemd-run");
  chk("and the memory cap is passed", pair(limited.args, "-p", "MemoryMax=1500M"));
  chk("and the CPU is capped too", pair(limited.args, "-p", "CPUQuota=200%"));
  chk("and bwrap still runs inside it", limited.args.includes("bwrap"));
  chk("the wrapper does not swallow the sandbox flags", limited.args.includes("--unshare-net"));
  chk("NON-TRIGGER: the limit is not passed to bwrap, which has no cgroups", !limited.args.slice(limited.args.indexOf("bwrap") + 1).some((a) => /MemoryMax/.test(a)));
}

console.log("=== 7. docker is the option, not the default ===");
{
  const { cmd, args } = sandboxCommand({ dir: DIR, id: "flow-a", command: "true", backend: "docker", piRoot: PI, image: "node:22" });
  chk("docker is invoked", cmd === "docker");
  chk("the network is off", pair(args, "--network", "none"));
  chk("/tmp is a sized tmpfs", args.some((a) => a.startsWith("/tmp:rw")));
  chk("the worktree is the working directory", pair(args, "-w", "/workspace"));
  chk("the pi install is mounted read-only", args.some((a) => a.endsWith(":/pi:ro")));
  chk("the jiti cache is mounted", args.some((a) => /:\/tmp\/jiti$/.test(a)));
  chk("the container is removed afterwards", args.includes("--rm"));

  const mem = sandboxCommand({ dir: DIR, id: "flow-a", command: "true", backend: "docker", piRoot: PI, memoryMb: 2000 });
  chk("a memory limit becomes docker's own flags", pair(mem.args, "--memory", "2000m"));
  chk("and swap is pinned to it, so it cannot spill", pair(mem.args, "--memory-swap", "2000m"));
}

console.log("=== 8. the pi install bound is the global one ===");
{
  const pi = defaultPiRoot();
  chk("it resolves to a real directory", fs.existsSync(pi), pi);
  chk("it is the pi-coding-agent package", pi.endsWith(path.join("@earendil-works", "pi-coding-agent")));
  chk("it has jiti, which setup.sh links", fs.existsSync(path.join(pi, "node_modules", "jiti")));
  chk("NON-TRIGGER: it is not this checkout's own node_modules copy", !pi.includes(`${path.sep}pi-aia-asf${path.sep}node_modules`));
}

console.log("=== 9. the instrument is the install's, not the project's ===");
{
  // The sandbox runs inside the USER's worktree. If it named `scripts/measure-flow.mjs`
  // relative to that worktree, the command would only work in this repo — and the skill
  // tells an agent to run it in any project.
  const args = bwrapArgs({ command: "bash test/run-all.sh" });
  const inner = args[args.length - 1];
  const named = inner.match(/node (\S*measure-flow\.mjs)/);
  chk("the inner command names a measure-flow.mjs", !!named, inner.slice(0, 120));
  chk("and it is an absolute path, so cwd cannot change what runs", !!named && named[1].startsWith("/"), named ? named[1] : "");
  chk("and that file exists", !!named && fs.existsSync(named[1]), named ? named[1] : "");
  chk("NON-TRIGGER: it is not the repo-relative path", !/node scripts\/measure-flow\.mjs/.test(inner));
  chk("setup.sh runs only when the project has one", /\[ -f test\/setup\.sh \]/.test(inner));
  chk("and a failing setup aborts rather than measuring a broken tree", /exit 1/.test(inner));
  chk("the measurement still runs last, so it measures the whole flow", inner.trimEnd().endsWith("bash test/run-all.sh"));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
