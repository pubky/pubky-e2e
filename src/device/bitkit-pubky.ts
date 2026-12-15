import { elementById, getClipboardPlaintext, tap } from '@bitkit/helpers/actions';
import { describePubky, type PubkyRecord } from '../lib/pubky-record';

async function leaveProfile(): Promise<void> {
  if (await elementById('NavigationBack').isDisplayed().catch(() => false)) {
    await tap('NavigationBack');
    return;
  }
  await driver.back();
}

/**
 * Copies the active profile's public key. A fresh wallet has no profile yet.
 * The seed is not involved.
 */
export async function copyActivePubky(): Promise<string | undefined> {
  await tap('HeaderMenu');
  await tap('DrawerProfile');
  const copy = elementById('ProfileCopy');
  const visible = await copy.waitForDisplayed({ timeout: 8_000 }).then(() => true).catch(() => false);
  if (!visible) {
    console.log('buyer purchase: this wallet has no pubky profile to copy.');
    await leaveProfile();
    return undefined;
  }
  await driver.setClipboard('', 'plaintext').catch(() => undefined);
  await tap('ProfileCopy');
  const copied = (await getClipboardPlaintext()).trim();
  if (!/^pubky[0-9a-z]{52}$/.test(copied) && !/^[0-9a-z]{52}$/.test(copied)) {
    throw new Error('Profile copy was not a pubky public key.');
  }
  await leaveProfile();
  return copied.startsWith('pubky') ? copied : `pubky${copied}`;
}

export async function logPubkyRecord(record: PubkyRecord, logPrefix: string): Promise<void> {
  console.log(`${logPrefix}: pubky ${record.pubky}`);
  console.log(`${logPrefix}: PKARR homeserver ${record.homeserver ?? 'none'}`);
  const profile = record.hasProfile
    ? `present${record.profileName ? ` (${record.profileName})` : ''}`
    : 'absent';
  console.log(
    `${logPrefix}: staging homeserver ${record.onStagingHomeserver ? 'matches' : 'does not match'}, profile ${profile}`,
  );
}

export { describePubky };
