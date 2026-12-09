import { Pubky, PublicKey } from '@synonymdev/pubky';

/**
 * Homeserver resolved from a pubky that already has a profile on staging.
 * Compared with the buyer's PKARR record. Not a secret.
 */
export const STAGING_HOMESERVER_PUBKY = 'pubkyufibwbmed6jeq9k4p583go95wofakh9fwpp4k734trq79pd9u1uy';

export type PubkyRecord = {
  pubky: string;
  homeserver?: string;
  onStagingHomeserver: boolean;
  hasProfile: boolean;
};

function normalisePubky(value: string): string {
  const trimmed = value.trim();
  const body = trimmed.replace(/^pubky/, '');
  if (!/^[0-9a-z]{52}$/.test(body)) {
    throw new Error('The copied value was not a pubky public key.');
  }
  return `pubky${body}`;
}

/** Resolves PKARR and whether staging's homeserver has a profile. The public key is safe to log. */
export async function describePubky(value: string): Promise<PubkyRecord> {
  const pubky = normalisePubky(value);
  const key = PublicKey.from(pubky);
  const client = new Pubky();
  let homeserver: string | undefined;
  try {
    const resolved = await client.getHomeserverOf(key);
    homeserver = resolved ? String(resolved) : undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error';
    console.log(`PKARR resolution failed: ${message.slice(0, 180)}`);
  }
  const onStagingHomeserver = homeserver === STAGING_HOMESERVER_PUBKY;
  let hasProfile = false;
  if (onStagingHomeserver) {
    try {
      const response = await client.client.fetch(`pubky://${key.z32()}/pub/pubky.app/profile.json`);
      hasProfile = response.ok;
    } catch {
      hasProfile = false;
    }
  }
  return { pubky, homeserver, onStagingHomeserver, hasProfile };
}
