#!/usr/bin/env bash
set -euo pipefail
PILOT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PILOT_ROOT"
# Read .env.local as data through Node, not as shell code.
PUBKY_PILOT_SOURCE="$(node --input-type=module -e '
  import { existsSync } from "node:fs";
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  if (!process.env.PUBKY_IOS_SOURCE) { console.error("Set PUBKY_IOS_SOURCE in .env.local to the native iOS checkout."); process.exit(1); }
  console.log(process.env.PUBKY_IOS_SOURCE);
')"
PUBKY_PILOT_SOURCE="$(cd "$PUBKY_PILOT_SOURCE" && pwd)"
[[ -f "$PUBKY_PILOT_SOURCE/PubkyApp.xcodeproj/project.pbxproj" ]] || { echo "Not a Pubky iOS checkout: $PUBKY_PILOT_SOURCE" >&2; exit 1; }
mkdir -p .local
cd "$PUBKY_PILOT_SOURCE"
scripts/bootstrap.sh
PUBKY_PILOT_SWIFT_FLAGS='$(inherited)'
if [[ "${PILOT_SWIFT_SOLVER_WORKAROUND:-0}" == "1" ]]; then
  PUBKY_PILOT_SWIFT_FLAGS+=' -Xfrontend -solver-expression-time-threshold=60000 -Xfrontend -solver-scope-threshold=10000000'
fi
xcodebuild -project PubkyApp.xcodeproj -scheme PubkyApp -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$PILOT_ROOT/.local/ios-build" \
  -clonedSourcePackagesDirPath "$PILOT_ROOT/.local/swift-packages" \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO "OTHER_SWIFT_FLAGS=$PUBKY_PILOT_SWIFT_FLAGS" build > "$PILOT_ROOT/.local/ios-build.log" 2>&1
node "$PILOT_ROOT/scripts/write-build-info.ts" "$PUBKY_PILOT_SOURCE" "$PILOT_ROOT/.local/ios-build/Build/Products/Debug-iphonesimulator"
echo "Built .local/ios-build/Build/Products/Debug-iphonesimulator/Pubky.app"
