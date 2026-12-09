# pubky-e2e

Cross-app regression tests for Pubky on staging. One TypeScript journey drives desktop Chromium and Bitkit Android together.

WebdriverIO's Mocha runner owns the process, because the Bitkit helpers use its globals (`driver`, `$`, `expect`). `playwright-core` launches Chromium inside the same test. It is not Playwright Test. Appium 3 with UiAutomator2 drives one Android emulator. Pubky Ring is not part of this phase.

## Journeys

| Journey | What it covers | Status |
| --- | --- | --- |
| J1 | Remove in-browser key generation. pubky-app no longer offers that sign-up path. | Done |
| J2 | SMS sign-up on staging pubky-app, approved in Bitkit Android | This phase |
| J3 | A seller restores a Bitkit wallet, signs in, enables receiving, and publishes a listing | This phase |
| J4 | A second profile buys with Bitkit on regtest | This phase |

Ring on Android and iOS comes after the Bitkit journeys. The old iOS Safari suite is in `legacy/ios-safari/` and is not executed.

## J2

1. Reinstall Bitkit (`to.bitkit.dev`) and finish wallet onboarding. The wallet is new each run.
2. Open `https://staging.pubky.app` in desktop Chromium (the QR card is hidden below the `md` breakpoint).
3. Submit the staging SMS number and code.
4. Continue with Bitkit and copy the `pubkyauth://signup_grant` link.
5. Enter that link through Bitkit's E2E scan prompt and authorise. Bitkit creates the profile.
6. Finish tags, follow, and the welcome dialog on pubky-app, publish a post, and compare the pubky with Bitkit.

Names and posts use `e2e-<run id>`. Accounts are not deleted.

## J3

1. Reinstall Bitkit and restore `BITKIT_SELLER_SEED` with the vendored `restoreWallet` helper.
2. Sign in on staging as that identity. A new homeserver account takes the J2 SMS path. An account that already exists uses the `pubkyauth://signin_grant` link.
3. Open `/shop/marketplace/settings` and approve Bitkit receiving when the shop asks. A wallet already connected is left as it is.
4. Publish a listing titled `e2e-<run id>-<attempt>` at 1500 sats (Bitcoin entered as whole base units) and open it without the seller session.

The seller seed is reused, so the sign-in and receiving steps have to accept either a first run or a later one. Cleanup deletes this run's listing and stale `e2e-*` listings older than a day, and a cleanup error does not fail the run.

Bitkit's Authorize button sits in a footer over the navigation bar. A click can be reported as successful while the sheet stays on Authorize, so Create Profile never appears. The test waits until the button has settled, taps its upper half, and repeats while the sheet is still showing.

## J4

1. Restore the seller wallet and publish a digital listing titled `e2e-<run id>-buy` at 1500 sats, using the same shop helpers as J3.
2. Reinstall Bitkit and restore `BITKIT_BUYER_SEED`. The seed is not logged, and the restore is blacked out of the recording.
3. If the on-chain balance cannot cover the price and a miner fee, deposit regtest coins with `BLOCKTANK_REGTEST_AUTH` and mine one block.
4. Sign the buyer in on staging in a fresh browser context. A new account takes the SMS path.
5. Open the listing, check out with Bitkit, and swipe to pay. Mine one block afterwards.
6. The buyer orders page and the seller orders page both show the listing as Paid. If the first payment does not, the test pays once more. [pubky/locks#105](https://github.com/pubky/locks/issues/105) describes a second payment when more than one device is involved.
7. Delete the listing. A cleanup error does not fail the run.

J4 runs after J2 and J3 on the same emulator. It is skipped when the buyer seed, the Blocktank secret, or the Proton config is missing.

Staging holds selling in the EU, the UK, and the US. `GET /shop-embed/api/marketplace/client-region` reports the edge country, and the marketplace service refuses `listing.register` for a blocked seller IP. A client region header does not change that answer. CI brings up `PROTONVPN_WG_CONFIG` (a Proton WireGuard config, Switzerland with Canada as the fallback) before the emulator boots, checks the shop country, and fails immediately when it is blocked. GitHub's own address ranges stay on the runner's original gateway so artefact and release downloads still work. When the secret is unset, the tunnel is skipped and J3 is reported as skipped, so J2 can still pass.

Bitkit sometimes restores savings and then shows "SPENDING BALANCE ERROR" for the Lightning wallet. The test taps Try Again a few times and continues once the wallet home is up. J3 does not send a Lightning payment.

## Secrets

Set these as environment variables locally, or as repository Actions secrets in CI. The tests fail with the missing names and never print values.

| Name | Used by |
| --- | --- |
| `STAGING_BASIC_AUTH_USER`, `STAGING_BASIC_AUTH_PASS` | Basic auth on staging.pubky.app (realm `pubky-stag`) |
| `STAGING_SMS_NUMBER`, `STAGING_SMS_CODE` | SMS sign-up. The known staging test number is `+447123456789`. The code comes from the secret. |
| `BITKIT_BUILD_TOKEN` | APK workflow only. Classic PAT with `read:packages`, used as the Gradle GitHub Packages password. It is not a checkout token. |
| `BITKIT_SELLER_SEED`, `BITKIT_BUYER_SEED`, `BLOCKTANK_REGTEST_AUTH` | Phases 2 and 3. Typed and forwarded when set. J2 does not need them. |
| `PROTONVPN_WG_CONFIG` | Full Proton WireGuard config (wg-quick). CI exits through it before any staging traffic. Unset skips J3 and J4. Never commit it. |

`BITKIT_BUILD_TOKEN` authenticates as GitHub user `catch-21`.

Copy `.env.example` to `.env` for a local run.

## Bitkit helpers and APK

Helpers are not copied into this repo. `synonymdev/bitkit-e2e-tests` has no `LICENSE` file (`package.json` says ISC). `scripts/fetch-bitkit-e2e.sh` clones that repo at the SHA in `BITKIT_E2E_SHA` into `vendor/bitkit-e2e-tests` (gitignored). Tests import it through the `@bitkit/*` alias in `tsconfig.wdio.json`.

```bash
npm ci
npm run bitkit:fetch
```

`bitkit:fetch` is safe to repeat. The helper checkout stays put when the SHA already matches. The APK script keeps `aut/bitkit_e2e.apk` unless `BITKIT_APK_REFRESH=1` or `BITKIT_APK_VERSION` is set.

The regtest APK is not a Bitkit GitHub release asset (those are mainnet). `.github/workflows/bitkit-apk.yml` runs nightly and on demand. It finds the latest `synonymdev/bitkit-android` release tag and, when this repo has no `bitkit-<tag>` release carrying `bitkit_e2e.apk`, builds the dev debug variant the way Bitkit's staging E2E workflow does (`E2E=true`, `E2E_BACKEND=network`) and uploads that APK. The Android test workflow downloads the latest such release, or a version pinned with the `bitkit_version` input (`BITKIT_APK_VERSION` locally). `BITKIT_APK_PATH` forces a local file.

## Run

Node.js 22.

```bash
npm ci
npm run typecheck
npm run lint
npm run bitkit:fetch
npm run spike
BACKEND=regtest npm run e2e:android -- --mochaOpts.grep "@j2"
```

`npm run e2e:android` needs an Android emulator, KVM, the APK, and the J2 secrets. `npm run spike` only checks that the helpers import and that Chromium can record a clipboard write.

## CI

- `Bitkit regtest APK` (`.github/workflows/bitkit-apk.yml`): nightly `05:00` UTC, `workflow_dispatch`, and pull requests that change the workflow. Gradle uses `BITKIT_BUILD_TOKEN`. The release is created with the workflow token.
- `E2E Android` (`.github/workflows/e2e-android.yml`): `workflow_dispatch` and pull requests that change the runner. One Pixel 6, API 33 emulator. J2 may rerun once; the job summary says whether that happened. Screenshots and logs are kept for 7 days. Screen recordings are kept for 14 days.

Failure artefacts are a Chromium screenshot and trace, an Appium screenshot, redacted page source, and redacted logcat. Redaction replaces known secret values and does not print them. The recordings are not redacted, so a video can show the SMS screen.

## Recordings

Every Android run records both screens. Playwright writes `artifacts/videos/<spec>/browser-*.webm` (1280×720) for the Chromium window. Appium's `startRecordingScreen` writes `android-*.mp4` for the emulator. `timing.json` in that folder stores each recording's wall-clock start, in milliseconds since the epoch. `npm run videos:combine` uses those times to delay the later video, then stacks the browser on the left and Bitkit on the right into `combined.mp4`.

On a finished Actions run, open the run page and download the artefact `e2e-videos-<attempt>` (the attempt is 1 unless the job was re-run). The same files are also in `e2e-android-artefacts`. From a checkout with `gh`:

```bash
gh run download <run-id> --repo pubky/pubky-e2e -n e2e-videos-1
```

Android's `screenrecord` stores at most 180 seconds in one chunk. Appium continues up to 30 minutes and joins the chunks with ffmpeg when a test runs longer than that. The browser recording starts when Chromium opens, after Bitkit's wallet onboarding, so the left side of `combined.mp4` holds its first frame until then.

The mnemonic entry and the SMS number and code are blacked out afterwards. The recording is not paused, and `timing.json` keeps the original start times, so `combined.mp4` stays in sync. A window that cannot be blacked out is deleted rather than uploaded.
