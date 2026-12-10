#!/usr/bin/env bash
# Clone synonymdev/bitkit-e2e-tests at the pinned SHA into vendor/ (gitignored).
# Safe to run twice: a checkout already at that SHA is left untouched.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SHA="$(tr -d '[:space:]' < "$ROOT/BITKIT_E2E_SHA")"
DEST="$ROOT/vendor/bitkit-e2e-tests"

if [[ ! "$SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "BITKIT_E2E_SHA must be a 40-character commit SHA." >&2
  exit 1
fi

if [[ -d "$DEST/.git" ]]; then
  current="$(git -C "$DEST" rev-parse HEAD)"
  if [[ "$current" == "$SHA" ]]; then
    echo "bitkit-e2e-tests already at $SHA"
    node "$ROOT/scripts/patch-bitkit-restore.mjs"
    exit 0
  fi
  echo "Replacing bitkit-e2e-tests ($current -> $SHA)"
fi

rm -rf "$DEST"
mkdir -p "$DEST"
git -C "$DEST" init -q
git -C "$DEST" remote add origin https://github.com/synonymdev/bitkit-e2e-tests.git
git -C "$DEST" fetch -q --depth 1 origin "$SHA"
git -C "$DEST" checkout -q FETCH_HEAD

actual="$(git -C "$DEST" rev-parse HEAD)"
if [[ "$actual" != "$SHA" ]]; then
  echo "Checkout landed on $actual, expected $SHA" >&2
  exit 1
fi

echo "Checked out bitkit-e2e-tests $SHA"
node "$ROOT/scripts/patch-bitkit-restore.mjs"
