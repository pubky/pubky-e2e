# pubky-e2e

Cross-app regression tests for Pubky on staging. One TypeScript journey drives desktop Chromium and Bitkit Android together.

WebdriverIO's Mocha runner owns the process, because the Bitkit helpers use its globals (`driver`, `$`, `expect`). `playwright-core` launches Chromium inside the same test. It is not Playwright Test. Appium 3 with UiAutomator2 drives one Android emulator. Pubky Ring is not part of this phase.

## Journeys

| Journey | What it covers | Status |
| --- | --- | --- |
| J1 | Remove in-browser key generation. pubky-app no longer offers that sign-up path. | Done |
| J2 | SMS sign-up on staging pubky-app, approved in Bitkit Android | This phase |
| J3 | A seller restores a Bitkit wallet, signs in, enables receiving, and publishes a listing | This phase |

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
4. Publish a digital listing titled `e2e-<run id>-<attempt>` at 1500 sats (Bitcoin entered as whole base units) and open it without the seller session.

Bitcoin stays on "Needs attention" until Connect Bitkit is used. A listing that ships asks for a delivery key before it can be published, so J3 uses digital delivery.

The seller seed is reused, so the sign-in and receiving steps have to accept either a first run or a later one. Cleanup deletes this run's listing and stale `e2e-*` listings older than a day, and a cleanup error does not fail the run.

Bitkit's Authorize button sits in a footer over the three-button navigation bar. The emulator switches to gestural immersive navigation before the suite, and the test taps the upper half of the button while the sheet is still on Authorize. That navigation change has not been verified on a device yet: GitHub Actions refused to start the runner because of an organisation billing limit.

Staging holds selling in the EU, the UK, and the US. `GET /shop-embed/api/marketplace/client-region` reports the edge country, and the marketplace service refuses `listing.register` for a blocked seller IP. A client region header does not change that answer. CI brings up `PROTONVPN_WG_CONFIG` (a Proton WireGuard config for a Swiss exit, with Canada as the fallback) before the emulator boots, checks the shop country, and fails immediately when it is blocked. GitHub's own address ranges stay on the runner's original gateway so artefact and release downloads still work. When the secret is unset, the tunnel is skipped and J3 is reported as skipped, so J2 can still pass.

Bitkit sometimes restores savings and then shows "SPENDING BALANCE ERROR" for the Lightning wallet. The test taps Try Again a few times and continues once the wallet home is up. J3 does not send a Lightning payment.

## Secrets

Set these as environment variables locally, or as repository Actions secrets in CI. The tests fail with the missing names and never print values.

| Name | Used by |
| --- | --- |
| `STAGING_BASIC_AUTH_USER`, `STAGING_BASIC_AUTH_PASS` | Basic auth on staging.pubky.app (realm `pubky-stag`) |
| `STAGING_SMS_NUMBER`, `STAGING_SMS_CODE` | SMS sign-up. The known staging test number is `+447123456789`. The code comes from the secret. |
| `BITKIT_BUILD_TOKEN` | APK workflow only. Classic PAT with `read:packages`, used as the Gradle GitHub Packages password. It is not a checkout token. |
| `BITKIT_SELLER_SEED` | J3. Typed and forwarded when set. J2 does not need it. |
| `PROTONVPN_WG_CONFIG` | Full Proton WireGuard config (wg-quick). CI exits through it before any staging traffic. Unset skips J3. Never commit it. |

`BITKIT_BUILD_TOKEN` authenticates as GitHub user `catch-21`.

Copy `.env.example` to `.env` for a local run.

## Bitkit helpers and APK

Helpers are not copied into this repo. `synonymdev/bitkit-e2e-tests` has no `LICENSE` file (`package.json` says ISC). `scripts/fetch-bitkit-e2e.sh` clones that repo at the SHA in `BITKIT_E2E_SHA` into `vendor/bitkit-e2e-tests` (gitignored). Tests import it through the `@bitkit/*` alias in `tsconfig.wdio.json`.

```bash
npm ci
npm run bitkit:fetch
```

`bitkit:fetch` is safe to repeat. The helper checkout stays put when the SHA already matches. The APK script keeps `aut/bitkit_e2e.apk` unless `BITKIT_APK_REFRESH=1` or `BITKIT_APK_VERSION` is set.

The regtest APK is not a Bitkit GitHub release asset (those are mainnet). `.github/workflows/bitkit-apk.yml` runs nightly and on demand. With no input it uses the latest `synonymdev/bitkit-android` release tag. `bitkit_ref` may instead be a branch, a tag, or a commit (`v3.2.0-rc4`, `feat/paykit-v0.2`, or a SHA). A tag is published as `bitkit-<tag>` and is not rebuilt once `bitkit_e2e.apk` is there. A branch is published as `bitkit-<branch>-<short sha>`, with slashes turned into hyphens, so a newer commit on that branch is built again. The workflow checks out that exact commit. The Android test workflow downloads the latest `bitkit-*` release, or one pinned with `bitkit_version` (`BITKIT_APK_VERSION` locally), including a branch build. `BITKIT_APK_PATH` forces a local file.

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
- `E2E Android` (`.github/workflows/e2e-android.yml`): `workflow_dispatch` and pull requests that change the runner. One Pixel 6, API 33 emulator. The default grep is `@j[23]`. J2 may rerun once; the job summary says whether that happened. Redacted screen recordings are uploaded once, as `e2e-videos-<attempt>`, and kept for 5 days. Logs, screenshots, page source, logcat, traces, `timing.json`, and the VPN country notes are uploaded only when the job fails, as `e2e-android-artefacts`, also for 5 days. That failure bundle does not include the video files.

When the job fails, the extra artefact is a Chromium screenshot and trace, an Appium screenshot, redacted page source, redacted logcat, `timing.json`, the redaction ledger, and the VPN country notes. Redaction replaces known secret values and does not print them. Secret frames in the recordings are blacked out before upload, and a recording that cannot be blacked out is deleted.

## Recordings

Every Android run records both screens. Playwright writes `artifacts/videos/<spec>/browser-*.webm` (1280×720) for the Chromium window. Appium's `startRecordingScreen` writes `android-*.mp4` for the emulator. `timing.json` in that folder stores each recording's wall-clock start, in milliseconds since the epoch. `npm run videos:combine` uses those times to delay the later video, then stacks the browser on the left and Bitkit on the right into `combined.mp4`.

On a finished Actions run, open the run page and download the artefact `e2e-videos-<attempt>` (the attempt is 1 unless the job was re-run). The videos are not copied into `e2e-android-artefacts`. From a checkout with `gh`:

```bash
gh run download <run-id> --repo pubky/pubky-e2e -n e2e-videos-1
```

Android's `screenrecord` stores at most 180 seconds in one chunk. Appium continues up to 30 minutes and joins the chunks with ffmpeg when a test runs longer than that. The browser recording starts when Chromium opens, after Bitkit's wallet onboarding, so the left side of `combined.mp4` holds its first frame until then.

The mnemonic entry and the SMS number and code are blacked out afterwards. The recording is not paused, and `timing.json` keeps the original start times, so `combined.mp4` stays in sync. A window that cannot be blacked out is deleted rather than uploaded.
