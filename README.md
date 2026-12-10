# pubky-e2e

Cross-app regression tests for Pubky on staging. One TypeScript journey drives desktop Chromium and Bitkit Android together.

WebdriverIO's Mocha runner owns the process, because the Bitkit helpers use its globals (`driver`, `$`, `expect`). `playwright-core` launches Chromium inside the same test. It is not Playwright Test. Appium 3 with UiAutomator2 drives one Android emulator. Pubky Ring is not part of this phase.

## Journeys

| Test | What it covers |
| --- | --- |
| signup-sms-bitkit | SMS sign-up on staging pubky-app, approved in Bitkit Android |
| seller-listing-bitkit | A seller restores a Bitkit wallet, signs in, enables receiving, and publishes a listing |
| buyer-purchase-bitkit | A second profile buys a listing with Bitkit on regtest |

Ring on Android and iOS comes after the Bitkit journeys. The old iOS Safari suite is in `legacy/ios-safari/` and is not executed.

## signup-sms-bitkit

1. Reinstall Bitkit (`to.bitkit.dev`) and finish wallet onboarding. The wallet is new each run.
2. Open `https://staging.pubky.app` in desktop Chromium (the QR card is hidden below the `md` breakpoint).
3. Submit the staging SMS number and code.
4. Continue with Bitkit and copy the `pubkyauth://signup_grant` link.
5. Enter that link through Bitkit's E2E scan prompt and authorise. Bitkit creates the profile.
6. Finish tags, follow, and the welcome dialog on pubky-app, publish a post, and compare the pubky with Bitkit.

Names and posts use `e2e-<run id>`. Accounts are not deleted.

## seller-listing-bitkit

1. Reinstall Bitkit and restore `BITKIT_SELLER_SEED` with the vendored `restoreWallet` helper.
2. Sign in on staging as that identity. A new homeserver account takes the signup-sms-bitkit path. An account that already exists uses the `pubkyauth://signin_grant` link.
3. Open `/shop/marketplace/settings` and approve Bitkit receiving when the shop asks. A wallet already connected is left as it is.
4. Publish a digital listing titled `e2e-<run id>-<attempt>` at 1500 sats (Bitcoin entered as whole base units) and open it without the seller session.

Bitcoin stays on "Needs attention" until Connect Bitkit is used. A listing that ships asks for a delivery key before it can be published, so seller-listing-bitkit uses digital delivery.

The seller seed is reused, so the sign-in and receiving steps have to accept either a first run or a later one. Cleanup deletes this run's listing and stale `e2e-*` listings older than a day, and a cleanup error does not fail the run.

Bitkit's Authorize button sits in a footer over the three-button navigation bar. The emulator switches to gestural immersive navigation before the suite, and the test taps the upper half of the button while the sheet is still on Authorize. That navigation change has not been verified on a device yet: GitHub Actions refused to start the runner because of an organisation billing limit.

Staging holds selling in the EU, the UK, and the US. `GET /shop-embed/api/marketplace/client-region` reports the edge country, and the marketplace service refuses `listing.register` for a blocked seller IP. A client region header does not change that answer. CI brings up `PROTONVPN_WG_CONFIG` (a Proton WireGuard config for a Swiss exit, with Canada as the fallback) before the emulator boots, checks the shop country, and fails immediately when it is blocked. GitHub's own address ranges stay on the runner's original gateway so artefact and release downloads still work. When the secret is unset, the tunnel is skipped and seller-listing-bitkit is reported as skipped, so signup-sms-bitkit can still pass.

Bitkit sometimes restores savings and then shows "SPENDING BALANCE ERROR" for the Lightning wallet. The test taps Try Again a few times and continues once the wallet home is up. seller-listing-bitkit does not send a Lightning payment.

## buyer-purchase-bitkit

1. Restore the seller wallet and publish a digital listing titled `e2e-<run id>-buy` at 1500 sats, using the same shop helpers as seller-listing-bitkit.
2. Reinstall Bitkit and restore `BITKIT_BUYER_SEED`. The seed is not logged, and the restore is blacked out of the recording.
3. Copy the buyer public key from Bitkit and resolve its PKARR record. The seed is not used for that lookup.
4. When that key has no profile on staging's homeserver, sign the buyer up with SMS. When it does, sign in with Bitkit. A sign-in that stays on Authorizing is a known failure.
5. If the on-chain balance cannot cover the price and a miner fee, deposit regtest coins with `BLOCKTANK_REGTEST_AUTH` and mine one block.
6. Open the listing, check out with Bitkit, and swipe to pay. Mine one block afterwards.
7. The buyer orders page and the seller orders page both show the listing as paid. If the first payment does not, the test pays once more. [pubky/locks#105](https://github.com/pubky/locks/issues/105) describes a second payment when more than one device is involved.
8. Delete the listing. A cleanup error does not fail the run.

buyer-purchase-bitkit runs after signup-sms-bitkit and seller-listing-bitkit on the same emulator. It is skipped when the buyer seed, the Blocktank secret, or the Proton config is missing. The buyer sign-in hang has not been re-run: GitHub Actions refused to start the runner because of an organisation billing limit.

## Secrets

Set these as environment variables locally, or as repository Actions secrets in CI. The tests fail with the missing names and never print values.

| Name | Used by |
| --- | --- |
| `STAGING_BASIC_AUTH_USER`, `STAGING_BASIC_AUTH_PASS` | Basic auth on staging.pubky.app (realm `pubky-stag`) |
| `STAGING_SMS_NUMBER`, `STAGING_SMS_CODE` | SMS sign-up. The known staging test number is `+447123456789`. The code comes from the secret. |
| `BITKIT_BUILD_TOKEN` | APK workflow only. Classic PAT with `read:packages`, used as the Gradle GitHub Packages password. It is not a checkout token. |
| `BITKIT_SELLER_SEED` | seller-listing-bitkit and buyer-purchase-bitkit. Typed and forwarded when set. signup-sms-bitkit does not need it. |
| `BITKIT_BUYER_SEED`, `BLOCKTANK_REGTEST_AUTH` | buyer-purchase-bitkit. Typed and forwarded when set. |
| `PROTONVPN_WG_CONFIG` | Full Proton WireGuard config (wg-quick). CI exits through it before any staging traffic. Unset skips seller-listing-bitkit and buyer-purchase-bitkit. Never commit it. |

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
BACKEND=regtest npm run e2e:android -- --mochaOpts.grep signup-sms-bitkit
```

`npm run e2e:android` needs an Android emulator, KVM, the APK, and the signup secrets. `npm run spike` only checks that the helpers import and that Chromium can record a clipboard write.

## CI

- `Bitkit regtest APK` (`.github/workflows/bitkit-apk.yml`): nightly `05:00` UTC, `workflow_dispatch`, and pull requests that change the workflow. Gradle uses `BITKIT_BUILD_TOKEN`. The release is created with the workflow token.
- `E2E Android` (`.github/workflows/e2e-android.yml`): `workflow_dispatch` and pull requests that change the runner. One Pixel 6, API 33 emulator. The default grep is `Bitkit`. The suite may rerun once; the job summary says whether that happened. Each test that ran uploads its own redacted side-by-side video, kept for 5 days: `video-signup-sms-bitkit` (`signup-sms-bitkit.mp4`), `video-seller-listing-bitkit` (`seller-listing-bitkit.mp4`), and `video-buyer-purchase-bitkit` (`buyer-purchase-bitkit.mp4`). Raw browser and Android recordings, logs, screenshots, page source, logcat, traces, `timing.json`, and the VPN country notes are uploaded only when the job fails, as `debug-<test>`, also for 5 days. Those files are already redacted.

When the job fails, each `debug-<test>` artefact holds that test's raw redacted recordings plus the shared Chromium trace, Appium screenshot, redacted page source, redacted logcat, `timing.json`, the redaction ledger, and the VPN country notes. Redaction replaces known secret values and does not print them. Secret frames in the recordings are blacked out before upload. If a recording cannot be blacked out, it is deleted and the job fails, naming the test.

## Recordings

Every Android run records both screens. Playwright writes `artifacts/videos/<test>/browser-*.webm` (960×540) for the Chromium window. Appium's `startRecordingScreen` writes `android-*.mp4` for the emulator. `timing.json` in that folder stores each recording's wall-clock start, in milliseconds since the epoch. `npm run videos:combine` uses those times to delay the later video, then stacks the browser on the left and Bitkit on the right into `<test>.mp4`.

On a finished Actions run, open the run page and download one video artefact. From a checkout with `gh`:

```bash
gh run download <run-id> --repo pubky/pubky-e2e -n video-seller-listing-bitkit
```

Android's `screenrecord` stores at most 180 seconds in one chunk. Appium continues up to 30 minutes and joins the chunks with ffmpeg when a test runs longer than that. The browser recording starts when Chromium opens, after Bitkit's wallet onboarding, so the left side of the combined video holds its first frame until then.

The mnemonic entry and the SMS number and code are blacked out afterwards. The recording is not paused, and `timing.json` keeps the original start times, so the combined video stays in sync. Re-encoding uses a constant frame rate and is trimmed back to the original length, because concatenated screenrecord chunks otherwise grow by more than the few seconds of drift that is allowed. A window that cannot be blacked out is deleted, and the job fails with the test name. A test that opened both recordings and has no combined video fails the job the same way.
