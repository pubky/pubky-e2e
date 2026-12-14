# pubky-e2e

Cross-app regression tests for Pubky on staging. One TypeScript journey drives desktop Chromium and Bitkit Android together.

WebdriverIO's Mocha runner owns the process, because the Bitkit helpers use its globals (`driver`, `$`, `expect`). `playwright-core` launches Chromium inside the same test. It is not Playwright Test. Appium 3 with UiAutomator2 drives one Android emulator. Pubky Ring is not part of this phase.

## Journeys

| Test | What it covers |
| --- | --- |
| signup-sms-bitkit | SMS sign-up on staging pubky-app, approved in Bitkit Android |
| marketplace-sell-buy-bitkit | One seller publishes a listing and one buyer pays for it in Bitkit |

Ring on Android and iOS comes after the Bitkit journeys. The old iOS Safari suite is in `legacy/ios-safari/` and is not executed.

## signup-sms-bitkit

1. Reinstall Bitkit (`to.bitkit.dev`) and finish wallet onboarding. The wallet is new each run.
2. Open `https://staging.pubky.app` in desktop Chromium (the QR card is hidden below the `md` breakpoint).
3. Submit the staging SMS number and code.
4. Continue with Bitkit and copy the `pubkyauth://signup_grant` link.
5. Enter that link through Bitkit's E2E scan prompt and authorise. Bitkit creates the profile.
6. Finish tags, follow, and the welcome dialog on pubky-app, publish a post, and compare the pubky with Bitkit.

Names and posts use `e2e-<run id>`. Accounts are not deleted.

## marketplace-sell-buy-bitkit

One test, on one emulator, after signup-sms-bitkit. The seller browser is recorded while the seller is driving, then closed. The buyer browser is recorded for the purchase. A short seller segment at the end checks the paid order. The combined video captions which profile is on the web side.

1. Restore `BITKIT_SELLER_SEED` when that wallet is not already loaded. The seed words are cut out of the video.
2. Sign in on staging as that identity. A new homeserver account takes the signup-sms-bitkit path. An account that already exists uses the `pubkyauth://signin_grant` link.
3. Open `/shop/marketplace/settings` and approve Bitkit receiving when the shop asks. A wallet that already shows Connected is left as it is. The sell page is then polled until a listing can be published, and the log records why it was blocked (`no-method` or `paykit-unreachable`) and the Bitcoin status text.
4. Publish a digital listing titled `e2e-<run id>-shop` at 1500 sats and open it without the seller session. The delivery text is `Delivered by pubky-e2e.`
5. Restore `BITKIT_BUYER_SEED`. If the on-chain balance cannot cover the price and a miner fee, deposit regtest coins with `BLOCKTANK_REGTEST_AUTH` and mine one block.
6. Copy the buyer public key from Bitkit, resolve its PKARR record, assert that it equals the restored `wallet1` pubky (`pubky6ihdj1drd8o6w5u3qt59n84nu5nue6cbrmdhuowe7nunfrm9dfjo`) and differs from the seller's pubky, and sign in with Bitkit. The buyer never falls back to SMS sign-up.
7. Open the listing, check out with Bitkit, and swipe to pay with one deliberate interaction per step and zero retries. `PaymentRequestsBell` appearing records `payment request received`. If Bitkit auto-presents the payment sheet, the test uses it (`path=auto-sheet`). Otherwise it logs `STEP buyer: payment request bell fallback WARN`, taps `PaymentRequestsBell` once, taps the matching `PaymentRequestPay` button once (`path=bell`), and waits patiently (up to 5 minutes) for `SendConfirmation` / `GRAB`, failing fast on any Bitkit payment error screen. After one deliberate slide and `SendSuccess`, mine 2 blocks and poll `ActivityShort-0` for up to 60s for confirmation. Stage timings and path (`auto-sheet` vs `bell`) are written to `$GITHUB_STEP_SUMMARY` and `artifacts/paykit-latency.json`.
8. Reopen the seller session and check that the seller orders page shows the listing as paid (allowing the seller's automatic payment confirmation pass to confirm the order), then reopen the buyer session so this run's order card shows confirmed/paid and the buyer opens and verifies the digital delivery text. Staging orders are not deleted.
9. Delete the listing. A cleanup error does not fail the run.

Each of those parts is one line in the log and one row in the job summary, for example `STEP seller: publish listing PASS (42s)`. A step over 30 seconds still passes and is marked `WARN slow`. A thrown error is `FAIL` with the reason.

Bitcoin stays on "Needs attention" until Connect Bitkit is used. A listing that ships asks for a delivery key before it can be published, so this test uses digital delivery.

Bitkit's Authorize button sits in a footer over the three-button navigation bar. The emulator switches to gestural immersive navigation before the suite, and the test taps the upper half of the button while the sheet is still on Authorize.

Staging holds selling in the EU, the UK, and the US. `GET /shop-embed/api/marketplace/client-region` reports the edge country, and the marketplace service refuses `listing.register` for a blocked seller IP. A client region header does not change that answer. CI brings up `PROTONVPN_WG_CONFIG` (a Proton WireGuard config for a Swiss exit, with Canada as the fallback) before the emulator boots, checks the shop country, and fails immediately when it is blocked. GitHub's own address ranges stay on the runner's original gateway so artefact and release downloads still work. When the secret is unset, the tunnel is skipped and marketplace-sell-buy-bitkit is reported as skipped, so signup-sms-bitkit can still pass.

Bitkit sometimes restores savings and then shows "SPENDING BALANCE ERROR" for the Lightning wallet. The test taps Try Again a few times and continues once the wallet home is up. This test pays on-chain, not over Lightning.

The test is skipped when the buyer seed, the Blocktank secret, or the Proton config is missing.

## Secrets

Set these as environment variables locally, or as repository Actions secrets in CI. The tests fail with the missing names and never print values.

| Name | Used by |
| --- | --- |
| `STAGING_BASIC_AUTH_USER`, `STAGING_BASIC_AUTH_PASS` | Basic auth on staging.pubky.app (realm `pubky-stag`) |
| `STAGING_SMS_NUMBER`, `STAGING_SMS_CODE` | SMS sign-up. The known staging test number is `+447123456789`. The code comes from the secret. |
| `BITKIT_BUILD_TOKEN` | APK workflow only. Classic PAT with `read:packages`, used as the Gradle GitHub Packages password. It is not a checkout token. |
| `BITKIT_SELLER_SEED` | marketplace-sell-buy-bitkit. Typed and forwarded when set. signup-sms-bitkit does not need it. |
| `BITKIT_BUYER_SEED`, `BLOCKTANK_REGTEST_AUTH` | marketplace-sell-buy-bitkit. Typed and forwarded when set. |
| `PROTONVPN_WG_CONFIG` | Full Proton WireGuard config (wg-quick). CI exits through it before any staging traffic. Unset skips marketplace-sell-buy-bitkit. Never commit it. |

`BITKIT_BUILD_TOKEN` authenticates as GitHub user `catch-21`.

Copy `.env.example` to `.env` for a local run.

## Bitkit helpers and APK

Helpers are not copied into this repo. `synonymdev/bitkit-e2e-tests` has no `LICENSE` file (`package.json` says ISC). `scripts/fetch-bitkit-e2e.sh` clones that repo at the SHA in `BITKIT_E2E_SHA` into `vendor/bitkit-e2e-tests` (gitignored). Tests import it through the `@bitkit/*` alias in `tsconfig.wdio.json`.

```bash
npm ci
npm run bitkit:fetch
```

`bitkit:fetch` is safe to repeat. The helper checkout stays put when the SHA already matches. The APK script keeps `aut/bitkit_e2e.apk` unless `BITKIT_APK_REFRESH=1` or `BITKIT_APK_VERSION` is set.

The regtest APK is not a Bitkit GitHub release asset (those are mainnet). `.github/workflows/bitkit-apk.yml` runs nightly and on demand. With no input it uses the latest `synonymdev/bitkit-android` release tag and, when this repo has no `bitkit-<tag>` release carrying `bitkit_e2e.apk`, builds the dev debug variant the way Bitkit's staging E2E workflow does (`E2E=true`, `E2E_BACKEND=network`) and uploads that APK. `bitkit_ref` may instead be a branch, a tag, or a commit (`v3.2.0-rc4`, `feat/paykit-v0.2`, or a SHA). A tag is published as `bitkit-<tag>` and is not rebuilt once `bitkit_e2e.apk` is there. A branch is published as a prerelease `bitkit-<branch>-<short sha>`, with slashes turned into hyphens, so a newer commit on that branch is built again. A commit is published as a prerelease `bitkit-<short sha>`. The workflow checks out that exact commit. Branch and commit builds are never picked by default. The Android test workflow downloads the latest full `bitkit-*` release, or one pinned with `bitkit_version` (`BITKIT_APK_VERSION` locally). `BITKIT_APK_PATH` forces a local file.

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
- `E2E Android` (`.github/workflows/e2e-android.yml`): `workflow_dispatch` and pull requests that change the runner. One Pixel 6, API 33 emulator. The default grep is `Bitkit`. The suite runs once. A failure fails the job and still uploads the videos, step logs, and debug artefacts. Each test that ran uploads its own redacted side-by-side video, kept for 5 days: `video-signup-sms-bitkit` (`signup-sms-bitkit.mp4`) and `video-marketplace-sell-buy-bitkit` (`marketplace-sell-buy-bitkit.mp4`). Logs, per-spec web screenshots, Appium screenshots, redacted page source, scrubbed logcat, traces, `timing.json`, and the VPN country diagnostics are uploaded only when the job fails, as `debug-<test>`, also for 5 days. Raw recordings are deleted after combination and are never uploaded.

When the job fails, each `debug-<test>` artefact holds that test's `timing.json`, redaction ledger, per-spec Chromium screenshot, Appium screenshot, redacted page source, scrubbed logcat, Paykit traces, restore notes, and VPN country diagnostics. Redaction replaces known secret values and derived credentials without printing them. Secret frames are cut out of both halves before upload. If a cut cannot be made, the recordings are deleted and the job fails, naming the test.

## Recordings

Every Android run records both screens. Playwright writes `artifacts/videos/<test>/browser-*.webm` (960×540) for the Chromium window. Appium's `startRecordingScreen` writes `android-*.mp4` for the emulator. `timing.json` in that folder stores each recording's wall-clock start, in milliseconds since the epoch. `npm run videos:combine` uses those times to delay the later video, then stacks the browser on the left and Bitkit on the right into `<test>.mp4`.

On a finished Actions run, open the run page and download one video artefact. From a checkout with `gh`:

```bash
gh run download <run-id> --repo pubky/pubky-e2e -n video-marketplace-sell-buy-bitkit
```

Android's `screenrecord` stores at most 180 seconds in one chunk. Appium continues up to 30 minutes and joins the chunks. The file is often shorter than the time from the start call to the stop call; that missing time is at the beginning, so the Android half is anchored to the stop time. A hole later in the file is held on the last frame, so the frames after it stay on the same clock. Both halves are then placed on one wall clock. Each half has a `HH:MM:SS` clock in the bottom corner. Seed entry and the SMS code are cut from both halves for the same wall-clock interval. The shop video joins the seller recording, then the buyer recording, with a caption naming the profile. A window that cannot be cut deletes that test's recordings, and the job fails with the test name. A test that opened both recordings and has no combined video fails the job the same way. The job also fails when the two clocks disagree by more than a second.
