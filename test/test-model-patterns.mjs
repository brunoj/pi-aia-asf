/**
 * The model gate's pattern tables, tested as tables.
 *
 * `model-patterns.mjs` is a list of dialects: a cascade is declared as
 * `ON DELETE CASCADE`, as `onDelete: Cascade`, as `dependent: :destroy`, as
 * `CascadeType.REMOVE`, as a `cascade = "…delete…"` string. Each entry is a claim
 * that the dialect exists and that the pattern recognises it. No test named any of
 * them, so a pattern could stop matching and the model gate would simply report
 * fewer cascades — which reads as a cleaner project, not as a broken rule.
 *
 * Two directions per entry, because a pattern that matches everything is as useless
 * as one that matches nothing: the example must match, and a near-miss must not.
 */
import {
  CASCADE_DECL_RES,
  HANDWRITTEN_CASCADE_RES,
  PARENT_REF_RE,
  PARENT_REF_SHORTHAND_RE,
  DELETE_VERBS,
  INSERT_VERBS,
  AMBIGUOUS_VERBS,
  TAG_RE,
  IDENT,
  targetBefore,
  PERSISTENCE_PATH_RE,
  PERSISTENCE_SIGNAL_RE,
} from "../lib/code-health/model-patterns.mjs";

let pass = 0;
let fail = 0;

function chk(name, ok, detail = "") {
  if (ok) {
    pass++;
    console.log(`  PASS  ${name}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/** One example per declared dialect, so a new table entry without one fails here. */
const CASCADE_EXAMPLES = {
  "ON DELETE CASCADE": "ALTER TABLE posts ADD CONSTRAINT fk FOREIGN KEY (author) REFERENCES users(id) ON DELETE CASCADE;",
  "onDelete: Cascade": "author: { connect: { id } }, onDelete: Cascade",
  "on_delete=models.CASCADE": "author = models.ForeignKey(User, on_delete=models.CASCADE)",
  "dependent: :destroy": "has_many :posts, dependent: :destroy",
  "cascade remove": "cascade = CascadeType.REMOVE",
  'cascade = "…delete…"': 'cascade = "all-delete-orphan"',
};

export async function run() {
  console.log("=== 1. every cascade dialect has an example, and it matches ===");
  {
    const markers = CASCADE_DECL_RES.map((d) => d.marker);
    chk("every marker has an example in this test", markers.every((m) => m in CASCADE_EXAMPLES), markers.filter((m) => !(m in CASCADE_EXAMPLES)).join(","));
    chk("and this test has no example for a marker that does not exist", Object.keys(CASCADE_EXAMPLES).every((m) => markers.includes(m)), Object.keys(CASCADE_EXAMPLES).filter((m) => !markers.includes(m)).join(","));
    for (const [marker, example] of Object.entries(CASCADE_EXAMPLES)) {
      const decl = CASCADE_DECL_RES.find((d) => d.marker === marker);
      chk(`${marker} matches its example`, decl && decl.re.test(example), example);
    }
  }

  console.log("=== 2. a cascade declaration is not a plain foreign key ===");
  {
    // The non-trigger that matters: a FK without an action is a reference, not a
    // cascade. If every FK counted, the model gate would demand a declaration for
    // every relationship and the demand would be waived wholesale.
    const plainFk = "ALTER TABLE posts ADD CONSTRAINT fk FOREIGN KEY (author) REFERENCES users(id);";
    chk("NEGATIVE: a plain FK matches no cascade dialect", CASCADE_DECL_RES.every((d) => !d.re.test(plainFk)), CASCADE_DECL_RES.filter((d) => d.re.test(plainFk)).map((d) => d.marker).join(","));
    chk("NEGATIVE: a RESTRICT action is not a cascade", CASCADE_DECL_RES.every((d) => !d.re.test("FOREIGN KEY (a) REFERENCES b(id) ON DELETE RESTRICT")));
    chk("NEGATIVE: an unrelated onDelete value is not a cascade", !CASCADE_DECL_RES.some((d) => d.marker === "onDelete: Cascade" && d.re.test("onDelete: SetNull")));
  }

  console.log("=== 3. every hand-written cascade names a store family ===");
  {
    chk("each entry says which family it belongs to", HANDWRITTEN_CASCADE_RES.every((d) => typeof d.store === "string" && d.store.length > 0));
    chk("each entry has a marker and a pattern", HANDWRITTEN_CASCADE_RES.every((d) => d.marker && d.re instanceof RegExp));
    const doc = HANDWRITTEN_CASCADE_RES.find((d) => d.marker.includes("deleteMany"));
    chk("a deleteMany by reference is a hand-written cascade", doc && doc.re.test("await db.collection('comments').deleteMany({ postId })"));
    chk("NEGATIVE: a single deleteOne is not a cascade", doc && !doc.re.test("await db.collection('comments').deleteOne({ id })"));
  }

  console.log("=== 4. a parent reference is a reference, not an id ===");
  {
    // The pattern reads a KEY in an object literal (`postId: id`), not a bare name:
    // a bare `orderId` in a parameter list is not a reference to a parent row.
    chk("postId: id is a parent reference", PARENT_REF_RE.test("{ postId: id }"));
    chk("author_id: x is a parent reference", PARENT_REF_RE.test("{ author_id: x }"));
    chk("NEGATIVE: id: x is not a parent reference", !PARENT_REF_RE.test("{ id: x }"));
    chk("NEGATIVE: _id: x is not a parent reference", !PARENT_REF_RE.test("{ _id: x }"));
    chk("NEGATIVE: a bare name is not a reference", !PARENT_REF_RE.test("orderId"));
    chk("a shorthand object with postId is a reference", PARENT_REF_SHORTHAND_RE.test("{ postId, createdAt }"));
    chk("NEGATIVE: a shorthand object with only id is not", !PARENT_REF_SHORTHAND_RE.test("{ id, createdAt }"));
  }

  console.log("=== 5. verbs are classified, and the ambiguous ones are named ===");
  {
    chk("deleteMany is a delete", DELETE_VERBS.test("deleteMany"));
    chk("createMany is an insert", INSERT_VERBS.test("createMany"));
    chk("NEGATIVE: find is neither", !DELETE_VERBS.test("find") && !INSERT_VERBS.test("find"));
    chk("delete is ambiguous, because a Map has one too", AMBIGUOUS_VERBS.test("delete"));
    chk("NEGATIVE: deleteMany is not ambiguous", !AMBIGUOUS_VERBS.test("deleteMany"));
    chk("every ambiguous verb is also a delete or an insert", ["delete", "remove", "removeAll", "destroy", "save", "upsert", "create", "insert"].every((v) => AMBIGUOUS_VERBS.test(v) && (DELETE_VERBS.test(v) || INSERT_VERBS.test(v))));
  }

  console.log("=== 6. a declaration tag and a waiver tag are different tags ===");
  {
    const decl = TAG_RE.exec("// asf-model: post owns comments");
    const accept = TAG_RE.exec("// asf-model-accept: legacy table");
    chk("asf-model: declares", decl && decl[1] === undefined);
    chk("asf-model-accept: waives", accept && accept[1] === "-accept");
    chk("NEGATIVE: an unrelated comment is neither", !TAG_RE.test("// TODO: fix this"));
  }

  console.log("=== 7. a target is read from the call, not from the line ===");
  {
    chk("a named target wins", targetBefore("db.collection('comments').deleteMany(", 30) === "comments");
    // The index is where the VERB starts, which is how the scanner calls it.
    const line = "await posts.deleteMany(";
    chk("a dotted receiver is reduced to its last segment", targetBefore(line, line.indexOf("deleteMany")) === "posts", String(targetBefore(line, line.indexOf("deleteMany"))));
    chk("NEGATIVE: no target means null", targetBefore("deleteMany(", 0) === null);
    chk("IDENT strips quoting and takes the last segment", IDENT("`public.posts`") === "posts");
    chk("NEGATIVE: IDENT of nothing is empty", IDENT("") === "");
  }

  console.log("=== 8. a persistence path and a persistence signal are different questions ===");
  {
    chk("migrations/ is a persistence path", PERSISTENCE_PATH_RE.test("db/migrations/001.sql"));
    chk("a .prisma file is a persistence path", PERSISTENCE_PATH_RE.test("schema.prisma"));
    chk("NEGATIVE: a component is not a persistence path", !PERSISTENCE_PATH_RE.test("src/components/Button.tsx"));
    chk("a transaction is a persistence signal", PERSISTENCE_SIGNAL_RE.test("await db.transaction(async (t) => {})"));
    chk("NEGATIVE: a pure function is not a persistence signal", !PERSISTENCE_SIGNAL_RE.test("export const add = (a, b) => a + b;"));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}
