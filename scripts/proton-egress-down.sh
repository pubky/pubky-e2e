#!/usr/bin/env bash
# Tears the Proton tunnel down. Safe when it was never started.
set -euo pipefail

if ip link show wg0 >/dev/null 2>&1; then
  set +e
  wg_output="$(sudo wg-quick down wg0 2>&1)"
  wg_status=$?
  set -e
  printf '%s\n' "$wg_output" | grep -viE 'privatekey|presharedkey' || true
  if [ "$wg_status" -ne 0 ]; then
    echo "wg-quick down failed. Continuing so artefacts can still upload." >&2
  else
    echo "Proton tunnel is down."
  fi
else
  echo "Proton tunnel was not up."
fi

sudo rm -f /etc/wireguard/wg0.conf
rm -f /tmp/wg0.conf /tmp/github-meta.json
exit 0
