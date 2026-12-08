#!/usr/bin/env bash
# Download the regtest Bitkit APK published by .github/workflows/bitkit-apk.yml.
#
# Resolution order:
#   1. BITKIT_APK_PATH, copied into aut/bitkit_e2e.apk
#   2. An existing aut/bitkit_e2e.apk, unless BITKIT_APK_REFRESH=1 or BITKIT_APK_VERSION is set
#   3. A pubky-e2e GitHub release. BITKIT_APK_VERSION may be "v1.2.3" or "bitkit-v1.2.3".
#      Otherwise the newest release whose tag starts with bitkit- and whose assets
#      include bitkit_e2e.apk.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/aut"
OUT="$DEST/bitkit_e2e.apk"
REPO="${BITKIT_APK_REPO:-${GITHUB_REPOSITORY:-pubky/pubky-e2e}}"
mkdir -p "$DEST"

if [[ -n "${BITKIT_APK_PATH:-}" ]]; then
  if [[ ! -f "$BITKIT_APK_PATH" ]]; then
    echo "BITKIT_APK_PATH is set but the file does not exist." >&2
    exit 1
  fi
  cp "$BITKIT_APK_PATH" "$OUT"
  echo "Copied APK from BITKIT_APK_PATH into aut/bitkit_e2e.apk"
  exit 0
fi

if [[ -f "$OUT" && -z "${BITKIT_APK_VERSION:-}" && "${BITKIT_APK_REFRESH:-}" != "1" ]]; then
  echo "aut/bitkit_e2e.apk already present"
  exit 0
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "gh is required to download the Bitkit APK release. Set BITKIT_APK_PATH to use a local file." >&2
  exit 1
fi

release_tag=""
if [[ -n "${BITKIT_APK_VERSION:-}" ]]; then
  case "$BITKIT_APK_VERSION" in
    *[!A-Za-z0-9._-]*)
      echo "BITKIT_APK_VERSION contains unsupported characters." >&2
      exit 1
      ;;
    bitkit-*)
      release_tag="$BITKIT_APK_VERSION"
      ;;
    *)
      release_tag="bitkit-$BITKIT_APK_VERSION"
      ;;
  esac
else
  release_tag="$(
    gh api "repos/${REPO}/releases?per_page=100" \
      --jq '[.[] | select(.draft | not) | select(.tag_name | startswith("bitkit-")) | select(any(.assets[]; .name == "bitkit_e2e.apk"))][0].tag_name // ""'
  )"
fi

if [[ -z "$release_tag" || "$release_tag" == "null" ]]; then
  echo "No pubky-e2e release tagged bitkit-* carries bitkit_e2e.apk yet." >&2
  echo "Run the Bitkit regtest APK workflow, or set BITKIT_APK_PATH / BITKIT_APK_VERSION." >&2
  exit 1
fi

echo "Downloading $release_tag from $REPO"
gh release download "$release_tag" --repo "$REPO" --pattern bitkit_e2e.apk --dir "$DEST" --clobber

if [[ ! -f "$OUT" ]]; then
  echo "Download finished but aut/bitkit_e2e.apk is missing." >&2
  exit 1
fi

echo "Saved aut/bitkit_e2e.apk from $release_tag"
