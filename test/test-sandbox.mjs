/**
 * The sandbox, tested — as a general mechanism, not as this repo's helper.
 *
 * pi-aia-asf is a factory for general software, so the sandbox cannot assume Node, npm,
 * `test/setup.sh`, a lockfile, or a suite that needs no network. The failure this suite
 * exists for is exactly that assumption: the first version hardcoded `npm ci`, ran
 * `test/setup.sh` inside, defaulted the command to `bash test/run-all.sh`, and always
 * passed `--unshare-net`. It worked for one repo and was wrong for every other one.
 *
 * Risk derivation (06g §1):
 *   H×H  a flow runs with no sandbox → it contaminates every other flow, and the failure
 *        is attributed to the code under test. This refuses rather than running.
 *   H×H  a capability is silently downgraded → the flow passes here and fails where it
 *        matters, and nobody can tell which. Every gap must refuse and name itself.
 *   H×H  `/tmp` is shared → the leak check collides, which is what made flow parallelism
 *        impossible.
 *   H×H  the network is reachable when the flow asked for none → a test that quietly
 *        fetches passes here and fails on a machine without network.
 *   H×H  a flow that needs network gets the shared host namespace → two flows collide on
 *        ports and on services, and neither is isolated.
 *   M×M  the worktree is mounted at a fixed `/workspace` → every absolute path in the
 *        project breaks, and it looks like a project bug.
 *   M×M  a private `/tmp` with no persistent cache → the toolchain recompiles everything
 *        on every run (measured: 1.6s becomes 18.5s).
 *
 * Deterministic (06g §2): every case passes an explicit backend and an explicit spec, so
 * nothing here reads whether this machine happens to have bwrap or docker installed. The
 * one auto case asserts membership in the closed set, never a particular answer.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { BACKENDS, capabilityGap, normalizeSpec, pickBackend, sandboxCommand, flowCacheDir, measureFlowPath } from "../lib/sandbox.mjs";
import { bwrapArgs, dockerArgs } from "../lib/sandbox-args.mjs";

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

const DIR = "/home/dev/project";
const IMAGE = "python:3.12";
const pair = (args, a, b) => args.some((x, i) => x === a && args[i + 1] === b);
const build = (spec, backend = "bwrap") => sandboxCommand({ dir: DIR, id: "flow-a", spec, backend });
const argsOf = (spec, backend = "bwrap") => {
  const { cmd, args } = build(spec, backend);
  return cmd === "systemd-run" ? args.slice(args.indexOf("--") + 1) : args;
};
const throws = (fn) => {
  try {
    fn();
    return null;
  } catch (e) {
    return e;
  }
};

console.log("=== 1. a flow must say what to run ===");
{
  const e = throws(() => normalizeSpec({}));
  chk("a spec with no command is refused", !!e, e ? e.message.slice(0, 70) : "it ran");
  chk("and the refusal says why there is no default", /guess/.test(String(e && e.message)));
  chk("NON-TRIGGER: a command alone is enough", normalizeSpec({ command: "pytest -q" }).command === "pytest -q");
  chk("the network defaults to none", normalizeSpec({ command: "true" }).network === "none");
  chk("an unknown network policy is refused", !!throws(() => normalizeSpec({ command: "true", network: "vpn" })));
}

console.log("=== 2. no sandbox means no run ===");
{
  const e = throws(() => sandboxCommand({ dir: DIR, id: "a", spec: { command: "true" }, backend: "none" }));
  chk("an unavailable sandbox refuses instead of running unsandboxed", !!e);
  chk("and the refusal says what to install", /bubblewrap|docker/.test(String(e && e.message)));
  chk("and it says why isolation is not optional", /contaminat/i.test(String(e && e.message)));
}

console.log("=== 3. a capability the backend lacks is refused, not downgraded ===");
{
  const isolated = { command: "pytest", network: "isolated" };
  const gap = capabilityGap("bwrap", normalizeSpec(isolated));
  chk("bwrap cannot provide isolated network", !!gap, String(gap));
  chk("and the gap names the backend", /bwrap/.test(String(gap)));
  chk("and the policy it cannot provide", /isolated/.test(String(gap)));
  chk("and what it can provide instead", /none, host/.test(String(gap)));
  chk("and it is a refusal, not a silent downgrade", !!throws(() => build(isolated, "bwrap")));

  chk("docker can provide isolated network", capabilityGap("docker", normalizeSpec({ ...isolated, image: IMAGE })) === null);
  chk("docker without an image is refused", /needs an image/.test(String(capabilityGap("docker", normalizeSpec({ command: "pytest" })))));
  chk("and says why a default image cannot exist", /python|go/.test(String(capabilityGap("docker", normalizeSpec({ command: "pytest" })))));
  chk("bwrap cannot run an image", /cannot run a container image/.test(String(capabilityGap("bwrap", normalizeSpec({ command: "true", image: IMAGE })))));
  chk("NON-TRIGGER: bwrap with none needs no image", capabilityGap("bwrap", normalizeSpec({ command: "true" })) === null);
  chk("every backend declares the networks it offers", Object.values(BACKENDS).every((b) => Array.isArray(b.network) && b.network.length));
}

console.log("=== 4. network policy is per flow, not a constant ===");
{
  chk("none unshares the network", argsOf({ command: "true", network: "none" }).includes("--unshare-net"));
  chk("host does NOT unshare it", !argsOf({ command: "true", network: "host" }).includes("--unshare-net"));
  chk("NON-TRIGGER: the default is none, so it unshares", argsOf({ command: "true" }).includes("--unshare-net"));
  const d = argsOf({ command: "true", network: "isolated", image: IMAGE }, "docker");
  chk("docker isolated gets its own network, not the shared bridge", pair(d, "--network", "asf-flow-a"));
  chk("docker none is none", pair(argsOf({ command: "true", network: "none", image: IMAGE }, "docker"), "--network", "none"));
  chk("docker host is host", pair(argsOf({ command: "true", network: "host", image: IMAGE }, "docker"), "--network", "host"));
}

console.log("=== 5. the worktree keeps its real path ===");
{
  const b = argsOf({ command: "true" });
  chk("bwrap binds the worktree where it is", pair(b, "--bind", DIR));
  chk("bwrap starts in it", pair(b, "--chdir", DIR));
  const d = argsOf({ command: "true", image: IMAGE }, "docker");
  chk("docker mounts it at the SAME path, not /workspace", d.includes(`${DIR}:${DIR}`));
  chk("NON-TRIGGER: nothing is mounted at /workspace", !d.some((a) => a.includes(":/workspace")));
  chk("docker starts in it", pair(d, "-w", DIR));
}

console.log("=== 6. isolation that does not depend on the project ===");
{
  const b = argsOf({ command: "true" });
  chk("the host is read-only", pair(b, "--ro-bind", "/"));
  chk("/tmp is a fresh tmpfs", pair(b, "--tmpfs", "/tmp"));
  chk("the PID namespace is unshared", b.includes("--unshare-pid"));
  chk("the sandbox dies with its parent", b.includes("--die-with-parent"));
  chk("a per-flow cache is bound, never /tmp", pair(b, "--bind", flowCacheDir("flow-a")));
  chk("and it is not under /tmp", !flowCacheDir("flow-a").startsWith("/tmp"));
  chk("two flows do not share a cache", flowCacheDir("flow-a") !== flowCacheDir("flow-b"));
}

console.log("=== 7. mounts and env are declared, and $CACHE resolves ===");
{
  const spec = {
    command: "true",
    mounts: [
      { host: "$CACHE/jiti", guest: "/tmp/jiti", mode: "rw" },
      { host: "/data", guest: "/data", mode: "rw" },
      { host: "/readonly", guest: "/readonly" },
    ],
    env: { PIP_CACHE_DIR: "/cache/pip", CI: "1" },
  };
  const b = argsOf(spec);
  chk("a $CACHE mount resolves to the flow's cache", pair(b, "--bind", path.join(flowCacheDir("flow-a"), "jiti")));
  chk("a read-write mount uses --bind", pair(b, "--bind", "/data"));
  chk("a mount without a mode is read-only", pair(b, "--ro-bind", "/readonly"));
  chk("NON-TRIGGER: a read-only mount is not writable", !pair(b, "--bind", "/readonly"));
  chk("env is passed through", pair(b, "--setenv", "PIP_CACHE_DIR") && b[b.indexOf("PIP_CACHE_DIR") + 1] === "/cache/pip");
  chk("a mount under /tmp comes AFTER the tmpfs, or it is hidden", b.indexOf("/tmp/jiti") > b.indexOf("--tmpfs"));
  const d = argsOf({ ...spec, image: IMAGE }, "docker");
  chk("docker mounts it too", d.some((a) => a === `${path.join(flowCacheDir("flow-a"), "jiti")}:/tmp/jiti:rw`));
  chk("docker passes env", d.some((a) => a === "PIP_CACHE_DIR=/cache/pip"));
}

console.log("=== 8. the memory limit is real, or it is not claimed ===");
{
  chk("with no limit asked for, no wrapper is added", build({ command: "true" }).cmd === "bwrap");
  const limited = build({ command: "true", memoryMb: 1500 });
  chk("a limit is applied through systemd-run, which owns cgroups", limited.cmd === "systemd-run");
  chk("and the memory cap is passed", pair(limited.args, "-p", "MemoryMax=1500M"));
  chk("and the CPU is capped too", pair(limited.args, "-p", "CPUQuota=200%"));
  chk("NON-TRIGGER: the limit is not passed to bwrap, which has no cgroups", !limited.args.slice(limited.args.indexOf("bwrap") + 1).some((a) => /MemoryMax/.test(a)));
  const d = argsOf({ command: "true", image: IMAGE, memoryMb: 2000 }, "docker");
  chk("docker uses its own flags", pair(d, "--memory", "2000m"));
  chk("and pins swap to it, so it cannot spill", pair(d, "--memory-swap", "2000m"));
}

console.log("=== 9. the instrument is the mechanism's, not the project's ===");
{
  const inner = argsOf({ command: "pytest -q" }).pop();
  chk("the inner command names the measurement", /measure-flow\.mjs/.test(inner), inner.slice(0, 90));
  chk("it is an absolute path, so cwd cannot change what runs", /node \/\S*measure-flow\.mjs/.test(inner));
  chk("and that file exists", fs.existsSync(measureFlowPath()));
  chk("NON-TRIGGER: it is not a project-relative path", !/node scripts\/measure-flow\.mjs/.test(inner));
  chk("the flow's own command is preserved verbatim", inner.endsWith("pytest -q"));
  chk("docker mounts the tool read-only at its own path", argsOf({ command: "true", image: IMAGE }, "docker").some((a) => a === `${path.dirname(measureFlowPath())}:${path.dirname(measureFlowPath())}:ro`));
  chk("NON-TRIGGER: no setup.sh is run — the bootstrap is the host's job", !/setup\.sh/.test(inner));
}

console.log("=== 10. backend selection ===");
{
  chk("an explicit bwrap is honoured", pickBackend("bwrap") === "bwrap");
  chk("an explicit docker is honoured", pickBackend("docker") === "docker");
  const auto = pickBackend("auto");
  chk("auto picks a known backend", ["bwrap", "docker", "none"].includes(auto), auto);
  chk("an unknown backend is refused", !!throws(() => pickBackend("podman")));
}

console.log("=== 11. the arg builders are usable on their own ===");
{
  // They are exported separately from the capability model, so they must be testable
  // separately: a builder that only works through sandboxCommand is a builder whose
  // failure is attributed to the wrong layer.
  const ctx = {
    dir: DIR,
    id: "flow-a",
    cache: flowCacheDir("flow-a"),
    flow: normalizeSpec({ command: "pytest", network: "none" }),
    mounts: [],
    tool: measureFlowPath(),
    toolDir: path.dirname(measureFlowPath()),
  };
  const b = bwrapArgs(ctx);
  chk("bwrapArgs returns a command and an arg list", b.cmd === "bwrap" && Array.isArray(b.args));
  chk("and it unshares the network for none", b.args.includes("--unshare-net"));
  chk("and it runs the flow's command", b.args[b.args.length - 1].endsWith("pytest"));

  const d = dockerArgs({ ...ctx, flow: normalizeSpec({ command: "pytest", network: "isolated", image: IMAGE }) });
  chk("dockerArgs returns docker", d.cmd === "docker");
  chk("and it names the per-flow network", d.args.some((a) => a === "asf-flow-a"));
  chk("and it uses the image it was given", d.args.includes(IMAGE));
  chk("NON-TRIGGER: neither builder invents a default image", !b.args.includes("node:22-slim") && !d.args.includes("node:22-slim"));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
