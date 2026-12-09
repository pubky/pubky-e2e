import {
  confirmInputOnKeyboard,
  elementById,
  enterAddressViaScanPrompt,
  swipeFullScreen,
  tap,
  typeText,
} from '@bitkit/helpers/actions';
import { pressAuthorizeUntilDismissed } from './bitkit-auth';

async function waitForSignupHomeserver(): Promise<void> {
  const homeserver = elementById('PubkySignupHomeserver');
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await homeserver.isDisplayed().catch(() => false)) return;
    await swipeFullScreen('up', { upStartYPercent: 0.75, upEndYPercent: 0.35 });
  }
  await homeserver.waitForDisplayed({ timeout: 15_000 });
}

/**
 * Scan-prompt entry through Create Profile. This is not createProfile(): that helper
 * starts at openPubkyChoice(), which is a different entry from an incoming signup_grant.
 */
export async function authoriseSignupInBitkit(link: string, profileName: string): Promise<void> {
  await enterAddressViaScanPrompt(link);
  await waitForSignupHomeserver();
  await pressAuthorizeUntilDismissed();

  const username = elementById('CreateProfileUsername');
  await username.waitForDisplayed({ timeout: 90_000 });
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
}
