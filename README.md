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

### Phase 2 (documented, deferred)

3. Lightning signup in `pubky-app` with invoice payment in Bitkit, then profile creation and first post assertion.

The third scenario remains documented in this README and in the plan, but intentionally unimplemented for now.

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
- Failure screenshots, page source, Appium logs, and simulator logs are uploaded as `e2e-ios-artefacts`.
- Planned next execution profiles:
  - Local real iOS device connected to a developer machine.
  - BrowserStack real iOS devices.

Android emulator execution is currently blocked for Ring ([Google issue 443752805](https://issuetracker.google.com/issues/443752805)).
