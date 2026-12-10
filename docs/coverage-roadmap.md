# Coverage roadmap

What pubky-e2e already runs, and which flows are worth adding next. Ranked by the damage a regression does, how often the path is used, and how much emulator and staging time it costs.

## Already covered

| Journey | What is proved | Where |
| --- | --- | --- |
| J1 | In-browser key sign-up is gone from pubky-app. | No test remains. |
| J2 | SMS sign-up on staging, approved in a fresh Bitkit wallet, pubky matches, a post is published. | PR #9 |
| J3 | Seller seed restore, Bitkit sign-in, Bitcoin receiving, a digital listing a guest can see, cleanup. | PR #9 |
| J4 | Buyer sign-in or SMS sign-up, checkout, Bitkit swipe to pay, one Blocktank regtest block, paid orders for buyer and seller. | PR #10 |

CI exits through a Swiss Proton WireGuard tunnel because staging refuses selling from EU, UK, and US addresses. Screen recordings are uploaded once and kept for 5 days. Logs, screenshots, page source, and logcat are uploaded only when the job fails, also for 5 days.

## What the recent runs showed

Pubky auth on this Android build takes about 20 to 45 seconds. The relay log shows the approval POST within a few seconds. The rest of the wait is Bitkit's Paykit lock: `identityStatus`, `issuedReceipts`, and `allPaymentRequests` sit in a queue of roughly 2 to 21 seconds, and the identity is republished before approval. The captured windows did not show `Stopped waiting for Pubky identity republishing` or HTTP 408 or 429 from the relay.

The Authorize control is no longer the failure. The emulator is switched to gestural immersive navigation before the suite, and the auth sheet completes. Appium's in-test `adb_shell` call is refused unless that insecure feature is enabled, so the shell script before the suite is the change that actually hides the navigation bar.

Seller restore is the flake. `restoreWallet` sometimes throws `Wallet home did not show after restore` after Get Started. A full-suite retry then passes. The saved logcat for that timeout is not in the job log, and a job that passes on retry does not upload the failure bundle, so Spark, Breez, and Firebase lines from that stall were not available here. The published regtest APK has an empty `BREEZ_API_KEY` (Spark off) and an empty `BLOCKTANK_REGTEST_AUTH`.

## Next flows

### 1. Make seller restore reliable, then keep J4 on two clean passes

Risk: high. A restore that needs a full rerun hides real failures and doubles CI. Cost: low once the stall screen and logcat are in the job log. Do this before adding journeys.

### 2. Digital delivery content, then the paid order the buyer can open

Risk: high. Checkout refused to pay until the edit page saved how buyers receive the item. J4 now saves a text delivery. The next assertion is that the buyer can open that text on the paid order. Cost: low. It extends J4 rather than adding a wallet restore.

### 3. Order lifecycle after payment

Risk: high for a marketplace that ships or delivers. Mark fulfilled, confirm the buyer sees the new state, and cover a seller notification if staging shows one. Cost: medium. It needs the paid J4 order and more UI, not a new wallet.

### 4. Physical listing and a delivery key

Risk: high. Shipping cannot be published until the seller has a delivery key, and checkout blocks with "hasn't finished setting up delivery" when that key is missing. Cost: high. It needs a key ceremony in Bitkit, an address, and a different checkout from the digital path.

### 5. Profile edit, follow, and a second post

Risk: medium. J2 already publishes one post. Editing the profile and following another pubky catches homeserver writes that sign-up does not. Cost: low to medium on the same J2 session.

### 6. Mobile web on the emulator's Chrome, with an `intent://` handoff

Risk: medium. J2 uses desktop Chromium and pastes `pubkyauth://` into Bitkit's scan prompt. A phone browser is the path real users take. Cost: high. Chrome on the emulator, the intent chooser, and the return to the browser are a new driver surface.

### 7. Refunds and disputes

Risk: medium once orders exist, and only if staging exposes them. Cost: high and product-dependent. Do not automate a flow the shop does not offer yet.

### 8. Pubky Ring as a second signer

Risk: medium. Bitkit is the only signer in CI. Ring is the other app that approves `pubkyauth://`. Cost: high. It wants its own APK workflow, its own screens, and a shared approve interface, on a branch that does not change J2 to J4. Start only after restore and J4 are clean on the first attempt.

### 9. iOS

Risk: medium for parity, low for this Android repo's current gate. Cost: very high. The old Safari suite is in `legacy/ios-safari/` and is not executed. Leave it until Android restore and Ring are stable.
