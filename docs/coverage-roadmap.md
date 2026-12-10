# Coverage roadmap

What pubky-e2e already runs, and which flows are worth adding next. Ranked by the damage a regression does, how often the path is used, and how much emulator and staging time it costs.

## Already covered

| Test | What is proved | Where |
| --- | --- | --- |
| signup-sms-bitkit | SMS sign-up on staging, approved in a fresh Bitkit wallet, pubky matches, a post is published. | PR #9 |
| seller-listing-bitkit | Seller seed restore, Bitkit sign-in, Bitcoin receiving, a digital listing a guest can see, cleanup. Kept on PR #9 so that branch stays green on its own. | PR #9 |
| marketplace-sell-buy-bitkit | The seller publishes one digital listing, then the buyer signs in or signs up, pays in Bitkit, and both orders show paid. One video, switching from the seller browser to the buyer browser. | PR #10 |

CI exits through a Swiss Proton WireGuard tunnel because staging refuses selling from EU, UK, and US addresses. Each test uploads its own combined video, kept for 5 days. A small restore note is uploaded on every attempt. Logs, screenshots, page source, and the wider logcat are uploaded only when the job fails, also for 5 days.

## What the recent runs showed

Pubky auth on this Android build takes about 20 to 45 seconds. The relay log shows the approval POST within a few seconds. The rest of the wait is Bitkit's Paykit lock: `identityStatus`, `issuedReceipts`, and `allPaymentRequests` sit in a queue of roughly 2 to 21 seconds, and the identity is republished before approval. The captured windows did not show `Stopped waiting for Pubky identity republishing` or HTTP 408 or 429 from the relay.

The Authorize control is no longer the failure. The emulator is switched to gestural immersive navigation before the suite, and the auth sheet completes. Appium's in-test `adb_shell` call is refused unless that insecure feature is enabled, so the shell script before the suite is the change that actually hides the navigation bar.

Seller restore failed when a Received Bitcoin sheet covered the balance. On run 48439258293 the timeout page source was `ReceivedTransactionButton` ("Excellent!") for 1,500 sats, not Move to Spark and not a spending-balance error. The restore wait now taps that button, and a short redacted `to.bitkit.dev` note is uploaded on every attempt. The latest signup and seller-listing head passed on the first attempt. The note showed VSS restore, then LDK and Electrum. Firebase starts and reports that Google Play services are missing. Spark stays off: `BREEZ_API_KEY` and `BLOCKTANK_REGTEST_AUTH` are empty. A bare Appium `adb_shell` feature name made the server exit, so that flag is not set.

The purchase passed on the first attempt in run 48490423670 (3 passing, 18m 49s), including the buyer opening the delivery text. Earlier attempts failed when the suite opened the payment-request bell over the automatic slider, or when three swipes left the slider up without `SendSuccess`. The test no longer opens the bell, backgrounds Bitkit, or pulls to refresh. Each payment step waits up to five minutes, records its time from the checkout click, and warns when a step takes longer than 30 seconds. Two first-attempt greens with that timing already landed (runs 48574033006 and 48589517941). The seller and buyer are now one test, marketplace-sell-buy-bitkit, so the buyer does not repeat a separate seller setup.

## Next flows

### 1. Make the Bitkit swipe reach a paid order on the first attempt

Risk: high. Restore can pass and the grab slider can still miss `SendSuccess`, or the request can stay in the bell. A full rerun hides that and doubles CI. Cost: medium. It is the same buyer purchase, with the slider and the payment-request list, not a new journey.

### 2. Buyer opens the digital delivery text

Risk: high for the marketplace, and the current orders page did not show Reveal text within 30s after the order was paid. Cost: low once the control is on the paid order. It extends marketplace-sell-buy-bitkit. Do not fail the paid-order check on a missing button until that screen is stable.

### 3. Order lifecycle after payment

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
