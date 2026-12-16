/**
 * Store families are ACCESS MODELS, not products.
 *
 * A rule like "MongoDB indexes follow ESR" is a product rule: it dies the day the
 * project moves to DynamoDB and says nothing about Qdrant. A rule like "the key's
 * leading components are the query's equality components" is a behaviour rule: it
 * holds for every store that serves reads from an ordered key, and it can be
 * checked the same way in each.
 *
 * So this module never asks "which driver is imported". It asks what the code
 * DOES — what grammar its queries are written in, what shape its index
 * declarations take, what a read asks for — and names the access model that
 * ADR-0013 governs: eight families, one set of invariants, and `undeclared` when
 * the evidence does not decide. A driver name is a hint that raises confidence; it
 * is never the classifier.
 *
 * ADR-0013: an unclassified store is reported, never assumed. A gate that
 * silently falls back to one family's rules lies about every other family.
 */
import { CODE_EXT_RE } from "./index-coverage.mjs";
import { globToRegExp } from "./glob.mjs";

/** The access models. A project may use several at once. */
export const FAMILIES = [
  "document", "relational", "vector", "keyvalue", "widecolumn", "search", "graph", "timeseries",
];

/**
 * Evidence, weighted by how much it proves.
 *
 * A grammar signal (a distance operator, a Cypher MATCH, a DDL statement) proves
 * the retrieval model: weight 2. A vocabulary signal (the word "embedding", a
 * `mapping` object) is a hint: weight 1, and never enough on its own.
 */
export const SIGNALS = {
  document: [
    { re: /\.collection\s*\(\s*["'`]/, kind: "collection handle", weight: 2 },
    { re: /\.(?:find|findOne|aggregate|countDocuments)\s*\(/, kind: "document read", weight: 1 },
    { re: /createIndex\s*\(/, kind: "document index", weight: 2 },
    { re: /\$(?:lookup|match|group|unwind)\b/, kind: "aggregation pipeline", weight: 1 },
  ],
  relational: [
    { re: /\b(?:SELECT|DELETE)\b[\s\S]{0,200}?\bFROM\s+\w+/i, kind: "SQL read", weight: 2 },
    { re: /\bCREATE\s+TABLE\b/i, kind: "DDL", weight: 2 },
    { re: /\bJOIN\s+\w+\s+ON\b/i, kind: "join", weight: 2 },
    { re: /\bPRIMARY\s+KEY\b|\bFOREIGN\s+KEY\b/i, kind: "constraint", weight: 1 },
  ],
  vector: [
    { re: /<->|<=>|<#>/, kind: "distance operator", weight: 2 },
    { re: /\bhnsw\b|\bivfflat\b/i, kind: "ANN index", weight: 2 },
    { re: /\bef_search\b|\bivfflat\.probes\b/i, kind: "ANN parameter", weight: 2 },
    { re: /\bsimilarity_search\b|\bcosine\b|\bembedding\b/i, kind: "embedding vocabulary", weight: 1 },
  ],
  keyvalue: [
    // A bare `.get(` is a Map. A key store is a call on a connection-shaped
    // receiver, or a call that carries an expiry — the two things a Map never has.
    { re: /\b(?:cache|kv|store|client|conn)\s*\.\s*(?:get|set|del)\s*\(/i, kind: "key access", weight: 1 },
    { re: /\.\s*(?:expire|ttl)\s*\(|\bEX\s+\d+\b/i, kind: "expiry", weight: 2 },
  ],
  widecolumn: [
    { re: /\bALLOW\s+FILTERING\b/i, kind: "allow filtering", weight: 2 },
    { re: /\bPARTITION\s+KEY\b|\bCLUSTERING\s+(?:KEY|ORDER)\b/i, kind: "partition key", weight: 2 },
    { re: /\bCREATE\s+(?:TABLE|KEYSPACE)\b[\s\S]{0,300}?WITH\s+CLUSTERING/i, kind: "CQL table", weight: 2 },
  ],
  search: [
    { re: /\.search\s*\(|\b_search\b/, kind: "search call", weight: 2 },
    { re: /\bmatch_all\b|\bquery_string\b|\bterm\s*:\s*\{/, kind: "query DSL", weight: 2 },
    { re: /\banalyzer\b|\bmapping\b/, kind: "mapping vocabulary", weight: 1 },
  ],
  graph: [
    { re: /\bMATCH\s*\(\s*\w+\s*:|\.run\s*\(\s*["'`]\s*MATCH/i, kind: "Cypher match", weight: 2 },
    { re: /\bMERGE\s*\(\s*\w+\s*:|\(\s*\w+\s*\)-\[/, kind: "graph pattern", weight: 2 },
    { re: /\bCypher\b|\bGremlin\b/i, kind: "graph language", weight: 1 },
  ],
  timeseries: [
    { re: /\btime_bucket\b|\bhypertable\b|\bcontinuous\s+aggregate\b/i, kind: "timescale", weight: 2 },
    { re: /\bretention\b|\bdownsampl/i, kind: "retention", weight: 1 },
  ],
};

/** A family needs this much evidence before it is named. */
export const MIN_SCORE = 2;
/** And this much more than the runner-up, or the file is ambiguous. */
export const MIN_MARGIN = 2;

/**
 * A store-ish file with no family signal is reported, not guessed.
 *
 * The test is behavioural: a call on a connection-shaped receiver, or a query
 * grammar. It used to be `\.find\(`, which made every file that calls
 * `array.find(...)` a store and produced 98 "undeclared" files on one project.
 */
export const STORE_HINT_RE =
  /\b(?:db|pool|client|conn|connection|session|mdb|store|repo|repository|dao)\s*\.\s*(?:query|execute|collection|find|findOne|insert|upsert|select|run)\s*\(|\b(?:SELECT|INSERT|UPDATE|DELETE)\b[\s\S]{0,80}?\bFROM\b|\bMATCH\s*\(\s*\w+\s*:/i;

/** Score every family against one file's text. */
export function scoreFamilies(text) {
  const scores = {};
  for (const family of FAMILIES) {
    let score = 0;
    const evidence = [];
    for (const s of SIGNALS[family]) {
      if (s.re.test(text)) {
        score += s.weight;
        evidence.push(s.kind);
      }
    }
    if (score > 0) scores[family] = { score, evidence };
  }
  return scores;
}

/**
 * The family this file belongs to, or null when the evidence is ambiguous.
 * Ambiguity is a real answer: two families tied means the file talks to two
 * stores, and the caller decides per site rather than per file.
 */
export function classifyFile(text) {
  const scores = scoreFamilies(text);
  const ranked = Object.entries(scores).sort((a, b) => b[1].score - a[1].score);
  if (ranked.length === 0) return null;
  const [family, top] = ranked[0];
  const runnerUp = ranked[1] ? ranked[1][1].score : 0;
  if (top.score < MIN_SCORE || top.score - runnerUp < MIN_MARGIN) return null;
  return { family, score: top.score, evidence: top.evidence };
}

/**
 * Classify a whole project. Returns the families found, the files that carry
 * them, and the store-ish files nothing could classify.
 */
export function classifyProject(corpus) {
  const families = {};
  const undeclared = [];
  for (const [rel, text] of corpus) {
    if (!CODE_EXT_RE.test(rel)) continue;
    const hit = classifyFile(text);
    if (hit) {
      const entry = (families[hit.family] = families[hit.family] || { family: hit.family, files: [], evidence: new Set() });
      entry.files.push(rel);
      for (const e of hit.evidence) entry.evidence.add(e);
      continue;
    }
    if (STORE_HINT_RE.test(text)) undeclared.push({ file: rel, evidence: topEvidence(text) });
  }
  return {
    families: Object.values(families).map((f) => ({ family: f.family, files: f.files, evidence: [...f.evidence] })),
    undeclared,
  };
}

/** Families whose data is derived from a source record rather than authored. */
export const DERIVED_FAMILIES = ["vector", "search", "keyvalue"];

/** A write into a derived store. */
export const DERIVED_WRITE_RE = /\b(?:upsert|insert|set|add|put|store|update|index|create)\s*\(|\bINSERT\s+INTO\b/i;

/** A deletion path out of a derived store. */
export const DERIVED_DELETE_RE = /\b(?:delete|remove|invalidate|expire|purge|evict|drop|clear)\s*\(|\bDELETE\s+FROM\b/i;

/**
 * A7 — a derived copy has an owner and a deletion path.
 *
 * An embedding, a search document, a cache entry: each is derived from a source
 * record, and in a store with no cascades the deletion path IS the cascade
 * decision. A project that writes to a derived store and never deletes from it
 * leaves copies that outlive their source, and nothing in the schema says so.
 *
 * Non-triggers: no derived family in the project; a project with a deletion path;
 * a store declared `appendOnly` in `.asf/store.json`, where the copy is the record.
 */
export function derivedCopyFindings(corpus, project, declaration = { stores: [] }) {
  const appendOnly = new Set((declaration.stores || []).filter((s) => s.appendOnly).map((s) => s.family));
  const out = [];
  for (const fam of project.families) {
    if (!DERIVED_FAMILIES.includes(fam.family) || appendOnly.has(fam.family)) continue;
    const texts = fam.files.map((rel) => corpus.get(rel) || "");
    if (!texts.some((t) => DERIVED_WRITE_RE.test(t))) continue;
    if (texts.some((t) => DERIVED_DELETE_RE.test(t))) continue;
    out.push({
      file: fam.files[0], line: 1, rule: "derived-copy",
      message:
        `${fam.family} data is written in ${fam.files.length} file(s) and nothing in the project deletes or ` +
        `invalidates it — a derived copy that outlives its source row is an orphan, and in a store with no ` +
        `cascades the deletion path is the cascade decision. Add it, or declare the store appendOnly (A7)`,
    });
  }
  return out;
}

/** What the file looked like, so `undeclared` is actionable rather than a shrug. */
function topEvidence(text) {
  const scores = scoreFamilies(text);
  const ranked = Object.entries(scores).sort((a, b) => b[1].score - a[1].score);
  if (ranked.length === 0) {
    const hint = STORE_HINT_RE.exec(text);
    const seen = hint ? ` ("${hint[0].replace(/\s+/g, " ").slice(0, 40)}")` : "";
    return `a store call with no recognisable query grammar${seen}`;
  }
  return ranked.slice(0, 2).map(([f, s]) => `${f} (${s.score}: ${s.evidence.join(", ")})`).join(" vs ");
}

/** Findings for the storeFamily metric: what could not be classified, and why. */
/**
 * The files a declaration claims, as matchers.
 *
 * A store entry may name the files it covers (`files: [...]`, globs allowed). That is how
 * a file whose access model the behaviour cannot pin down gets declared: the declaration
 * is the place to say "this file is both, and here is why", and without it the only way
 * to close the finding was to rewrite the query grammar to please a scorer.
 *
 * ADR-0013 — an unclassifiable store is REPORTED, never guessed, and the declaration is
 * what a project uses to state what the code cannot show. A declaration that could not
 * close the finding made "reported" mean "reported forever".
 */
function declaredFileMatchers(declaration) {
  const out = [];
  for (const s of (declaration && declaration.stores) || []) {
    for (const p of (s && s.files) || []) {
      if (typeof p !== "string" || !p.trim()) continue;
      try {
        out.push(globToRegExp(p).re);
      } catch {
        /* a malformed glob closes nothing; the finding stays and stays honest */
      }
    }
  }
  return out;
}

/**
 * A1–A6: a file the behaviour could not classify, unless a declaration claims it.
 *
 * The remedy text promised that declaring the store would close this, and it could not:
 * `classifyProject` takes the corpus only and this function read `result.undeclared` and
 * nothing else. A declaration now closes the finding for the files it names, which is
 * what the text always said and the only version where a genuinely mixed file can be
 * declared instead of rewritten.
 *
 * ADR-0013 — classification stays behavioural; the declaration supplies intent for the
 * files behaviour cannot decide, and it never overrides a family the code does show.
 */
export function familyFindings(result, declaration) {
  const claimed = declaredFileMatchers(declaration);
  return result.undeclared
    .filter((u) => !claimed.some((re) => re.test(u.file)))
    .map((u) => ({
      file: u.file,
      line: 1,
      rule: "undeclared-store",
      message:
        `${u.file} talks to a store but its access model is ambiguous — ${u.evidence}. ` +
        `Declare it in .asf/store.json (\`files: ["${u.file}"]\`, a family, and the keys the queries use) ` +
        `or make the query grammar explicit; an unclassified store is judged by no family's rules (ADR-0013)`,
    }));
}
