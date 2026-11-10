# Native Pubky app pilot

Local e2e.com evaluation, starting with the native iOS app. One shared set of TypeScript journeys, a platform fixture adapter, and separate iOS/Android targets. The pilot runs locally; CI is not configured.

[Local validation results](VALIDATION.md): all three journeys completed through live Codex agent steps, with form guidance needed for profile editing. After strengthening the onboarding follow assertion, the final full strict replay passed **3/3 in 63.83s**, replaying eight steps with zero model calls. The original locator comparison separately passed 9/9 with zero retries.

## Scope

| Journey | Checks |
| --- | --- |
| Onboarding | Fake Ring sign-in for a new account → choose profile name → select interest → follow suggestion → welcome shows saved name → Home |
| Compose | Publish text → post appears in Home and own profile; locator comparison also checks empty publish is disabled |
| Edit profile | Change name and bio → save → profile shows new name → reopen editor and verify both saved values |

These are **UI journeys over Debug fixtures**, not live backend or real Ring authentication tests. The app's fake SDK, Keychain, Nexus and homeserver isolate each journey. Each test reinstalls the app and explicitly launches its fixture; no whole-simulator erase or shared Keychain reset is used. A real iPhone/Ring auth test remains a later evaluation.

## Requirements and setup

- Apple Silicon Mac, Xcode and an installed iOS simulator runtime.
- Node `^22.22.3` or `>=24.8.0`.
- A local `pubky/pubky-mobile-app-ios` checkout. Follow its README for Rust and SDK build prerequisites.
- For AI mode, an existing Codex CLI ChatGPT login (`codex login status`). No gateway API key is needed.

From **this directory**:

```sh
npm ci
cp .env.example .env.local
# Set PUBKY_IOS_SOURCE to your native iOS checkout.
npm run build:ios
```

The build uses the app's checksum-pinned SDK bootstrap, builds an arm64 Debug simulator `.app`, and writes build provenance beside it. Build logs are in `.local/ios-build.log`. To supply an existing build, set `IOS_APP_PATH` instead; the runner checks the simulator platform, bundle ID and presence of the Debug fixture marker. An external build without `pilot-build.json` is recorded as such.

On Xcode 26.0.1, the app's long optional expression in `NexusModels.actor` can exceed Swift's solver limit. The local pilot build succeeded with `PILOT_SWIFT_SOLVER_WORKAROUND=1 npm run build:ios`, which raises compiler limits without editing app source. The build provenance records this option. SwiftPM also extracts several large Sentry binary variants; leave several GB free beyond the app's own build products.

Create a dedicated simulator once, choosing a device type/runtime from your installed inventory:

```sh
xcrun simctl list runtimes
xcrun simctl list devicetypes
# Example for an installed iOS 26.0 runtime:
xcrun simctl create 'Pubky Native e2e Pilot' \
  com.apple.CoreSimulator.SimDeviceType.iPhone-17 \
  com.apple.CoreSimulator.SimRuntime.iOS-26-0
```

Set `IOS_DEVICE` to its unique name or UDID. The wrapper resolves exactly one **simulator**, boots it if necessary, installs the build and passes its UDID to e2e. It never selects a real phone or a pool of unrelated booted simulators.

```sh
npm run check
npm run list
npm run test:ios:ai
# Force live model execution rather than replaying recordings:
npm run test:ios:ai -- --no-cache
# Replay existing recordings; stale recordings fail:
npm run test:ios:ai -- --strict-cache
# Original deterministic comparison, no model or login needed:
npm run test:ios:locators -- --repeat-each 3
# One journey:
npm run test:ios:ai -- tests/compose.e2e.ts
```

Every run has its own `.local/runs/<timestamp>/` with `pilot-run.json`, e2e's `report.json`, JUnit, traces and videos. Retries are explicitly zero. Dependencies are exact and locked. `.env.local`, local build products, recordings and reports are ignored by Git. The wrapper disables e2e telemetry for its runs.

## Codex AI mode

`npm run test:ios` and `npm run test:ios:ai` use Codex by default. Each journey expresses its UI actions as goals through `agent.act`; explicit locator assertions check the outcomes. Installation and fixture selection remain deterministic setup.

`@e2e-dev/acp` starts the installed `@agentclientprotocol/codex-acp` adapter, which uses Codex's existing local login. Credentials are not read or copied into this project. The preset disables the agent's own shell, file, browser, plugin and unrelated MCP tools for its test session, leaving e2e's recorded app-interaction tools. It does not modify global Codex settings.

See [e2e's coding-agent integration](https://e2e.com/docs/subscriptions#use-your-coding-agent) and [Codex authentication](https://learn.chatgpt.com/docs/auth). The profile AI goal includes a short iOS form hint about submitting Name before Bio and scrolling Save above the floating navigation; an unhinted run hit a driver error, as documented in validation.

The executor uses Codex's default model unless `PILOT_AGENT_MODEL` selects a model the account offers. Action steps are bounded (at most 40 actions per step, with tighter limits for compose) and an AI test has a 10-minute deadline. ACP reports one e2e model call per prompt turn, not necessarily every underlying inference request. Token usage/cost is recorded only when reported by the adapter.

Replay caches are isolated by executor under `.e2e/cache-codex`, `.e2e/cache-gateway`, and `.e2e/cache-locators`. A first run with an empty cache executes live and can record verified actions. Check traces and usage to distinguish live steps from replay. `--no-cache` always runs live but does not populate the replay cache.

To use a gateway instead of Codex:

```sh
# Export AI_GATEWAY_API_KEY in your shell; do not commit it.
PILOT_MODE=gateway PILOT_AGENT_MODEL=provider/model npm run test:ios
```

`npm run test:ios:locators` preserves the locator-only comparison. Those runs do **not** validate agent reliability, model cost or replay.

For later CI experiments, `--strict-cache` fails stale recordings rather than healing them. It is not a blanket no-model guarantee: new/unrecorded steps can still run live. See [cache semantics](https://e2e.com/docs/cache).

## Add Android later

The Android target is opt-in through `ANDROID_APP_PATH`, `ANDROID_BUNDLE_ID` and `ANDROID_DEVICE`. It is not currently runnable: `npm run test:android` fails with an explicit explanation, and the fixture adapter also rejects Android rather than skipping its journeys.

Before enabling it:

1. Implement equivalent offline `onboarding` and `restored` fixtures in the Android app, including the suggested author/test data used by onboarding.
2. Expose the test IDs referenced by `tests/*.e2e.ts` (or map platform IDs in a small selector helper if necessary).
3. Add the Android launch arguments to `fixtures/platform.ts` and validate an emulator-only preflight in `scripts/run.ts`.
4. Run these same journeys on an emulator before claiming cross-platform coverage.

Builds belong to each app repo; this suite consumes `.app`/`.apk` artifacts. A future CI run should record the app revision and test-suite revision explicitly. Keep the existing Appium cross-app coverage independently runnable while evaluating this runner.
