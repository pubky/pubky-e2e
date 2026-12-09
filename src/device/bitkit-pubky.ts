import { getClipboardPlaintext, tap } from '@bitkit/helpers/actions';
import { describePubky, type PubkyRecord } from '../lib/pubky-record';

/** Copies the active profile's public key. The seed is not involved. */
export async function copyActivePubky(): Promise<string> {
  await tap('HeaderMenu');
  await tap('DrawerProfile');
  await tap('ProfileCopy');
  const copied = (await getClipboardPlaintext()).trim();
  if (!/^pubky[0-9a-z]{52}$/.test(copied) && !/^[0-9a-z]{52}$/.test(copied)) {
    throw new Error('Profile copy was not a pubky public key.');
  }
  return copied.startsWith('pubky') ? copied : `pubky${copied}`;
}

export async function logPubkyRecord(record: PubkyRecord, logPrefix: string): Promise<void> {
  console.log(`${logPrefix}: pubky ${record.pubky}`);
  console.log(`${logPrefix}: PKARR homeserver ${record.homeserver ?? 'none'}`);
  console.log(
    `${logPrefix}: staging homeserver ${record.onStagingHomeserver ? 'matches' : 'does not match'}, profile ${record.hasProfile ? 'present' : 'absent'}`,
  );
}

export { describePubky };
