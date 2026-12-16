#!/usr/bin/env bash
# pi-aia-asf release script — auto-version + changelog + tag + push + publish.
#
# Usage:   npm run release [patch|minor|major]   (default: patch)
# Requires: npm login (done once), git remote configured, gh CLI for PR-less push
#   or a configured git remote with push access.
set -euo pipefail

LEVEL="${1:-patch}"
case "$LEVEL" in
  patch|minor|major) ;;
  *) echo "Usage: npm run release [patch|minor|major]" >&2; exit 1 ;;
esac

# Must be run from the repo root
cd "$(dirname "$0")/.."

# Sanity checks
[ -f package.json ] || { echo "package.json not found" >&2; exit 1; }
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { echo "not a git repo" >&2; exit 1; }
git diff --quiet || { echo "working tree dirty — commit or stash first" >&2; exit 1; }
npm whoami >/dev/null 2>&1 || { echo "not logged in to npm — run 'npm login' first" >&2; exit 1; }

# The gates run before anything is versioned, tagged or published. They used to
# live only in habit: a release could ship with a type error or a red suite
# because nothing between "npm run release" and npm publish ever ran them.
#
# Preflight FIRST, and at the release bar. A release installs the published package
# into a throwaway prefix, which is hundreds of megabytes; the suite bar is far lower.
# 0.21.29 was published and then could not be verified because /tmp was full — the
# worst state a release can be in, and one a disk check at the start would have
# prevented. The suite's own preflight runs at the suite bar and cannot catch this.
echo "── gate: preflight ──────────────────────────────────────────"
node scripts/preflight.mjs --release || { echo "release refused: preflight failed" >&2; exit 1; }

# The release gates write hundreds of megabytes of temp trees (a published-package
# install, a byte-for-byte comparison copy). The suite checks its own leaks; nothing
# checked the release's, and a release that leaves 500 MB behind is how the NEXT one
# fails with a quota error that looks like a code bug.
LEAK_SNAP="$(mktemp)"
trap 'rm -f "$LEAK_SNAP"' EXIT
node test/leaks.mjs snapshot > "$LEAK_SNAP"
echo "── gate: typecheck ──────────────────────────────────────────"
npm run --silent check || { echo "release refused: typecheck failed" >&2; exit 1; }
echo "── gate: test suite ─────────────────────────────────────────"
npm test || { echo "release refused: test suite failed" >&2; exit 1; }

OLD_VERSION=$(node -p "require('./package.json').version")

# A release with nothing to say is a release nobody can read. The changelog block below
# used to fall back to "(describe changes for X)" when [Unreleased] was empty — and
# because the test suite runs BEFORE the changelog is written, no test ever saw the
# placeholder. It shipped: 0.28.1 went out with "- (describe changes for 0.28.1)" and the
# anti-pattern suite only caught it on the NEXT run, after the tag and the publish. So the
# check runs here, before anything is bumped, and it refuses rather than writing a
# placeholder nobody will read.
#
# ADR-0007 — a release is not done until the copy pi loads matches the registry
# byte-for-byte, and version equality alone is not proof. This guard is the same rule
# applied to the release's own description: the artifact that ships must say what it is,
# and "the version string is right" is not the same as "the release is readable".
node scripts/changelog-guard.mjs CHANGELOG.md || exit 1

NEW_VERSION=$(npm version "$LEVEL" --no-git-tag-version)

# Update changelog: give the release its own version section.
# If [Unreleased] already holds real entries (the normal case — you write them
# as you work), MOVE them under the new version heading. Inserting a
# "(describe changes)" placeholder on top of them left two '### Added' blocks
# plus a placeholder to hand-delete, which happened for 0.10.0 and again for
# 0.11.0. The empty case is refused above, so the placeholder branch is gone: a release
# that cannot describe itself does not happen.
TODAY=$(date +%Y-%m-%d)
node - "$NEW_VERSION" "$TODAY" <<'EOF'
const fs = require('fs');
const [v, today] = process.argv.slice(2);
const vv = v.replace(/^v/, '');
let cl = fs.readFileSync('CHANGELOG.md', 'utf-8');
if (!cl.includes(`## [${vv}]`)) {
  const re = /(## \[Unreleased\]\n)([\s\S]*?)(?=\n## \[|$)/;
  const m = cl.match(re);
  const body = m ? m[2].trim() : '';
  const section = body
    ? `## [Unreleased]\n\n## [${vv}] - ${today}\n\n${body}\n`
    : null;
  if (!section) {
    console.error(`release refused: [Unreleased] is empty — nothing to write under ${vv}`);
    process.exit(1);
  }
  if (m) cl = cl.replace(re, () => section);
  else cl = cl.replace('## [Unreleased]\n', section + '\n');
  fs.writeFileSync('CHANGELOG.md', cl);
}
EOF

git add package.json CHANGELOG.md
[ -f package-lock.json ] && git add package-lock.json
git commit -m "chore: release $NEW_VERSION"
# Annotated on purpose: `git push --follow-tags` only pushes annotated tags, so a
# lightweight tag here would leave the release untagged on GitHub.
git tag -a "$NEW_VERSION" -m "Release $NEW_VERSION"

# Push and publish
git push --follow-tags
git push origin "$NEW_VERSION"
npm publish

# Gate: the publish actually landed. `npm publish` exits 0 when npm ACCEPTS the
# upload; npm can then hold the version in its staging queue for minutes, during
# which the packument may not list it and the tarball is not installable. Without
# this poll the script printed "✅ Released" for a version nobody could install.
echo "── gate: publish landed ─────────────────────────────────────"
PKG_NAME=$(node -p "require('./package.json').name")
node - "$PKG_NAME" "${NEW_VERSION#v}" <<'EOF' || exit 1
const [name, version] = process.argv.slice(2);
const tarball = `https://registry.npmjs.org/${encodeURIComponent(name)}/-/${name}-${version}.tgz`;
const url = `https://registry.npmjs.org/${encodeURIComponent(name)}?t=${Date.now()}`;
// npm routinely holds a fresh publish in staging for several minutes; a narrow
// window calls real releases INCOMPLETE and trains people to ignore the gate.
const DEADLINE = Date.now() + 1_200_000;
const START = Date.now();
const landed = async () => {
  try {
    const res = await fetch(url, { headers: { "Cache-Control": "no-cache" } });
    if (!res.ok) return false;
    const doc = await res.json();
    if (!doc.versions?.[version]) return false;
    // Listing the version is not enough — an install needs the bytes.
    const t = await fetch(tarball, { method: "HEAD" });
    return t.ok;
  } catch {
    return false;
  }
};
(async () => {
  let attempt = 0;
  while (Date.now() < DEADLINE) {
    attempt++;
    if (await landed()) {
      console.log(`published: ${name}@${version} is installable from the registry`);
      return;
    }
    // Say something while waiting: a silent 20 minutes looks like a hung script.
    if (attempt % 6 === 0) console.log(`  waiting for npm to serve ${name}@${version} — ${Math.round((Date.now() - START) / 1000)}s`);
    await new Promise((r) => setTimeout(r, 5_000));
  }
  console.error(
    `release INCOMPLETE: ${name}@${version} is not installable after 20 minutes.\n` +
      `npm most likely holds it in its staging queue (security review), or rejected it.\n` +
      `The git tag exists but nobody can install this version — check\n` +
      `https://www.npmjs.com/package/${name} and the security-holds page, then\n` +
      `re-publish (a still-staged version cannot be re-published: it 409s).`,
  );
  process.exit(1);
})();
EOF

# Gate: the PUBLISHED artifact. Every gate above reads the working tree, which is how
# a package ships a tarball missing a module its own entry point imports with a green
# suite (pi-aia-browser 0.2.1). This installs the version from the registry into a
# throwaway prefix, imports the installed extension and requires the skill and the
# declared obligations to be present in the installed copy.
if [ "${BMX_SKIP_PUBLISHED_VERIFY:-}" != "1" ]; then
  echo "── gate: published artifact verified ─────────────────────"
  node scripts/verify-published.mjs "${NEW_VERSION#v}" || {
    echo "release INCOMPLETE: ${NEW_VERSION} is on the registry but the installed artifact does not load" >&2
    exit 1
  }
fi

# Gate: the copy that RUNS. The published-artifact gate loads the tarball in a
# throwaway prefix, which proves the registry is fine and says nothing about this
# machine — 0.18.0 passed every gate above while this box kept running 0.17.13,
# because the local pin was ^0.17.13 and a caret on 0.x never spans a minor. This
# installs the released version into the live pi extension dir and compares it to the
# registry byte-for-byte, so "released" can no longer mean "published somewhere".
if [ "${BMX_SKIP_LOCAL_INSTALL:-}" != "1" ]; then
  echo "── gate: local install matches the release ───────────────"
  node scripts/install-local.mjs "${NEW_VERSION#v}" || {
    echo "release INCOMPLETE: ${NEW_VERSION} is published but the extension pi actually loads is not it" >&2
    exit 1
  }
fi

echo "── gate: the release left no temp trees ──────────────────"
if ! node test/leaks.mjs verify "$LEAK_SNAP"; then
  echo "release INCOMPLETE: the gates left temp trees behind (listed above)" >&2
  exit 1
fi

echo ""
echo "✅ Released $OLD_VERSION → $NEW_VERSION"
echo "   Tag:   $NEW_VERSION"
echo "   npm:   npm:pi-aia-asf@$NEW_VERSION"
echo "   NOTE:  Update CHANGELOG.md's '### Added' section if needed, then commit."
