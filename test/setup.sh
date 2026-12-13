#!/usr/bin/env bash
#
# Prepares the local dependencies the ASF test harness needs.
#
# The harness loads index.ts through jiti exactly as pi does, so the tests
# exercise the real shipped extension and the real shipped skill text.
#
# Safe to re-run. Idempotent by construction: every step is a `mkdir -p` or a
# `ln -sfn`, so a second run replaces the links it made and touches nothing else.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Node resolves bare imports from the importing file's directory upward, and the
# extension under test is the repo-root index.ts — so deps go in the repo root.
# ASF_SETUP_NM redirects the target so a test can bootstrap a scratch tree without
# repairing the checkout it is testing.
NM="${ASF_SETUP_NM:-$(cd "$HERE/.." && pwd)/node_modules}"

PI_ROOT="${PI_ROOT:-$(npm root -g 2>/dev/null)/@earendil-works/pi-coding-agent}"
if [ ! -d "$PI_ROOT" ]; then
  echo "error: cannot find pi-coding-agent. Set PI_ROOT to its install path." >&2
  exit 1
fi

PI_NM="$PI_ROOT/node_modules"
for dep in jiti typebox; do
  if [ ! -d "$PI_NM/$dep" ]; then
    echo "error: $PI_NM/$dep not found" >&2
    exit 1
  fi
done

mkdir -p "$NM/@earendil-works"
ln -sfn "$PI_NM/jiti" "$NM/jiti"
ln -sfn "$PI_NM/typebox" "$NM/typebox"
ln -sfn "$PI_ROOT" "$NM/@earendil-works/pi-coding-agent"

# Link every package the pi install exposes, not a hardcoded list.
#
# The list was `pi-coding-agent` alone, and the repo also imports
# `@earendil-works/pi-ai`. This checkout ran because an earlier `npm install` had
# left a real `pi-ai` directory behind; a fresh worktree has no such history and
# every suite died with `Cannot find module '@earendil-works/pi-ai'`. Linking the
# set means a package the repo imports tomorrow cannot fail on a fresh checkout.
if [ -d "$PI_NM/@earendil-works" ]; then
  for pkg in "$PI_NM/@earendil-works"/*; do
    [ -e "$pkg" ] || continue
    name="$(basename "$pkg")"
    [ "$name" = "pi-coding-agent" ] && continue
    ln -sfn "$pkg" "$NM/@earendil-works/$name"
  done
fi

echo "test dependencies ready"
