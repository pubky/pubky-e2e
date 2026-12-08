import logger from '@wdio/logger';
import { restoreWallet } from '@bitkit/helpers/actions';

/**
 * Restores the seller (or, later, buyer) wallet. Command logs are silenced for the
 * restore so the mnemonic is not written to the runner log. The words are still
 * visible on the emulator while Bitkit fills the fields.
 */
export async function restoreWalletFromSeed(seed: string): Promise<void> {
  logger.setLevel('webdriver', 'silent');
  logger.setMaskingPatterns(seed);
  try {
    await restoreWallet(seed, { reinstall: true });
  } finally {
    logger.setLevel('webdriver', 'info');
  }
}
