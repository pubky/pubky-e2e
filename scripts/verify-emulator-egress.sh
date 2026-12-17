#!/usr/bin/env bash
# Asks the emulator which country its own traffic exits from.
# The emulator has no curl on every image. A missing tool does not fail the job:
# marketplace-sell-buy-bitkit still reads the shop edge country, which is the check that gates selling.
set -euo pipefail

mkdir -p artifacts/diagnostics
if [ -n "${SELLER_SKIP_REASON:-}" ]; then
  echo "Emulator egress check skipped. ${SELLER_SKIP_REASON}"
  printf '%s\n' "Emulator egress check skipped. ${SELLER_SKIP_REASON}" > artifacts/diagnostics/emulator-exit.txt
  exit 0
fi

has_curl=false
has_wget=false
if adb shell 'command -v curl >/dev/null 2>&1' 2>/dev/null; then
  has_curl=true
elif adb shell 'toybox --list 2>/dev/null | grep -qx wget' 2>/dev/null; then
  has_wget=true
fi

if [ "$has_curl" = false ] && [ "$has_wget" = false ]; then
  echo "Emulator image has neither curl nor toybox wget. Skipping emulator egress probe; marketplace-sell-buy-bitkit still checks the shop client-region."
  printf '%s\n' 'Emulator country check skipped: image has neither curl nor toybox wget.' > artifacts/diagnostics/emulator-exit.txt
  exit 0
fi

country=""
for _attempt in 1 2 3 4 5; do
  if [ "$has_curl" = true ]; then
    country="$(adb shell 'curl -fsS --max-time 20 https://ifconfig.co/country-iso' 2>/dev/null | tr -d '\r\n\t ' || true)"
  else
    country="$(adb shell 'toybox wget -qO- https://ifconfig.co/country-iso' 2>/dev/null | tr -d '\r\n\t ' || true)"
  fi
  if printf '%s' "$country" | grep -Eq '^[A-Za-z]{2}$'; then
    break
  fi
  country=""
  sleep 3
done

if [ -z "$country" ]; then
  echo "::warning::Emulator country check had no curl or wget result after 5 probes."
  printf '%s\n' 'Emulator country check had no curl or wget result.' > artifacts/diagnostics/emulator-exit.txt
  if [ "${CI:-}" = "true" ] || [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "Emulator egress probe failed on CI despite curl/wget being available." >&2
    exit 1
  fi
  exit 0
fi

printf '%s\n' "Emulator exit country: ${country}" > artifacts/diagnostics/emulator-exit.txt
npx tsx scripts/assert-country.ts "$country" "Emulator exit"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  echo "Emulator exit country: ${country}." >> "$GITHUB_STEP_SUMMARY"
fi
