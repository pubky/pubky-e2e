#!/usr/bin/env bash
# Asks the emulator which country its own traffic exits from.
# The emulator has no curl on every image. A missing tool does not fail the job:
# seller-listing and marketplace-sell-buy still read the shop edge country, which gates selling.
set -euo pipefail

mkdir -p artifacts/diagnostics
if [ -n "${SELLER_SKIP_REASON:-}" ]; then
  echo "Emulator egress check skipped. ${SELLER_SKIP_REASON}"
  printf '%s\n' "Emulator egress check skipped. ${SELLER_SKIP_REASON}" > artifacts/diagnostics/emulator-exit.txt
  exit 0
fi

country=""
for _attempt in 1 2 3 4 5; do
  country="$(adb shell 'curl -fsS --max-time 20 https://ifconfig.co/country-iso' 2>/dev/null | tr -d '\r\n\t ' || true)"
  if printf '%s' "$country" | grep -Eq '^[A-Za-z]{2}$'; then
    break
  fi
  country="$(adb shell 'toybox wget -qO- https://ifconfig.co/country-iso' 2>/dev/null | tr -d '\r\n\t ' || true)"
  if printf '%s' "$country" | grep -Eq '^[A-Za-z]{2}$'; then
    break
  fi
  country=""
  sleep 3
done

if [ -z "$country" ]; then
  echo "Emulator country check had no curl or wget result. The shop client-region check still gates selling."
  printf '%s\n' 'Emulator country check had no curl or wget result.' > artifacts/diagnostics/emulator-exit.txt
  exit 0
fi

printf '%s\n' "Emulator exit country: ${country}" > artifacts/diagnostics/emulator-exit.txt
npx tsx scripts/assert-country.ts "$country" "Emulator exit"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  echo "Emulator exit country: ${country}." >> "$GITHUB_STEP_SUMMARY"
fi
