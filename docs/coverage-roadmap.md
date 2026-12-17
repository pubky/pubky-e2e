# Coverage roadmap

What pubky-e2e already runs, and which flows are worth adding next. Ranked by the damage a regression does, how often the path is used, and how much emulator and staging time it costs.

## Already covered

| Test | What is proved | Where |
| --- | --- | --- |
| signup-sms-bitkit | SMS sign-up on staging, approved in a fresh Bitkit wallet, pubky matches, a post is published. | PR #9 |
| marketplace-sell-buy-bitkit | The seller publishes one digital listing, then the buyer signs in as restored `wallet1` (no SMS sign-up), pays in Bitkit, opens digital delivery text, and both scoped order cards show paid. One video, switching from the seller browser to the buyer browser. | PR #10 |
| marketplace-physical-bitkit | The seller ensures a published delivery encryption key on this device (idempotently handling first-time creation or already-configured keys), publishes a physical Heinz Baked Beans print listing with flat shipping and package dimensions, then the buyer signs in as restored `wallet1`, enters a shipping address, pays item + shipping in Bitkit, seller verifies decrypted address on the packing slip and marks the order shipped with tracking, and buyer confirms delivery so both sides reach delivered/completed. | `test/specs/marketplace-physical-bitkit.e2e.ts` |

CI exits through a Swiss Proton WireGuard tunnel because staging refuses selling from EU, UK, and US addresses. Each test uploads its own combined video, kept for 5 days. A small restore note is uploaded on every attempt. Logs, screenshots, page source, and the wider logcat are uploaded only when the job fails, also for 5 days.

## What the recent runs showed

Pubky auth on this Android build takes about 20 to 45 seconds. The relay log shows the approval POST within a few seconds. The rest of the wait is Bitkit's Paykit lock: `identityStatus`, `issuedReceipts`, and `allPaymentRequests` sit in a queue of roughly 2 to 21 seconds, and the identity is republished before approval. The captured windows did not show `Stopped waiting for Pubky identity republishing` or HTTP 408 or 429 from the relay.

The Authorize control is no longer the failure. The emulator is switched to gestural immersive navigation before the suite, and the auth sheet completes. Appium's in-test `adb_shell` call is refused unless that insecure feature is enabled, so the shell script before the suite is the change that actually hides the navigation bar.

Seller restore failed when a Received Bitcoin sheet covered the balance. On run 48439258293 the timeout page source was `ReceivedTransactionButton` ("Excellent!") for 1,500 sats, not Move to Spark and not a spending-balance error. The restore wait now taps that button, and a short redacted `to.bitkit.dev` note is uploaded on every attempt. The latest signup and seller-listing head passed on the first attempt. The note showed VSS restore, then LDK and Electrum. Firebase starts and reports that Google Play services are missing. Spark stays off: `BREEZ_API_KEY` and `BLOCKTANK_REGTEST_AUTH` are empty. A bare Appium `adb_shell` feature name made the server exit, so that flag is not set.

The purchase passes on the first attempt in `marketplace-sell-buy-bitkit`, including the buyer opening and verifying the digital delivery text. When a pending Paykit request stays behind `PaymentRequestsBell` without auto-presenting `SendConfirmation`, the test waits a short ~10s grace window, logs an explicit `WARN`, and deterministically taps the matching request in the list. The test never backgrounds Bitkit or pulls to refresh, and there is no silent second payment retry. Each payment step has a tight timeout, records its time from the checkout click, and warns when slower than 30 seconds.

## Next flows

### 1. Resolve Bitkit auto-presentation of pending Paykit payment requests

Risk: high. Pending Paykit requests currently remain behind `PaymentRequestsBell` without auto-presenting `SendConfirmation`, requiring the E2E suite's ~10s bell fallback warning. Fixing this in `bitkit-android` will eliminate the fallback and improve real-user UX.

### 2. Order lifecycle after payment

Risk: high for a marketplace that ships or delivers. Mark fulfilled, confirm the buyer sees the new state, and cover a seller notification if staging shows one. Cost: medium. It needs the paid marketplace-sell-buy-bitkit order and more UI, not a new wallet.

### 4. Physical listing and a delivery key

Risk: high. Shipping cannot be published until the seller has a delivery key, and checkout blocks with "hasn't finished setting up delivery" when that key is missing. Cost: high. It needs a key ceremony in Bitkit, an address, and a different checkout from the digital path.

### 5. Profile edit, follow, and a second post

Risk: medium. signup-sms-bitkit already publishes one post. Editing the profile and following another pubky catches homeserver writes that sign-up does not. Cost: low to medium on the same signup session.

### 6. Mobile web on the emulator's Chrome, with an `intent://` handoff

Risk: medium. signup-sms-bitkit uses desktop Chromium and pastes `pubkyauth://` into Bitkit's scan prompt. A phone browser is the path real users take. Cost: high. Chrome on the emulator, the intent chooser, and the return to the browser are a new driver surface.

### 7. Refunds and disputes

Risk: medium once orders exist, and only if staging exposes them. Cost: high and product-dependent. Do not automate a flow the shop does not offer yet.

### 8. Pubky Ring as a second signer

Risk: medium. Bitkit is the only signer in CI. Ring is the other app that approves `pubkyauth://`. Cost: high. It wants its own APK workflow, its own screens, and a shared approve interface, on a branch that does not change signup-sms-bitkit or marketplace-sell-buy-bitkit. Start only after restore and the buyer purchase are clean on the first attempt.

### 9. iOS

Risk: medium for parity, low for this Android repo's current gate. Cost: very high. The old Safari suite is in `legacy/ios-safari/` and is not executed. Leave it until Android restore and Ring are stable.
