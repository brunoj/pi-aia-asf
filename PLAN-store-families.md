# PLAN — behavioural access-path rules, one set per store family

Status: **awaiting approval**
Scale: major (a new subsystem)
Specs: `spc-1796516524428-58588` (all families), `spc-1796516825579-26887` (rules are behavioural, not product-specific)

## Goal

pi-aia-asf must judge a project's database design by **what its access paths do**,
not by which driver it imports. A rule like "MongoDB indexes must follow ESR" is a
product rule: it dies the day the project moves to DynamoDB, and it says nothing
about Qdrant. A rule like "the key's leading components must be the query's
equality components" is a behaviour rule: it holds for MongoDB, Postgres, Cassandra,
Neo4j and Elasticsearch, and it can be checked the same way in each.

So: **families are access models, rules are invariants, checks read behaviour.**
A product is never named in a rule. Adding a new database means classifying it by
how it is accessed — not editing a list.

## The families (access models, not products)

A family is defined by *how data is retrieved*, and each has one distinguishing
property the rules key on:

| Family | Retrieval is by | Distinguishing property |
|---|---|---|
| **document** | predicate over a field map | keys are arbitrary field sets; no declared schema |
| **relational** | predicate over declared columns | schema + constraints + joins |
| **vector** | similarity to a query embedding | approximate index with a metric and a dimension |
| **key-value** | exact key | one key, no predicate |
| **wide-column** | partition key + clustering key | ordered partitions, bounded scans |
| **search** | term match over analysed text | inverted index, analysis chain |
| **graph** | traversal from a node | edges are first-class |
| **time-series** | time range | time is the partition axis |

A project may have several. `document + vector` is the common case (MongoDB for
records, Qdrant for embeddings) and the gate must judge both.

## Classification is behavioural

`lib/code-health/store-family.mjs` classifies from **evidence in the code**, never
from a package name:

| Signal | What it proves |
|---|---|
| query grammar (`SELECT … FROM`, `MATCH (n)`, `db.collection(…).find(…)`, `similarity_search`) | the retrieval model |
| index declaration shape (`{a: 1, b: -1}`, `CREATE INDEX … USING hnsw`, `PUT /collections/…/index`, mapping JSON) | what the engine can serve |
| predicate shape (field map, column list, similarity operator, term query, key equality) | what a read asks for |
| write shape (upsert by key, insert, append) | identity model |

A driver name is a **hint that raises confidence, never the classifier**. If the
evidence does not identify a family, the store is reported `undeclared` — the gate
does not guess, and it does not fall back to "assume MongoDB".

The declaration (`.asf/store.json`) supplies only what behaviour cannot show:
which field a wrapper injects, which entities are hot, the embedding dimension and
metric, the tenant field. It never supplies the family when the code contradicts it.

## The invariants

Ten rules. Each names the families it applies to, what the check reads, and the
non-trigger that must stay silent. A rule that fires on everything gets waived
wholesale, so the non-trigger is part of the rule.

### A1 — A read is served by a key, not a scan

*Applies to:* all families.
*Invariant:* every read names a predicate the store can serve from a key or index;
a read with no predicate is a full scan and must be declared cold.
*Check:* the query's predicate set is non-empty and maps to a declared key/index.
*Non-trigger:* a read of an entity declared `cold` with a reason; a read of a
bounded partition.

### A2 — The key's leading components are the query's equality components

*Applies to:* document, relational, wide-column, graph, search.
*Invariant:* the index/key's prefix must be exactly the set of fields the query
matches by equality, in the same order. Sort keys follow equality; range keys come
last unless the range is selective enough to justify leading (measured, not
assumed).
*Check:* parse the predicate into equality / sort / range sets; compare against the
declared key order.
*Non-trigger:* a query whose equality set is a prefix of a longer key; a key with
extra trailing fields.
*This is ESR generalised.* ESR is the document-family instance of A2, not a rule of
its own.

### A3 — A field injected by a wrapper is declared, and leads every key it touches

*Applies to:* document, relational, vector, search.
*Invariant:* when a wrapper adds a field to every predicate (tenant, project,
workspace), that field is part of every query's equality set — so it must lead
every key on the entities the wrapper touches. An index that omits it is an index
that cannot serve the query the wrapper actually sends.
*Check:* the wrapper declares `asf-scope: <field>`; every key declaration on the
entities it touches has that field first.
*Non-trigger:* entities the wrapper does not touch; a key on a field set the
wrapper never injects.
*This is the betamaxx incident as a behaviour rule:* the field was invisible at the
call site because the wrapper added it, and the index was correct for the code that
was written rather than the query that was sent.

### A4 — An approximate index is queried with the parameters it was built for

*Applies to:* vector.
*Invariant:* the similarity operator's metric must match the index's metric, the
query's dimension must match the index's dimension, and the search parameters
(`probes`, `ef_search`) must be set or their defaults accepted with a reason.
*Check:* operator ↔ metric declaration; dimension ↔ declared model dimension;
parameter presence.
*Non-trigger:* an exact scan declared as intentional (small corpus, 100% recall
required) with a reason.

### A5 — A filter combined with a ranked retrieval must be indexable in the same path

*Applies to:* vector, search.
*Invariant:* a field used to filter alongside a similarity or term query must have
an index the engine can use *during* the search — a payload index, a keyword
mapping, a btree — not a post-filter that silently drops results.
*Check:* every filter field in a ranked query has a declared index of the right
kind for that family.
*Non-trigger:* a filter field declared cold on a bounded corpus.

### A6 — A query bounds the partition it scans

*Applies to:* wide-column, time-series, key-value.
*Invariant:* a query names the partition key (and, for time-series, a time range).
An unbounded cross-partition scan is a finding, and an explicit "allow filtering"
escape is the finding written down.
*Check:* the predicate contains the partition key; time-series predicates contain a
range on the time column.
*Non-trigger:* a scan declared as a maintenance job with a reason.

### A7 — Every derived copy has an owner and a deletion path

*Applies to:* all families.
*Invariant:* an embedding, a search document, a cache entry, a graph edge, a
materialised view — anything derived from a source record — must name its owner and
the event that removes it. An orphan is a model defect, and in a store with no
cascades the deletion path *is* the cascade decision.
*Check:* every derived entity has an `asf-model:` declaration naming owner and
deletion path, or a finding.
*Non-trigger:* a derived copy that is rebuilt from source on read (no stored state).

### A8 — No rebuild-by-delete over state that has identity

*Applies to:* all families.
*Invariant:* deleting and re-inserting to "refresh" destroys identity and any state
attached to it. Upsert on a stable identity instead.
*Check:* a delete and an insert of the same entity within a bounded window.
*Non-trigger:* a genuine replace where the entity has no inbound references and no
attached state, declared with why both are absent.
*This is 06j M3, unchanged, generalised beyond SQL.*

### A9 — The access path is asserted, not assumed

*Applies to:* all families.
*Invariant:* a test asserts the path — a query plan, a recall comparison against an
exact search, a bounded scan count. A benchmark on an empty store proves nothing.
*Check:* a test exists that asserts a family-appropriate path signal, per entity
that is read.
*Non-trigger:* an entity declared cold with a reason.
*This is `planAssertion`, generalised: the signal differs per family, the invariant
does not.*

### A10 — An unclassified store is reported, never assumed

*Applies to:* the gate itself.
*Invariant:* when the evidence does not identify a family, the report says
`undeclared` and names what it saw. A gate that silently falls back to one family's
rules is a gate that lies about the other families.
*Check:* classification confidence; every store appears in the report with its
family or `undeclared`.

### A11 — A query is issued once per unit of work

*Applies to:* all families.
*Invariant:* the cost of a request is the number of round trips it makes, not the
number of rows it touches. So: no query inside a loop over rows (N+1), no
unbounded read over an entity that grows, no two identical queries in one unit of
work, and no fetching a whole record to read one field.
*Check:* a query call inside a loop whose bound is a result set; a read with no
limit on an entity declared unbounded; two queries with the same predicate and
projection in one function; a projection that selects every field where the caller
uses one.
*Non-trigger:* a loop over a bounded constant (a fixed list of ids); a deliberate
full read of a cold, small entity with a reason; a query repeated across two
different units of work.
*This is the rule that turns "the database is slow" into a number:* 1,044 rows
examined to return nothing is an access-path defect, but 1,044 round trips to
render one screen is a query-discipline defect, and they are fixed differently.

### A12 — One module owns an entity's access

*Applies to:* all families.
*Invariant:* an entity is read and written through one module. Domain logic does
not speak a driver's API, and a query does not live in a route or a UI handler.
An entity touched from many modules cannot be reshaped safely, because nobody can
see all the callers.
*Check:* the number of distinct modules that issue a query against an entity; a
driver call outside the module that owns the entity.
*Non-trigger:* a migration or a seed script, declared as such; a read-only
reporting module declared as a second owner with a reason.
*This is the architecture half of A7:* an orphaned derived copy is a model defect,
and an entity with no owner is the reason the defect was possible.

### A13 — The structure matches the access pattern, and re-tooling is triggered

*Applies to:* all families.
*Invariant:* the shape of the data — normalised or denormalised, embedded or
referenced, materialised or computed, one collection or two — is a decision made
for a named access pattern, and it is revisited when that pattern changes. A
structure that no longer matches its access pattern is a recorded re-tooling
trigger, not a hope that someone notices.
*Check:* every entity declares the access pattern it serves (`asf-structure:`);
the declaration is compared against the queries actually issued. A pattern the
structure does not serve is a finding.
*Non-trigger:* an entity declared as a log or an append-only ledger, where the
access pattern is "append and scan by time".
*Why this is a rule and not advice:* the incident behind this work had a structure
that was correct when it was written and wrong eighteen months later. Nothing in
the factory asked whether the shape still fit; the CPU asked instead.

### A14 — A migration is expand, migrate, contract — and it declares what happens to existing data

*Applies to:* relational, document, wide-column, search (any store with a shape).
*Invariant:* a schema change and the code change that depends on it are separate
steps. Expand: add the new shape, write both. Migrate: backfill, verify. Contract:
remove the old shape only after no code reads it. A migration is idempotent,
reversible or carries a declared rollback, and every shape change says what happens
to the rows that already exist — backfilled, defaulted, or explicitly discarded
with a reason.
*Check:* a destructive operation (drop, rename, narrow, add-not-null) in the same
change as code that still references the old shape; a migration without
`IF NOT EXISTS` / idempotent guard; a shape change with no backfill and no default;
a `DROP` with no declared destination for the data.
*Non-trigger:* a migration on an empty table declared as such; a change to a
column nothing reads, with the search that proves it.
*This is where "careful and safe handling of existing data" becomes checkable:* a
migration that cannot be re-run, cannot be undone, and does not say where the old
data went is three findings, not one.

## Metrics

| Metric | Level | What it reports |
|---|---|---|
| `storeFamily` | model | **new** — each store, its family or `undeclared`, and the evidence that classified it |
| `indexCoverage` | model | extend: A1 + A3 (a read with no key, a key missing the scope field) |
| `accessPathShape` | model | **new** — A2, A4, A5, A6 (key prefix, metric agreement, filter co-indexing, partition bound) |
| `planAssertion` | model | extend: A9 (family-appropriate path signal) |
| `modelFindings` | model | extend: A7 (derived-copy ownership) alongside the existing cascade rules |
| `queryDiscipline` | model | **new** — A11 (N+1, unbounded read, repeated query, missing projection) |
| `entityOwnership` | model | **new** — A12 (entities touched from many modules, driver calls outside the owner) |
| `structureFit` | model | **new** — A13 (declared access pattern vs the queries actually issued) |
| `migrationSafety` | model | **new** — A14 (destructive change with live readers, non-idempotent, no backfill, no rollback) |

`storeFamily` ships first and alone: it turns the gate from "MongoDB rules on every
project" into "each project judged by the stores it actually uses", and it makes
every later metric honest about what it did not judge.

## Standards

- `06j-data-model.md` gains **§8 Access models** — the eight families, A7 and A8 as
  model rules, and the declaration format. Ownership classes stay, restated as the
  relational/document instance of A7.
- `06j-data-model.md` gains **§9 Structures and evolution** — A12, A13, A14: who owns
  an entity, how a structure is chosen and revisited, and how a shape change is
  expanded, migrated and contracted without losing data.
- `06k-performance.md` gains **§11 Access-path invariants** — A1–A6 and A9, each
  with the non-trigger, because a rule without its exception is a rule people
  disable.
- `06k-performance.md` gains **§12 Query discipline** — A11, with the round-trip
  budget and the N+1 shape that the gate detects.
- `SKILL.md` index and DoD updated.
- **ADR-0013**: rules are behavioural invariants per access model; a product is
  classified by behaviour, never by name; an unclassified store is reported.
- **ADR-0014**: a structure is a decision with an access pattern attached, and a
  migration is expand-migrate-contract — the two together are what make re-tooling
  safe rather than brave.

## Work packages

| # | Package | Depends on | Size |
|---|---|---|---|
| 1 | `store-family.mjs`: evidence extraction, classification, `storeFamily` metric, `undeclared` reporting | — | ~220 |
| 2 | A1 + A3: bounded read, scope field (the betamaxx shape) | 1 | ~150 |
| 3 | A2: key-prefix rule across document / relational / wide-column / graph / search | 1 | ~180 |
| 4 | A4 + A5: approximate index agreement, filter co-indexing | 1 | ~150 |
| 5 | A6 + A7 + A8: partition bound, derived-copy ownership, rebuild-by-delete generalised | 1 | ~180 |
| 6 | A9: family-appropriate plan assertion | 1 | ~100 |
| 7 | A11: query discipline — N+1, unbounded read, repeated query, projection | 1 | ~160 |
| 8 | A12: entity ownership and driver calls outside the owner | 1 | ~120 |
| 9 | A13: declared access pattern vs issued queries | 1 | ~130 |
| 10 | A14: migration safety — expand-migrate-contract, idempotence, backfill | 1 | ~170 |
| 11 | 06j §8/§9, 06k §11/§12, SKILL.md, ADR-0013, ADR-0014 | 2–10 | ~200 lines prose |

Each package ships with tests, a non-trigger case per rule, and mutations. Full
suite green between packages.

## Risks

| Risk | Mitigation |
|---|---|
| Behavioural classification is fuzzy | Every classification carries its evidence in the report; low confidence → `undeclared`, not a guess. |
| A rule fires on a legitimate design | Every rule has a named non-trigger and a waiver (`asf-perf-accept`) that appears in the report. |
| Rules drift back into product names | A test asserts that no rule source names a product; the family table is the only place a product may appear, as an example. |
| A11/A12/A13 fire on ordinary code | Each has a named non-trigger (bounded loop, declared seed script, append-only log) and a waiver that appears in the report. |
| A14 demands ceremony on a greenfield project | The expand/contract steps collapse to one when there is no existing data; the migration declares "empty table" and the check accepts it. |
| The gate gets slow | One corpus pass shared by all store metrics. |
| Scope creep into schema generation | The gate checks access paths and model defects. It does not propose schemas. |

## Definition of done

- [ ] No rule names a product; a test enforces it.
- [ ] A project using two families is classified as both, and each family's rules run.
- [ ] An unrecognised store reports `undeclared` with the evidence it saw.
- [ ] A1–A9 each have a trigger test and a non-trigger test.
- [ ] The betamaxx shape (scope field absent from the key) is a finding under A3.
- [ ] The vector shape (metric mismatch, missing filter index) is a finding under A4/A5.
- [ ] The wide-column shape (query without the partition key) is a finding under A6.
- [ ] The orphan shape (embedding with no deletion path) is a finding under A7.
- [ ] A query inside a loop over rows is a finding under A11; a loop over a fixed
      list of ids is not.
- [ ] An entity queried from three modules is a finding under A12; a seed script
      declared as such is not.
- [ ] An entity whose declared access pattern no query uses is a finding under A13.
- [ ] A migration that drops a column while code still reads it is a finding under
      A14; the same migration after the code stops reading it is not.
- [ ] 06j §8/§9 and 06k §11/§12 name every family, every invariant and every
      non-trigger.
- [ ] 06j §8 and 06k §11 name every family and every invariant.
- [ ] ADR-0013 recorded; ADR-0012 extended or superseded.
- [ ] Full suite green, health pass, mutations caught for each rule.

## Out of scope

- Generating schemas or migrations.
- Connecting to a live database.
- Judging data content (cardinality, skew) — that needs a live plan, which A9 demands.
- Replacing the project's ORM or driver choices.

## Approval gate

Approve, or correct the invariant set before implementation. The invariants are the
deliverable: if A1–A10 are the right behaviours, the checks follow; if one is wrong,
every check built on it is wrong too.
