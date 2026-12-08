import {
  confirmInputOnKeyboard,
  elementById,
  enterAddressViaScanPrompt,
  swipeFullScreen,
  tap,
  typeText,
} from '@bitkit/helpers/actions';

async function swipeUntil(testId: string, timeoutMs: number): Promise<boolean> {
  const target = elementById(testId);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await target.isDisplayed().catch(() => false)) return true;
    await swipeFullScreen('up', { upStartYPercent: 0.75, upEndYPercent: 0.35 });
  }
  return target.isDisplayed().catch(() => false);
}

async function approveAndDismiss(): Promise<void> {
  await tap('PubkyAuthAuthorize');
  await elementById('PubkyAuthOK').waitForDisplayed({ timeout: 120_000 });
  await tap('PubkyAuthOK');
}

/**
 * Approves a pubkyauth link already pasted into the scan prompt.
 * A new signup shows the homeserver card and Create Profile. A sign-in, or a
 * signup for a pubky this wallet already holds, stops at Authorize.
 */
export async function authorisePubkyLink(link: string, profileName: string): Promise<'new-signup' | 'existing'> {
  await enterAddressViaScanPrompt(link);
  const sawHomeserver = await swipeUntil('PubkySignupHomeserver', 20_000);
  if (!sawHomeserver) {
    await elementById('PubkyAuthAuthorize').waitForDisplayed({ timeout: 30_000 });
    await approveAndDismiss();
    return 'existing';
  }

  await tap('PubkyAuthAuthorize');
  const username = elementById('CreateProfileUsername');
  await username.waitForDisplayed({ timeout: 120_000 });
  await typeText('CreateProfileUsername', profileName);
  await confirmInputOnKeyboard();
  const save = elementById('CreateProfileSave');
  if (!(await save.isDisplayed().catch(() => false))) {
    try {
      await driver.hideKeyboard();
    } catch {
      // The keyboard is already hidden, or this driver cannot hide it.
    }
  }
  await save.waitForDisplayed({ timeout: 15_000 });
  await tap('CreateProfileSave');
  await elementById('PayContactsContinue').waitForDisplayed({ timeout: 90_000 });
  await tap('PayContactsContinue');
  return 'new-signup';
}
