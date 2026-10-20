# pubky-e2e

Mobile cross-app end-to-end automation for the Pubky ecosystem, built with `WebdriverIO + Appium`.

## Purpose

This project validates mobile-first authentication and onboarding journeys where a user starts in a mobile browser (`pubky-app`), is handed off to an installed native app (`pubky-ring` or Bitkit), and returns to the browser to continue.

The immediate goal is to provide reliable regression coverage for real-world cross-app behaviours that existing browser-only Cypress tests cannot cover.

## Why WebdriverIO + Appium

- Controls iOS Safari and installed iOS apps in one runtime.
- Supports app switching (`activateApp`) needed for deep-link handoff flows.
- Reuses existing operational patterns already used in `pubky-ring` E2E.
- Better suited than browser-only frameworks for native approval/payment steps.

## Scope and delivery phases

### Phase 1 (implemented now, iOS simulator)

1. SMS signup in `pubky-app` with in-browser key generation, then profile creation and first post assertion.
2. SMS signup in `pubky-app` with Pubky Ring authorisation, then profile creation and first post assertion.
3. Existing-key sign-in from `pubky-app` via Pubky Ring, including seed-phrase import prerequisite in Ring.

### Phase 2

4. Locks on staging: a creator publishes a post with locked content, and a pre-funded buyer pays bitcoin with Bitkit to unlock it (`locks-pay-to-unlock.spec.ts`).
5. Lightning signup in `pubky-app` with invoice payment in Bitkit, then profile creation and first post assertion. Still deferred.

The Locks scenario targets `https://staging.pubky.app` with the same basic auth as the other specs, and the company regtest network that staging uses. It is skipped unless its wallet seeds and Bitkit app are present. It has not been executed on an iOS simulator. The lightning scenario remains a `describe.skip` placeholder.

## Test scenarios

## 1) SMS signup with in-browser keys (`sms-signup-browser-keys.spec.ts`)

High-level flow:

1. Open `pubky-app` onboarding in iOS Safari.
2. Select SMS-based signup and submit staging bypass number/code.
3. On onboarding install step, choose to create keys in browser.
4. Complete profile creation.
5. Create first post and assert it appears in the feed.

Expected result:

- User is authenticated in `pubky-app`.
- Key generation is completed in browser without Ring app handoff.
- Profile creation succeeds and first post is visible.

## 2) SMS signup via Pubky Ring (`sms-signup-ring-auth.spec.ts`)

High-level flow:

1. Open `pubky-app` onboarding in iOS Safari.
2. Select SMS-based signup and submit the staging bypass number.
3. Proceed to Ring authorisation step and trigger deep-link handoff.
4. Switch to Pubky Ring and approve the authorisation request.
5. Switch back to Chrome.
6. Complete profile creation.
7. Create first post and assert it appears in the feed.

Expected result:

- User is authenticated in `pubky-app`.
- Profile creation succeeds.
- First post is visible.

## 3) Existing-key sign-in via Pubky Ring (`ring-existing-key-signin.spec.ts`)

High-level flow:

1. Start by importing a known staging profile seed phrase in Pubky Ring (with Appium configured using `appium:noReset=false`).
2. Open `pubky-app` sign-in page in iOS Safari.
3. Trigger Ring authorisation from `pubky-app`.
4. Switch to Pubky Ring and approve sign-in using the imported profile.
5. Switch back to Chrome and assert authenticated route.

Expected result:

- User is signed in to `pubky-app` with the imported Ring profile.

## 3) Lightning signup via Bitkit (`lightning-signup-bitkit.spec.ts`) - deferred

Planned high-level flow:

1. Start lightning signup in `pubky-app`.
2. Copy generated BOLT11 invoice.
3. Open Bitkit, restore pre-funded wallet, and pay invoice.
4. Return to `pubky-app` and wait for payment confirmation.
5. Complete profile creation and create first post.

Expected result:

- Payment-backed signup completes.
- User reaches authenticated state and can post.

Current status:

- The spec exists as `describe.skip(...)` and serves as a placeholder for phase 2 implementation.

## 4) Locks: pay to unlock (`locks-pay-to-unlock.spec.ts`)

Runs against `https://staging.pubky.app` (HTTP basic auth via `STAGING_BASIC_AUTH_USERNAME` and `STAGING_BASIC_AUTH_PASSWORD`). Bitcoin moves on the company regtest that staging uses. A Bitkit Debug build is left on its compiled regtest backend (`BITKIT_E2E_BACKEND=network`); that backend is assumed to be the same network.

High-level flow:

1. Open `pubky-app` and require Locks runtime config (`lockServer` and `paykitServerUrl` on `window.__PUBKY_CONFIG__`). The Paykit origin must match `PAYKIT_SERVER_URL`.
2. Restore `LOCKS_CREATOR_WALLET_SEED_PHRASE` in Bitkit, make sure that wallet has a Pubky profile and Paykit receiver, then sign `pubky-app` in with Bitkit.
3. Write the secret, turn on Lock content, approve Locks and payout setup in Bitkit if this browser session still needs it, set a bitcoin price, publish the teaser.
4. Assert the creator sees "My locked content" and the secret.
5. Clear the browser session. Restore `LOCKS_BUYER_WALLET_SEED_PHRASE` in Bitkit.
6. Read the buyer's on-chain balance. If it is below `LOCKS_MIN_BALANCE_SATS`, fail immediately and include the receive address (also written to `artifacts/locks-buyer-receive-address.txt`) so the wallet can be topped up. There is no wait for a manual send.
7. Sign `pubky-app` in as the buyer, open the post, tap Unlock, confirm the Paykit payment request in Bitkit, and assert the secret plus "Unlocked".

Payment is upstream Paykit bitcoin on regtest. The spec declines Bitkit's USDT introduction and fails if an approval asks for a USDT address.

Expected result:

- The buyer can read the body that was locked.
- The payment settles on the company regtest.

Current status:

- Implemented. Skipped, with a reason on stdout, when either wallet seed or the Bitkit app is missing, or when `BITCOIN_NETWORK` is not `regtest`.
- Not run on a simulator yet. Selectors come from pubky-app `dev` and upstream Bitkit (iOS accessibility ids shared with Bitkit's own WebdriverIO suite).

Wallet secrets:

- `LOCKS_CREATOR_WALLET_SEED_PHRASE`: 12-word creator wallet. Must be able to sign into staging pubky-app and complete Locks plus Paykit payout setup. No pre-funded balance.
- `LOCKS_BUYER_WALLET_SEED_PHRASE`: 12-word buyer wallet. Must already hold at least `LOCKS_MIN_BALANCE_SATS` (default 5000) on the company regtest.

### Android

iOS is the runner this scenario is written against (`npm run e2e:ios`). `config/wdio.android.emulator.conf.ts` and `npm run e2e:android` are the Android profile: Chrome for pubky-app, the regtest Bitkit apk beside it, and only this spec. It is not part of CI.

On Android, Bitkit's shared pubky provider returns the wallet's secret only when `PackageManager.checkSignatures` matches. The regtest application id is `to.bitkit.dev` (`ANDROID_BITKIT_APP_ID`). Pubky Ring (`to.pubky.ring`) and any native pubky-app wrapper that should use that same profile must be signed with the same debug keystore as that Bitkit build. The website in Chrome does not share the keystore; sign-in is still the Bitkit deeplink.

## Configuration

The target environment is determined by `PUBKY_APP_BASE_URL`.

- Staging example: `https://staging.pubky.app`
- Production example: `https://pubky.app`

Copy `.env.example` to `.env` and set required values.

### Pubky Ring simulator app

GitHub Actions checks out `pubky/pubky-ring` (default ref `main`) and builds the iOS simulator app with Xcode 26, matching Ring's own `ios-e2e` workflow. The built `pubkyring.app` is cached by commit and installed on the booted simulator.

Locally, place a simulator `.app` at `IOS_RING_APP_PATH` (default `./pubkyring.app`) before running Ring specs.

Important variables:

- `PUBKY_APP_BASE_URL`: mandatory target URL.
- `STAGING_BASIC_AUTH_USERNAME`: required when running against staging with basic auth enabled.
- `STAGING_BASIC_AUTH_PASSWORD`: required when running against staging with basic auth enabled.
- `STAGING_SMS_BYPASS_NUMBER`: required for SMS signup scenarios.
- `STAGING_SMS_BYPASS_CODE`: required for SMS signup scenarios (6 digits).
- `RING_EXISTING_PROFILE_SEED_PHRASE`: required for existing-key Ring sign-in scenario.
- `IOS_RING_APP_PATH`: path to the Ring simulator `.app` (CI builds this; locally place it yourself).
- `BITCOIN_NETWORK`: must be `regtest` for the Locks scenario.
- `BITKIT_E2E_BACKEND`: `network` leaves a Debug Bitkit on its compiled regtest. `local` relaunches it against `tcp://<host>:60001` and is not the staging path.
- `REGTEST_ELECTRUM_URL`: electrum compiled into Bitkit Debug for regtest (`ssl://electrs.bitkit.stag0.blocktank.to:9999`). Named in the buyer balance error. With `BITKIT_E2E_BACKEND=local` it must be `tcp://<host>:60001`.
- `PAYKIT_SERVER_URL`: must match the Paykit origin injected into staging pubky-app. Default `https://paykit.staging.pubky.app`.
- `LOCK_SERVER_PUBKY`: optional check against the injected lock server pubky.
- `LOCKS_CREATOR_WALLET_SEED_PHRASE`: 12-word creator wallet. GitHub Actions secret of the same name. If pubky-app still needs a profile after Bitkit sign-in, the test finishes that onboarding.
- `LOCKS_BUYER_WALLET_SEED_PHRASE`: 12-word buyer wallet. GitHub Actions secret of the same name. Must already be funded on the company regtest.
- `BITKIT_RESTORE_MNEMONIC`: reserved for the deferred lightning signup. The Locks spec does not read it.
- `LOCKS_PRICE_SATS`, `LOCKS_MIN_BALANCE_SATS`: lock price and the on-chain balance the buyer must already have.
- `IOS_BITKIT_BUNDLE_ID` / `IOS_BITKIT_APP_PATH`: Bitkit simulator app. Obtain a Debug (or `E2E_BUILD`) simulator `.app` from upstream Bitkit. Place it in the repo and point the path at it. This repo does not build or download it.
- `ANDROID_BITKIT_APP_ID` / `ANDROID_BITKIT_APP_PATH`: regtest Bitkit apk (`to.bitkit.dev`). Required only for `npm run e2e:android`.

For iOS Safari staging runs, basic auth is handled through the native Safari auth prompt using the staging auth env values.

## Install

```bash
npm install
```

Install the required Appium iOS driver:

```bash
npx appium driver install xcuitest
```

Optional verification:

```bash
npx appium driver list --installed
```

## Run

Run all phase-1 scenarios:

```bash
npm run e2e:ios
```

Run against staging shortcut:

```bash
npm run e2e:ios:staging
```

Run against production shortcut:

```bash
npm run e2e:ios:production
```

Run a single scenario:

```bash
npm run e2e:ios -- --spec tests/specs/sms-signup-ring-auth.spec.ts
```

The Android Locks profile (not executed in CI):

```bash
npm run e2e:android
```

Check prerequisites:

```bash
npm run check:prerequisites
```

## Notes on selectors and stability

- `pubky-app` selectors are currently matched using a resilient fallback strategy where possible.
- Pubky Ring selectors are currently defined in `tests/pageobjects/pubky-ring.page.ts` and should be updated in code when UI identifiers change.
- Failure screenshots are written to `artifacts/` for diagnosis.

## CI direction

- Primary target is the iOS simulator in GitHub Actions (`macos-26`, Xcode 26, iPhone 17) against staging.
- `.github/workflows/e2e-ios-simulator.yml` runs on pull requests and `workflow_dispatch`. Optional dispatch inputs: `spec`, `ring_ref`, and `skip_ring_build`. A pull request run checks browser-key signup when the SMS secrets exist, then runs one Ring auth spec.
- Dispatch `spec` as `tests/specs/locks-pay-to-unlock.spec.ts` to run Locks. That needs `LOCKS_CREATOR_WALLET_SEED_PHRASE` and `LOCKS_BUYER_WALLET_SEED_PHRASE`. It does not build Pubky Ring. Without a Bitkit simulator `.app` at `IOS_BITKIT_APP_PATH`, the spec skips.
- Failure screenshots, page source, Appium logs, and simulator logs are uploaded as `e2e-ios-artefacts`.
- Planned next execution profiles:
  - Local real iOS device connected to a developer machine.
  - BrowserStack real iOS devices.

Android emulator execution is currently blocked for Ring ([Google issue 443752805](https://issuetracker.google.com/issues/443752805)).
