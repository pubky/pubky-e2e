#!/usr/bin/env bash
# Brings up Proton WireGuard when PROTONVPN_WG_CONFIG is set.
# The config is never printed. GitHub ranges stay on the runner's original gateway
# so release downloads and artefact uploads still work. Everything else, including
# the emulator's NAT, follows the tunnel.
set -euo pipefail

if [ -z "${PROTONVPN_WG_CONFIG:-}" ]; then
  if [ "${CI:-}" = "true" ] || [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "PROTONVPN_WG_CONFIG is not set on CI. Failing instead of silently skipping marketplace-sell-buy-bitkit." >&2
    exit 1
  fi
  echo "PROTONVPN_WG_CONFIG is not set. Skipping the Proton tunnel locally."
  echo "::warning::PROTONVPN_WG_CONFIG is not set. marketplace-sell-buy-bitkit will be skipped."
  if [ -n "${GITHUB_ENV:-}" ]; then
    echo "SELLER_SKIP_REASON=PROTONVPN_WG_CONFIG is not set, so marketplace-sell-buy-bitkit is skipped." >> "$GITHUB_ENV"
  fi
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "enabled=false" >> "$GITHUB_OUTPUT"
  fi
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    echo "## Proton egress" >> "$GITHUB_STEP_SUMMARY"
    echo "PROTONVPN_WG_CONFIG is not set. marketplace-sell-buy-bitkit is skipped." >> "$GITHUB_STEP_SUMMARY"
  fi
  mkdir -p artifacts/diagnostics
  printf '%s\n' 'Proton tunnel: skipped because PROTONVPN_WG_CONFIG is unset.' > artifacts/diagnostics/proton.txt
  exit 0
fi

echo "PROTONVPN_WG_CONFIG is set. Bringing the tunnel up. The config is not printed."
npx tsx scripts/mask-derived-secrets.ts
sudo apt-get update
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y wireguard-tools

config_tmp="$(mktemp)"
chmod 600 "$config_tmp"
trap 'rm -f "$config_tmp"' EXIT
npx tsx scripts/prepare-wireguard-config.ts "$config_tmp"
sudo mkdir -p /etc/wireguard
sudo cp "$config_tmp" /etc/wireguard/wg0.conf
sudo chown root:root /etc/wireguard/wg0.conf
sudo chmod 600 /etc/wireguard/wg0.conf
rm -f "$config_tmp"

default_line="$(ip -4 route show default | head -n 1)"
orig_gw="$(printf '%s\n' "$default_line" | awk '{print $3; exit}')"
orig_dev="$(printf '%s\n' "$default_line" | awk '{print $5; exit}')"
if [ -z "$orig_gw" ] || [ -z "$orig_dev" ]; then
  echo "Could not read the original IPv4 default route." >&2
  exit 1
fi
echo "Original IPv4 gateway is on ${orig_dev}."

curl -fsSL --retry 3 --max-time 30 https://api.github.com/meta -o /tmp/github-meta.json
ORIG_GW="$orig_gw" ORIG_DEV="$orig_dev" python3 - << 'PY'
import json, os, subprocess
meta = json.load(open("/tmp/github-meta.json"))
# "actions" is the runners' own address space, not GitHub's services. Pinning it
# sends unrelated Azure traffic, including geolocation sites, out the US NIC.
keys = ["hooks", "web", "api", "git", "packages", "pages", "importer", "copilot"]
cidrs = []
for key in keys:
    values = meta.get(key) or []
    if isinstance(values, list):
        cidrs.extend(values)
seen = []
for cidr in cidrs:
    if not isinstance(cidr, str) or ":" in cidr or cidr in seen:
        continue
    seen.append(cidr)
gw = os.environ["ORIG_GW"]
dev = os.environ["ORIG_DEV"]
failed = 0
for cidr in seen:
    result = subprocess.run(["sudo", "ip", "route", "replace", cidr, "via", gw, "dev", dev], capture_output=True)
    if result.returncode != 0:
        failed += 1
print(f"Pinned {len(seen) - failed} GitHub IPv4 ranges via {dev}. {failed} were not added.")
PY

for host in \
  github.com \
  api.github.com \
  codeload.github.com \
  objects.githubusercontent.com \
  release-assets.githubusercontent.com \
  github-releases.githubusercontent.com \
  pipelines.actions.githubusercontent.com \
  results-receiver.actions.githubusercontent.com
do
  getent ahostsv4 "$host" 2>/dev/null | awk '{print $1}' | sort -u | while read -r ip; do
    sudo ip route replace "${ip}/32" via "$orig_gw" dev "$orig_dev" || true
  done
done
echo "Pinned the GitHub host addresses used for releases and artefact uploads."

# Keep new connections on IPv4 so staging sees the Proton exit, not the runner's IPv6 address.
sudo sysctl -w net.ipv6.conf.all.disable_ipv6=1 >/dev/null
sudo sysctl -w net.ipv6.conf.default.disable_ipv6=1 >/dev/null
sudo modprobe wireguard || true

set +e
wg_output="$(sudo wg-quick up wg0 2>&1)"
wg_status=$?
set -e
printf '%s\n' "$wg_output" | grep -viE 'privatekey|presharedkey' || true
if [ "$wg_status" -ne 0 ]; then
  echo "wg-quick up failed." >&2
  exit "$wg_status"
fi

github_status="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 30 https://api.github.com/zen || echo "000")"
echo "GitHub API status after the tunnel: ${github_status}"
if [ "$github_status" != "200" ]; then
  echo "GitHub API was not reachable after the tunnel came up." >&2
  exit 1
fi

handshake="$(sudo wg show wg0 latest-handshakes | awk '{print $2; exit}')"
rx="$(sudo wg show wg0 transfer | awk '{print $2; exit}')"
tx="$(sudo wg show wg0 transfer | awk '{print $3; exit}')"
echo "WireGuard handshake unix ${handshake:-none}, received ${rx:-0} bytes, sent ${tx:-0} bytes."

# Azure's resolver is only reachable on the host NIC. Lookups for staging go through the tunnel.
echo "Pointing DNS at 1.1.1.1."
if [ -L /etc/resolv.conf ]; then
  sudo rm -f /etc/resolv.conf
fi
printf 'nameserver 1.1.1.1\nnameserver 9.9.9.9\n' | sudo tee /etc/resolv.conf >/dev/null

for host in ifconfig.co staging.pubky.app; do
  ip="$(getent ahostsv4 "$host" | awk '{print $1; exit}')"
  dev="unresolved"
  if [ -n "$ip" ]; then
    dev="$(ip route get "$ip" | awk '{for (i = 1; i <= NF; i++) if ($i == "dev") { print $(i + 1); exit }}')"
  fi
  echo "${host} routes via ${dev}."
done

set +e
geo_http="$(curl -4 -sS --max-time 25 -o /tmp/geo-country.txt -w '%{http_code}' https://ifconfig.co/country-iso 2>/tmp/geo-err.txt)"
geo_status=$?
set -e
geo_curl_country="$(tr -d '\r\n ' < /tmp/geo-country.txt 2>/dev/null || true)"
if printf '%s' "$geo_curl_country" | grep -Eq '^[A-Za-z]{2}$'; then
  geo_curl_country="$(printf '%s' "$geo_curl_country" | tr '[:lower:]' '[:upper:]')"
else
  geo_curl_country="unread"
fi
echo "Geolocation curl exit ${geo_status}, HTTP ${geo_http:-none}, country ${geo_curl_country} (IPv4 via ifconfig.co)."
if [ -s /tmp/geo-err.txt ]; then
  sed -E 's/[0-9]{1,3}(\.[0-9]{1,3}){3}/[ip]/g' /tmp/geo-err.txt
fi

npx tsx scripts/check-exit-country.ts
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "enabled=true" >> "$GITHUB_OUTPUT"
fi
mkdir -p artifacts/diagnostics
printf '%s\n' "Proton tunnel: up." "GitHub API status after the tunnel: ${github_status}" > artifacts/diagnostics/proton.txt
echo "Proton tunnel is up."
