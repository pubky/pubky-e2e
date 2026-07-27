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

const RING_FIRST_RUN_CONTINUE_SELECTORS = [
  '~TermsContinueButton',
  '~OnboardingContinueButton',
  '//XCUIElementTypeButton[@name="Continue"]',
];

const RING_IMPORT_KEY_SELECTORS = [
  '~ImportPubkyButton',
  '~AddPubkyButton',
  '~NewPubkyButton',
  '~RecoveryPhraseButton',
];

const RING_IMPORT_INPUT_SELECTORS = [
  '~RecoveryPhraseInput',
  '//XCUIElementTypeTextField[1]',
  '//XCUIElementTypeTextView[1]',
];
const RING_IMPORT_SUBMIT_SELECTORS = [
  '~ImportPubkyButton',
  '//XCUIElementTypeButton[@name="Import"]',
  '//XCUIElementTypeButton[@name="Continue"]',
];

export class PubkyRingPage {
  async ensureExistingProfileSeedImported(seedPhrase: string): Promise<void> {
    await switchToNativeContext();
    await clickFirstExisting(RING_IMPORT_KEY_SELECTORS, 25000);
    await setValueFirstExisting(RING_IMPORT_INPUT_SELECTORS, seedPhrase, 25000);
    await clickFirstExisting(RING_IMPORT_SUBMIT_SELECTORS, 25000);
  }

  async completeFirstRunIfNeeded(): Promise<void> {
    await switchToNativeContext();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const continueButton = await $(RING_FIRST_RUN_CONTINUE_SELECTORS[0]);
      const onboardingContinue = await $(RING_FIRST_RUN_CONTINUE_SELECTORS[1]);
      const genericContinue = await $(RING_FIRST_RUN_CONTINUE_SELECTORS[2]);
      const authorizeButton = await $(RING_APPROVE_SELECTORS[0]);

      if (await authorizeButton.isExisting()) {
        return;
      }

      if (await continueButton.isExisting()) {
        await continueButton.click();
        continue;
      }
      if (await onboardingContinue.isExisting()) {
        await onboardingContinue.click();
        continue;
      }
      if (await genericContinue.isExisting()) {
        await genericContinue.click();
        continue;
      }

      await browser.pause(500);
    }
  }

  async approveAuthorisationRequest(): Promise<void> {
    await switchToNativeContext();
    await this.completeFirstRunIfNeeded();
    await waitForExisting(RING_APPROVE_SELECTORS, 60000);
    await clickFirstExisting(RING_APPROVE_SELECTORS, 60000);

    try {
      await waitForExisting(RING_SUCCESS_SELECTORS, 15000);
      await clickFirstExisting(RING_SUCCESS_SELECTORS, 15000);
    } catch {
      // Success confirmation is optional depending on Ring version/flow.
    }
  }
}

export const pubkyRingPage = new PubkyRingPage();
