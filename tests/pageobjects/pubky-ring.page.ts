import { clickFirstExisting, setValueFirstExisting } from '../helpers/ui';

const RING_APPROVE_SELECTORS = [
  '//XCUIElementTypeButton[@name="Authorize"]',
  '//XCUIElementTypeButton[@name="Confirm"]',
  '//XCUIElementTypeButton[@name="Approve"]',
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
    await clickFirstExisting(RING_IMPORT_KEY_SELECTORS, 25000);
    await setValueFirstExisting(RING_IMPORT_INPUT_SELECTORS, seedPhrase, 25000);
    await clickFirstExisting(RING_IMPORT_SUBMIT_SELECTORS, 25000);
  }

  async approveAuthorisationRequest(): Promise<void> {
    await clickFirstExisting(RING_APPROVE_SELECTORS, 25000);
  }
}

export const pubkyRingPage = new PubkyRingPage();
