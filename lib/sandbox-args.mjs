/**
 * The argument lists for each backend.
 *
 * Kept apart from the capability model so each file is one concern: `sandbox.mjs` decides
 * WHAT a flow needs and whether a backend can provide it; this file knows how to ask.
 *
 * Two things are universal here and were not before:
 *
 * **The worktree is mounted at its REAL path, not `/workspace`.** A project's build,
 * tests and config refer to absolute paths — a hardcoded `/workspace` breaks every one of
 * them, and the breakage looks like a project bug. Docker gets `-v <dir>:<dir>`, so the
 * same path means the same thing inside and outside.
 *
 * **The measurement tool is mounted at its own path too.** It is the mechanism, not the
 * project, so it is bound read-only wherever it lives and invoked by absolute path.
 */

/** The command that runs inside the sandbox: the measurement, wrapping the flow. */
function inner(tool, command) {
  return `node ${tool} flow -- ${command}`;
}

/**
 * bwrap: read-only host, writable worktree, private `/tmp`, per-flow cache.
 *
 * The host is bound read-only rather than replaced, which is what makes this universal:
 * whatever toolchain the project uses — node, python, go, cargo, javac — is already there
 * and works, with no image to build and no userland to reconstruct.
 */
export function bwrapArgs(ctx) {
  const { dir, cache, flow, mounts, tool } = ctx;
  // The cache is bound at its OWN path, not at a fixed /cache: bwrap cannot create a
  // mount point on a read-only root ("Can't mkdir /cache: Read-only file system"), and
  // the host path already exists through --ro-bind, so binding over it works.
  const args = ["--ro-bind", "/", "/", "--bind", dir, dir, "--tmpfs", "/tmp", "--bind", cache, cache];
  // Mounts come AFTER the tmpfs: a mount whose guest is under /tmp is otherwise hidden
  // by the tmpfs that replaced it.
  for (const m of mounts) args.push(m.mode === "rw" ? "--bind" : "--ro-bind", m.host, m.guest);
  args.push("--dev", "/dev", "--proc", "/proc");
  if (flow.network === "none") args.push("--unshare-net");
  args.push("--unshare-pid", "--die-with-parent", "--chdir", dir);
  for (const [k, v] of Object.entries(flow.env)) args.push("--setenv", k, String(v));
  args.push("bash", "-c", inner(tool, flow.command));
  return withMemoryLimit(args, flow.memoryMb);
}

/**
 * Wrap bwrap in a cgroup, because bwrap has no cgroups of its own.
 *
 * `systemd-run --user --scope` needs `Delegate=yes` on the user slice; without it the
 * properties are silently ignored, which is worse than no limit because it looks like one.
 */
function withMemoryLimit(args, memoryMb) {
  if (!memoryMb) return { cmd: "bwrap", args };
  return {
    cmd: "systemd-run",
    args: ["--user", "--scope", "-p", `MemoryMax=${memoryMb}M`, "-p", "CPUQuota=200%", "--", "bwrap", ...args],
  };
}

/**
 * docker: the worktree at its real path, its own network, its own /tmp.
 *
 * `isolated` is a per-flow network, not the shared default bridge — containers on the
 * default bridge can reach each other, which is exactly the contamination the policy is
 * supposed to prevent.
 */
export function dockerArgs(ctx) {
  const { dir, cache, flow, mounts, tool, toolDir, id } = ctx;
  const args = [
    "run", "--rm",
    "-v", `${dir}:${dir}`,
    "-v", `${cache}:${cache}`,
    "-v", `${toolDir}:${toolDir}:ro`,
    "-w", dir,
    "--network", dockerNetwork(flow.network, id),
    "--tmpfs", "/tmp:rw,size=512m",
  ];
  for (const m of mounts) args.push("-v", `${m.host}:${m.guest}:${m.mode}`);
  if (flow.memoryMb) args.push("--memory", `${flow.memoryMb}m`, "--memory-swap", `${flow.memoryMb}m`);
  for (const [k, v] of Object.entries(flow.env)) args.push("-e", `${k}=${v}`);
  args.push(flow.image, "bash", "-c", inner(tool, flow.command));
  return { cmd: "docker", args };
}

/** "isolated" means its own network, not the shared default bridge. */
function dockerNetwork(policy, id) {
  if (policy === "none") return "none";
  if (policy === "host") return "host";
  return `asf-${id}`;
}
