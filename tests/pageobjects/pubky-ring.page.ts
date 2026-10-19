import { clickFirstExisting, setValueFirstExisting, waitForExisting } from '../helpers/ui';
import { switchToNativeContext } from '../helpers/apps';

const RING_APPROVE_SELECTORS = [
  '~ConfirmAuthAuthorizeButton',
  '//XCUIElementTypeButton[@name="Authorize"]',
  '//XCUIElementTypeButton[@name="Confirm"]',
  '//XCUIElementTypeButton[@name="Approve"]',
];

const RING_SUCCESS_SELECTORS = [
  '~ConfirmAuthSuccessButton',
  '//XCUIElementTypeButton[@name="OK"]',
];

const RING_HOME_SELECTORS = ['~AddPubkyButton'];

const RING_FIRST_RUN_SELECTORS = ['~TermsContinueButton', '~OnboardingContinueButton'];

export class PubkyRingPage {
  private async advanceFirstRunIfPresent(): Promise<boolean> {
    for (const selector of RING_FIRST_RUN_SELECTORS) {
      const button = await $(selector);
      if ((await button.isExisting()) && (await button.isDisplayed())) {
        await button.click();
        await browser.pause(400);
        return true;
      }
    }
    return false;
  }

  async completeFirstRunUntilHome(): Promise<void> {
    await switchToNativeContext();
    await browser.waitUntil(
      async () => {
        const home = await $(RING_HOME_SELECTORS[0]);
        if ((await home.isExisting()) && (await home.isDisplayed())) return true;
        await this.advanceFirstRunIfPresent();
        return false;
      },
      {
        timeout: 60000,
        interval: 500,
        timeoutMsg: 'Pubky Ring did not reach the home screen',
      },
    );
  }

  async ensureExistingProfileSeedImported(seedPhrase: string): Promise<void> {
    const words = seedPhrase.trim().split(/\s+/).filter(Boolean);
    if (words.length !== 12) {
      throw new Error(`RING_EXISTING_PROFILE_SEED_PHRASE must contain 12 words (received ${words.length})`);
    }

    await this.completeFirstRunUntilHome();
    await clickFirstExisting(['~AddPubkyButton'], 20000);
    await clickFirstExisting(['~AddPubkyImport'], 20000);
    await clickFirstExisting(['~RecoveryPhraseButton'], 20000);

    for (let index = 0; index < words.length; index += 1) {
      await setValueFirstExisting([`~MnemonicWordInput-${index + 1}`], words[index], 20000);
    }

    try {
      await browser.execute('mobile: hideKeyboard');
    } catch {
      // The keyboard may already be dismissed.
    }

    await clickFirstExisting(['~MnemonicImportButton'], 30000);
    await waitForExisting(['~ImportSuccessButton', '~import-success-title'], 30000);
    await clickFirstExisting(['~ImportSuccessButton'], 20000);
  }

  async approveAuthorisationRequest(): Promise<void> {
    await switchToNativeContext();
    await browser.waitUntil(
      async () => {
        const authorizeButton = await $(RING_APPROVE_SELECTORS[0]);
        if ((await authorizeButton.isExisting()) && (await authorizeButton.isDisplayed())) return true;
        await this.advanceFirstRunIfPresent();
        return false;
      },
      {
        timeout: 90000,
        interval: 500,
        timeoutMsg: 'Timed out waiting for the Pubky Ring authorise button',
      },
    );

    await clickFirstExisting(RING_APPROVE_SELECTORS, 20000);

    try {
      await waitForExisting(RING_SUCCESS_SELECTORS, 30000);
      await clickFirstExisting(RING_SUCCESS_SELECTORS, 15000);
    } catch {
      // Success confirmation is optional depending on Ring version/flow.
    }
  }
}

export const pubkyRingPage = new PubkyRingPage();
