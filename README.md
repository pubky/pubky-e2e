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

4. Locks: a creator publishes a post with locked content, and a buyer pays bitcoin with Bitkit to unlock it (`locks-pay-to-unlock.spec.ts`).
5. Lightning signup in `pubky-app` with invoice payment in Bitkit, then profile creation and first post assertion. Still deferred.

The Locks scenario is implemented and skipped unless its regtest prerequisites are present. It has not been executed on an iOS simulator from this repository's Linux environment. The lightning scenario remains a `describe.skip` placeholder.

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

High-level flow:

1. Open `pubky-app` and require Locks runtime config (`lockServer` and `paykitServerUrl` on `window.__PUBKY_CONFIG__`).
2. Restore the creator's 12-word seed in Bitkit, make sure that wallet has a Pubky profile and Paykit receiver, then sign `pubky-app` in with Bitkit.
3. Write the secret, turn on Lock content, approve Locks and payout setup in Bitkit if this browser session still needs it, set a bitcoin price, publish the teaser.
4. Assert the creator sees "My locked content" and the secret.
5. Clear the browser session. Restore the buyer's 12-word seed in Bitkit.
6. Print the buyer's regtest receive address (`artifacts/locks-buyer-receive-address.txt`) and wait until the on-chain balance covers the price. Sending those coins is the only manual step.
7. Sign `pubky-app` in as the buyer, open the post, tap Unlock, confirm the Paykit payment request in Bitkit, and assert the secret plus "Unlocked".

Payment is upstream Paykit bitcoin on regtest. The spec declines Bitkit's USDT introduction and fails if an approval asks for a USDT address.

Expected result:

- The buyer can read the body that was locked.
- The payment settles on the regtest chain named by `REGTEST_ELECTRUM_URL`.

Current status:

- Implemented. Skipped, with a reason on stdout, when the seed phrases, Paykit URL, regtest electrum URL, or Bitkit app are missing, or when `BITCOIN_NETWORK` is not `regtest`.
- Not run on a simulator yet. Selectors come from pubky-app `dev` and upstream Bitkit (iOS accessibility ids shared with Bitkit's own WebdriverIO suite).

### Android

iOS is the runner this scenario is written against (`npm run e2e:ios`). `config/wdio.android.emulator.conf.ts` and `npm run e2e:android` are the Android profile: Chrome for pubky-app, the regtest Bitkit apk beside it, and only this spec. It is not part of CI.

On Android, Bitkit's shared pubky provider returns the wallet's secret only when `PackageManager.checkSignatures` matches. The regtest application id is `to.bitkit.dev` (`ANDROID_BITKIT_APP_ID`). Pubky Ring (`to.pubky.ring`) and any native pubky-app wrapper that should use that same profile must be signed with the same debug keystore as that Bitkit build. The website in Chrome does not share the keystore; sign-in is still the Bitkit deeplink.

## Configuration

The target environment is determined by `PUBKY_APP_BASE_URL`.

- Staging example: `https://staging.pubky.app`
- Production example: `https://pubky.app`

Copy `.env.example` to `.env` and set required values.

### Manual Ring artefact step (current approach)

For now, the Ring simulator app is a manual prerequisite.

1. Obtain a prebuilt Pubky Ring iOS simulator `.app` artefact from `pubky-ring` CI (`.github/workflows/ios-build.yml`).
2. Place it in the root of this repository.
3. Ensure `IOS_RING_APP_PATH` points to that path (default: `./pubky-ring.app`).

This project does not auto-download the artefact yet.

Important variables:

- `PUBKY_APP_BASE_URL`: mandatory target URL.
- `STAGING_BASIC_AUTH_USERNAME`: required when running against staging with basic auth enabled.
- `STAGING_BASIC_AUTH_PASSWORD`: required when running against staging with basic auth enabled.
- `STAGING_SMS_BYPASS_NUMBER`: required for SMS signup scenario.
- `RING_EXISTING_PROFILE_SEED_PHRASE`: required for existing-key Ring sign-in scenario.
- `IOS_RING_APP_PATH`: local path to the manually placed Ring simulator `.app` artefact.
- `BITCOIN_NETWORK`: must be `regtest` for the Locks scenario.
- `BITKIT_E2E_BACKEND`: `network` leaves a Debug Bitkit on its compiled regtest (staging homegate and Bitkit's regtest electrum). `local` relaunches it against `tcp://<host>:60001` and homegate `http://<host>:6288` for the pubky locks compose.
- `REGTEST_ELECTRUM_URL`: electrum of the regtest chain Paykit is watching. The funding log prints this URL. With `BITKIT_E2E_BACKEND=local` it must be `tcp://<host>:60001`.
- `PAYKIT_SERVER_URL`: must match the Paykit origin injected into pubky-app. Locks stays hidden without `PUBKY_RUNTIME_PAYKIT_SERVER_URL` and `PUBKY_RUNTIME_LOCK_SERVER`.
- `LOCK_SERVER_PUBKY`: optional check against the injected lock server pubky.
- `LOCKS_CREATOR_SEED_PHRASE`: 12-word creator wallet, restored into Bitkit. If pubky-app still needs a profile after Bitkit sign-in, the test finishes that onboarding.
- `BITKIT_RESTORE_MNEMONIC`: 12-word buyer wallet. The test prints its regtest receive address and waits for funds.
- `LOCKS_PRICE_SATS`, `LOCKS_MIN_BALANCE_SATS`, `LOCKS_FUNDING_TIMEOUT_MS`: price, required on-chain balance, and how long to wait for the funding transaction.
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

- Primary target is iOS simulator in GitHub Actions (macOS runner) against staging.
- The workflow expects the Ring simulator `.app` to exist in this repo path and fails fast if missing.
- Planned next execution profiles:
  - Local real iOS device connected to a developer machine.
  - BrowserStack real iOS devices.

Android emulator execution is currently blocked for Ring ([Google issue 443752805](https://issuetracker.google.com/issues/443752805)).
