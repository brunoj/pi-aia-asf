/**
 * `/asf config` — the configuration core (P47).
 *
 * Today ASF's configuration is four hand-edited JSON files with no
 * discoverability and no validation: a reviewer cannot see what is configured,
 * an agent cannot ask, and a typo is discovered by the gate silently not
 * running. This module is the testable core; index.ts wires it to pi's
 * `SettingsList` for the interactive screen.
 *
 * The guard that keeps the surface from rotting: **a parameter may exist only if
 * it is in the parameter table and is consumed by a named gate.** A screen makes
 * knobs cheap to add, and unused knobs are drift surface — which is why P25
 * deleted `.asf-test.json`.
 *
 * Writes are explicit. The screen edits a draft; nothing persists until
 * confirmed, and the diff is shown first. `gate.mode: warn` should be hard to
 * set accidentally and easy to see.
 */

import fs from "node:fs";
import path from "node:path";
import { PARAMS, NON_ADAPTIVE, resolveAll, resolveParam, explainParam, validateParam } from "./defaults.mjs";
import { readPath, writePath, ensureHome } from "../home.mjs";

/** Where a project's config is *read* from: `.asf/config.json`, or the pre-home root file. */
export function configPath(projectDir) {
  return readPath(projectDir, "config");
}

/** Where it is *written*: always the home, so one project has one obvious config file. */
export function configWritePath(projectDir) {
  return writePath(projectDir, "config");
}

export function readProjectConfig(projectDir) {
  const file = configPath(projectDir);
  if (!fs.existsSync(file)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (e) {
    // A broken config file is reported, never silently treated as "no config":
    // the latter would let a typo make a gate look unconfigured and pass.
    return { __error: `${file}: could not be parsed (${e.message})` };
  }
}

/**
 * The project's declared `gate.source.exclude` globs (docs/source-scope.md).
 *
 * One reader, because two callers need the same answer: the activation observer
 * decides whether a write is a source mutation, and the run card reports what is
 * out of scope. Two copies of this would drift, and the drift would show up as a
 * card that names a glob the gate does not honour.
 */
export function sourceExclusions(projectDir) {
  try {
    const v = readProjectConfig(projectDir)["gate.source.exclude"];
    return Array.isArray(v) ? v.filter((g) => typeof g === "string" && g) : [];
  } catch {
    // A broken config is reported by the config screen; it must not make every path
    // source by accident, and it must not make every path excluded either.
    return [];
  }
}

export function writeProjectConfig(projectDir, values) {
  ensureHome(projectDir, { decisions: false });
  const file = configWritePath(projectDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(values, null, 2) + "\n", "utf-8");
  return file;
}

/**
 * Validate a whole draft before anything is written. Returns a list of problems;
 * an empty list means the draft may be persisted.
 */
export function validateDraft(draft) {
  const problems = [];
  for (const [k, v] of Object.entries(draft || {})) {
    if (k.startsWith("__")) continue;
    const p = validateParam(k, v);
    if (p) problems.push(`${k}: ${p}`);
  }
  return problems;
}

/**
 * The guard: every key present anywhere must be in the table and consumed by a
 * named gate. Also catches a config file that still carries a key nobody reads.
 */
export function assertParametersAreConsumed(projectConfig = {}, { knownGates } = {}) {
  const problems = [];
  for (const k of Object.keys(projectConfig)) {
    if (k.startsWith("__")) continue;
    if (!PARAMS[k]) {
      problems.push(`${k}: not in the parameter table — a parameter exists only if it is in the table and consumed by a named gate, or it is deleted`);
      continue;
    }
    if (knownGates && !knownGates.includes(PARAMS[k].gate)) {
      problems.push(`${k}: consumed by gate "${PARAMS[k].gate}", which no longer exists`);
    }
  }
  for (const [k, spec] of Object.entries(PARAMS)) problems.push(...tableProblems(k, spec));
  return problems;
}

/**
 * Is anything actually reading this parameter?
 *
 * The old guard could not answer: it derived `knownGates` from the table itself,
 * so every gate name was by definition "known" and the check could never fail.
 * A guard that cannot fail is the `impactStated` shape — a mechanism that exists
 * and decides nothing.
 *
 * A non-adaptive parameter used to be exempt on the grounds that "there is nothing
 * for it to be consumed by". That was false for two of the three: the benchmark gate
 * is exactly what consumes `valid.interleavedComparison` and
 * `valid.rawSamplesRetained`, and the exemption was hiding a real consumer. So the
 * exemption is now narrower — a non-adaptive constant is exempt only when its gate
 * is `all`, meaning the rule is enforced everywhere at once and no single file can
 * name itself.
 */
function consumptionProblem(k, spec) {
  if (spec.consumedBy) return null;
  if (spec.nonAdaptive && spec.gate === "all") return null;
  return `${k}: declared but no gate reads it — setting it changes nothing. Wire it to the gate that would read it, or delete it`;
}

/** A band exists to stop calibration widening a knob into an escape hatch. */
function bandProblem(k, spec) {
  // Two kinds of parameter have nothing to band: a non-adaptive constant (the
  // general value is the only value), and a parameter with no general default
  // at all — there is no number to drift. Anything else must carry one.
  const unbanded = spec.band == null;
  const exemptFromBand = !!spec.nonAdaptive || !!spec.requiresDeclaredTarget;
  if (unbanded === exemptFromBand) return null;
  return `${k}: a band requires adaptability, and a non-adaptive constant must not have one`;
}

/** What one row of the table must say to be admissible. */
function tableProblems(k, spec) {
  const problems = [];
  if (!spec.gate) problems.push(`${k}: has no consuming gate`);
  const unconsumed = consumptionProblem(k, spec);
  if (unconsumed) problems.push(unconsumed);
  if (!spec.source || !String(spec.source).trim()) {
    problems.push(`${k}: has no source — a default that cannot explain itself is a guess with better formatting`);
  }
  const band = bandProblem(k, spec);
  if (band) problems.push(band);
  if (spec.requiresDeclaredTarget && spec.general !== null) {
    problems.push(`${k}: declares requiresDeclaredTarget but ships a general default — that is the fabricated number this flag exists to prevent`);
  }
  return problems;
}

/**
 * The screen model: one row per parameter, each showing value, origin, band and
 * source. This is what `SettingsList` renders.
 */
export function screenModel({ projectDir, measurements = {}, overrides = {} } = {}) {
  const projectConfig = readProjectConfig(projectDir);
  const resolved = resolveAll({ projectConfig, measurements, overrides });
  return Object.keys(PARAMS).map((key) => {
    const r = resolved[key];
    const spec = PARAMS[key];
    return {
      id: key,
      label: key,
      description:
        `${spec.meaning}\n  gate: ${spec.gate}\n  source: ${spec.source}` +
        (spec.nonAdaptive
          ? "\n  NOT CONFIGURABLE — a declared validity rule, not a knob"
          : spec.consumedBy
            ? `\n  read by: ${spec.consumedBy}`
            : "\n  NOT CONSUMED — no gate reads this parameter; setting it changes nothing"),
      currentValue: formatValue(r.value),
      // Non-adaptive parameters are shown but not cycled: they are displayed
      // facts about the method, not knobs.
      values: spec.nonAdaptive ? undefined : candidateValues(spec),
      origin: r.origin,
      // A knob nothing reads must not look like a knob. The screen is where a
      // project decides what to configure, so this is where the truth belongs.
      consumed: !!spec.nonAdaptive || !!spec.consumedBy,
      band: r.band ? `${r.band.min} .. ${r.band.max}` : "non-adaptive",
      general: formatValue(r.general),
      why: r.why,
      nonAdaptive: !!spec.nonAdaptive,
      type: spec.type,
    };
  });
}

function candidateValues(spec) {
  if (spec.type === "boolean") return ["true", "false"];
  if (spec.type === "number" && spec.band) {
    const { min, max } = spec.band;
    const step = Math.max(1, Math.round((max - min) / 8));
    const out = [];
    for (let v = min; v <= max; v += step) out.push(String(v));
    if (out[out.length - 1] !== String(max)) out.push(String(max));
    return out;
  }
  return undefined;
}

function formatValue(v) {
  return typeof v === "boolean" || typeof v === "number" ? String(v) : JSON.stringify(v);
}

/** `--explain` one key, or every key's current resolution. */
function configGet({ key, tiers, projectDir, measurements, overrides }) {
  if (key) {
    try {
      const r = resolveParam(key, tiers);
      return `${r.key} = ${formatValue(r.value)}  [${r.origin}]  (${r.why})`;
    } catch (e) {
      return String(e.message || e);
    }
  }
  const rows = screenModel({ projectDir, measurements, overrides });
  return rows
    .map((r) => `${r.id} = ${r.currentValue}  [${r.origin}]  band ${r.band}${r.nonAdaptive ? "  (non-adaptive)" : ""}`)
    .join("\n");
}

function configSet({ key, value, projectDir, projectConfig, measurements, overrides }) {
  if (!key) return "usage: /asf config --set <key>=<value>";
  const spec = PARAMS[key];
  // Writing a value nothing reads is a lie the config file then carries forever.
  if (spec && !spec.nonAdaptive && !spec.consumedBy) {
    return `refused: ${key} is declared but no gate reads it — writing it would change nothing`;
  }
  const problem = validateParam(key, coerce(value));
  if (problem) return `refused: ${problem}`;
  const next = { ...projectConfig, [key]: coerce(value) };
  delete next.__error;
  const file = writeProjectConfig(projectDir, next);
  const r = resolveParam(key, { projectConfig: next, measurements, overrides });
  return `wrote ${key} = ${formatValue(r.value)} [${r.origin}] to ${file}`;
}

function configUnset({ key, projectDir, projectConfig, measurements, overrides }) {
  if (!key) return "usage: /asf config --unset <key>";
  const next = { ...projectConfig };
  delete next[key];
  delete next.__error;
  writeProjectConfig(projectDir, next);
  const general = resolveParam(key, { projectConfig: next, measurements, overrides }).general;
  return `cleared ${key}; it now resolves to the general default (${general})`;
}

function configCheck(projectConfig) {
  const problems = assertParametersAreConsumed(projectConfig, {
    knownGates: [...new Set(Object.values(PARAMS).map((p) => p.gate))],
  });
  return problems.length
    ? `configuration problems:\n- ${problems.join("\n- ")}`
    : "configuration is consistent: every key is in the table and read by a gate that exists";
}

const USAGE = "usage: /asf config [--get [key] | --set k=v | --unset k | --explain k | --check]";

/** `--get` / `--set` / `--explain` — the screen is a convenience, not the only door. */
export function cli({ action, key, value, projectDir, measurements = {}, overrides = {} }) {
  const projectConfig = readProjectConfig(projectDir);
  const tiers = { projectConfig, measurements, overrides };
  const env = { key, value, projectDir, projectConfig, measurements, overrides };

  if (action === "explain") {
    if (!key) return "usage: /asf config --explain <key>";
    try {
      return explainParam(key, tiers);
    } catch (e) {
      return String(e.message || e);
    }
  }
  if (action === "get") return configGet({ ...env, tiers });
  if (action === "set") return configSet(env);
  if (action === "unset") return configUnset(env);
  if (action === "check") return configCheck(projectConfig);
  return USAGE;
}

function coerce(v) {
  if (v === "true") return true;
  if (v === "false") return false;
  const n = Number(v);
  return typeof v === "string" && v !== "" && Number.isFinite(n) ? n : v;
}

export { PARAMS, NON_ADAPTIVE };
