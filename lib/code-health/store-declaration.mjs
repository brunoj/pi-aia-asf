/**
 * ADR-0013: these rules are behavioural invariants over access paths, never product
 * rules — a driver name is a hint, an unclassifiable store is reported undeclared.
 * ADR-0013 governs this file: the declaration supplies intent, never a family.
 * The store declaration: what the architecture knows that the code cannot show.
 *
 * Behaviour tells the gate which access model a store belongs to. It cannot tell
 * it which field a wrapper injects into every predicate, which entities are hot,
 * or what the embedding dimension is — those are decisions, and a decision that is
 * not written down is not a decision (06j §2).
 *
 * `.asf/store.json` is where they are written down. It never overrides behaviour:
 * a declaration that says "document" for a file whose queries are SQL is a
 * contradiction the gate reports, not a fact it obeys.
 */
import fs from "node:fs";
import path from "node:path";
import { FAMILIES } from "./store-family.mjs";

export const DECLARATION_FILE = ".asf/store.json";

/** Fields a store entry may carry. Anything else is a typo, and a typo is silent. */
export const KNOWN_FIELDS = [
  "name", "family", "scopeField", "hot", "cold", "dimension", "metric",
  "filterFields", "partitionKey", "timeColumn", "accessPatterns",
];

/** Parse and validate. Returns { stores, errors } — never throws on bad input. */
export function parseStoreDeclaration(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { stores: [], errors: [`${DECLARATION_FILE} is not valid JSON: ${e.message}`] };
  }
  const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.stores) ? raw.stores : null;
  if (!list) return { stores: [], errors: [`${DECLARATION_FILE} must be an object with a "stores" array`] };
  const stores = [];
  const errors = [];
  list.forEach((s, i) => {
    const at = `stores[${i}]`;
    if (!s || typeof s !== "object") return errors.push(`${at} is not an object`);
    if (!FAMILIES.includes(s.family)) {
      return errors.push(`${at}.family must be one of ${FAMILIES.join(", ")} (got ${JSON.stringify(s.family)})`);
    }
    for (const key of Object.keys(s)) {
      if (!KNOWN_FIELDS.includes(key)) errors.push(`${at} has an unknown field "${key}" — a typo here is silent`);
    }
    stores.push({
      name: s.name || s.family,
      family: s.family,
      scopeField: s.scopeField || null,
      hot: Array.isArray(s.hot) ? s.hot : [],
      cold: Array.isArray(s.cold) ? s.cold : [],
      dimension: Number.isInteger(s.dimension) ? s.dimension : null,
      metric: s.metric || null,
      filterFields: Array.isArray(s.filterFields) ? s.filterFields : [],
      partitionKey: s.partitionKey || null,
      timeColumn: s.timeColumn || null,
      accessPatterns: s.accessPatterns && typeof s.accessPatterns === "object" ? s.accessPatterns : {},
    });
  });
  return { stores, errors };
}

/** Read the declaration from a project root. Missing is not an error. */
export function readStoreDeclaration(root) {
  const file = path.join(root, DECLARATION_FILE);
  try {
    return { ...parseStoreDeclaration(fs.readFileSync(file, "utf8")), present: true };
  } catch {
    return { stores: [], errors: [], present: false };
  }
}

/**
 * A wrapper that injects a field into every predicate.
 *
 * The shape is a spread of the caller's filter plus a literal field:
 * `{ ...filter, project_id }`, `Object.assign(filter, { project_id })`,
 * `{ ...where, tenant_id: ctx.tenant }`. Detecting it is what lets the gate say
 * "this field is part of every query, so it must lead every key" — the rule that
 * the betamaxx incident needed and no call site could show.
 */
export const SCOPE_INJECTION_RE =
  /\{\s*\.\.\.\s*[A-Za-z_$][\w$]*\s*,\s*([A-Za-z_$][\w$]*)\s*(?=[:=,}])|Object\.assign\s*\(\s*[A-Za-z_$][\w$]*\s*,\s*\{\s*([A-Za-z_$][\w$]*)\s*:/;

/** The injected field name, or null. */
export function scopeInjectionIn(text) {
  const m = SCOPE_INJECTION_RE.exec(text);
  if (!m) return null;
  return m[1] || m[2] || null;
}

/** Every scope field the corpus injects, by file. */
export function scopeInjections(corpus) {
  const out = [];
  for (const [rel, text] of corpus) {
    const field = scopeInjectionIn(text);
    if (field) out.push({ file: rel, field });
  }
  return out;
}

/**
 * Contradictions between what the code does and what the declaration says.
 * A declaration is intent; when the behaviour disagrees, the gate reports both
 * rather than quietly preferring one.
 */
export function declarationFindings(declaration, classification) {
  const findings = [];
  for (const e of declaration.errors) {
    findings.push({ file: DECLARATION_FILE, line: 1, rule: "store-declaration", message: e });
  }
  const declared = new Set(declaration.stores.map((s) => s.family));
  for (const f of classification.families) {
    if (declared.size > 0 && !declared.has(f.family)) {
      findings.push({
        file: f.files[0],
        line: 1,
        rule: "store-declaration",
        message:
          `the code behaves like a ${f.family} store (${f.evidence.join(", ")}) but ${DECLARATION_FILE} does not declare it — ` +
          `declare the family so its rules run, or the store is judged by nobody's rules`,
      });
    }
  }
  return findings;
}
