# Local pilot validation — 2026-11-10

Final reviewed suite: **3/3 passed in 63.83s**, eight recorded agent steps replayed, zero model calls/tokens and zero retries. See the [compact report-derived summary](validation/results-2026-11-10.json) for run IDs, source hashes and counts. The earlier runs below document how the pilot reached this state.

## Build and environment

- App: `pubky/pubky-mobile-app-ios` at `0c202dd46a65f4c2a5fbe96ac82010d8548f001b`, clean source checkout.
- Test repository base: `4a3e4baa077984043f5e0e0c0757dd74e0934565`; local changes on `codex/native-app-e2e-pilot`.
- Native iOS Debug, arm64, fake services through the app's existing launch-argument fixtures.
- Xcode 26.0.1 (17A400), iOS 26.0, iPhone 17 simulator named `Pubky Native e2e Pilot`.
- Node 24.9.0, e2e 0.23.0, mobile engine 0.12.6, agent-device 0.21.36.
- App build succeeded with raised Swift expression solver limits; app and dependency sources are unchanged. The first builds also encountered insufficient disk space while SwiftPM extracted unused Sentry binary variants. Temporary manifest edits were restored before the successful build.

## Original locator baseline repeatability

Final run: `.local/runs/2026-11-10T09-34-47.540Z/`.

**9/9 passed**, exit code **0**, in **191.19 seconds**. Each journey passed all three runs, with one worker, retries set to zero, and an app reinstall plus explicit fixture launch before each attempt.

| Journey | Result | Per-run duration |
| --- | --- | --- |
| Compose/publish | 3/3 passed | 12.86s, 13.55s, 13.70s |
| New account onboarding | 3/3 passed | 21.20s, 22.21s, 21.39s |
| Edit profile | 3/3 passed | 28.11s, 26.91s, 31.03s |

The report records zero flaky tests, zero run errors and zero model tokens. This is a small local repeatability sample, not a CI reliability claim. See the run's `summary.md`, `report.json`, JUnit, traces and videos for the evidence.

## Intentional failure

Run: `.local/runs/2026-11-10T09-34-21.665Z/`.

Temporarily replaced the Home post assertion with text the test never published. The run exited **1** with **ASSERTION_FAILED**, rather than an infrastructure error. It retained a screenshot, a screen tree, a video, a trace, JSON and JUnit. The original assertion was restored before repeatability validation.

## What the first runs exposed

- SwiftUI's Post toolbar control exposes the same ID on a wrapper and its button. Selecting the button role avoids ambiguity.
- A post can exist in Home and the profile during navigation. Assertions are scoped to the expected screen.
- iOS has no generic keyboard dismiss key on these fields. Submit Name before focusing Bio or scrolling to the action.
- A tap on Bio while Name's keyboard covered it did not focus Bio; trying to fill it then produced a driver transport error. The journey now submits Name first and checks Bio focus before filling it.
- Visibility did not ensure Save was above the floating navigation bar. An additional form scroll exposes it, and assertions verify the saved values rather than trusting a successful tap.

## Codex AI evaluation

The pilot now defaults to the Codex ACP executor, using the existing local ChatGPT login. All three journeys express their actions as `agent.act` goals and verify the resulting UI with deterministic assertions. The adapter resolved the account's default model to `gpt-6.1-sol`.

Packages added: `@e2e-dev/acp` 0.1.1 and `@agentclientprotocol/codex-acp` 2.6.0. The bundled Codex CLI also confirmed `Logged in using ChatGPT`; no auth files were copied into the project and no gateway key was used.

First live run, starting with an empty `.e2e/cache-codex`: `.local/runs/2026-11-10T09-55-00.802Z/`.

- Compose/publish passed in 55.44s using two live agent turns.
- Onboarding passed in 87.73s using three live agent turns.
- Profile editing was blocked in 136.16s: filling Bio while Name's keyboard covered it caused driver transport errors. The failed goal did not save a recording.
- The run reported 890,414 model tokens, including 792,320 prompt-cached tokens, and six ACP prompt turns. Prompt caching is different from replaying UI actions. ACP's prompt-turn count is not a count of every underlying inference request, and these figures do not measure subscription credit impact.

The profile journey now supplies the observed iOS keyboard and floating-navigation behavior as agent context. Its actions remain model-driven; the locator fallback is available only through explicit locator mode.

Guided live profile run: `.local/runs/2026-11-10T10-00-24.479Z/` — **passed** in **81.77s**, including two live Codex turns. The model edited both fields, saved, reopened the editor, and the locator assertions confirmed both persisted values. This run reported 334,350 tokens, including 297,728 prompt-cached tokens. Together with the successful compose and onboarding steps above, all seven agent goals have been executed live and recorded.

Initial full strict replay: `.local/runs/2026-11-10T10-02-07.676Z/` — **3/3 passed**, exit **0**, in **59.92s**, with **7 recorded steps replayed, 0 model calls and 0 model tokens**. Retries remained zero. All seven agent steps reported replay hits; the report has no run errors.

| Journey | Successful live AI attempt | Full-suite strict replay |
| --- | --- | --- |
| Compose/publish | 55.44s, 2 live turns | 13.38s |
| Onboarding | 87.73s, 3 live turns | 21.26s |
| Edit profile, with form guidance | 81.56s, 2 live turns | 25.04s |

These live results came from the two invocations identified above: the first full run was 2/3, then the guided profile rerun passed. The subsequent complete strict-replay invocation passed all three together. This demonstrates both Codex-driven actions and reuse of their recordings; it does not establish long-run flake rates or automatic recovery from arbitrary UI changes.

## Final review validation

Onboarding now stops on follow suggestions and explicitly verifies that Fixture Author's button reads `Following` before finishing. This splits onboarding into four agent goals, bringing the suite to eight goals.

Updated onboarding run: `.local/runs/2026-11-10T10-24-26.800Z/` — **1/1 passed in 69.87s**, with two live Codex turns for the changed goals and two replay hits. The report records 159,928 model tokens, including 146,816 prompt-cached tokens. Both changed goals were recorded after their deterministic outcome assertions passed.

Final full strict replay: `.local/runs/2026-11-10T10-25-57.278Z/` — **3/3 passed**, exit **0**, in **63.83s**. All **8 agent steps replayed**, with **0 model calls, 0 model tokens, 0 retries and 0 run errors**. Compose took 14.24s, onboarding 22.15s and profile editing 27.16s. `npm run check`, discovery of all three iOS tests, and shell syntax validation also passed.

## Limits

This validates local simulator UI automation with fake dependencies. It does not validate live Ring authentication, backend writes, physical devices, Android, long-run reliability or billed model cost. The original 9/9 result is locator-only and must not be presented as AI validation. Android remains explicitly blocked until equivalent fixture support and selectors are implemented.

Raw screenshots, videos, recordings and full reports remain local and Git-ignored. The compact summary includes hashes of the current test sources and each source report; it is a summary of the local evidence, not an independently reproducible recording. A fresh checkout needs a Codex login and an initial recording run. No CI workflows are added by this pilot.
