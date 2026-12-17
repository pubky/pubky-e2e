import { Pubky, PublicKey, resolvePubky } from '@synonymdev/pubky';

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
  /** Name in profile.json when the homeserver has one. */
  profileName?: string;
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
  let profileName: string | undefined;
  if (onStagingHomeserver) {
    // The SDK transport rejects pubky:// URLs. resolvePubky turns the path into https://_pubky.<key>/storage/...
    // A transport error fails the step. Treating that rejection as a missing profile sent the buyer through SMS sign-up.
    const transport = resolvePubky(`${pubky}/pub/pubky.app/profile.json`);
    let response: Response;
    try {
      response = await client.client.fetch(transport);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      throw new Error(`profile.json lookup failed for ${pubky}: ${message.slice(0, 180)}`);
    }
    if (response.ok) {
      const body: unknown = await response.json().catch(() => undefined);
      if (body && typeof body === 'object' && 'name' in body && typeof body.name === 'string') {
        const trimmed = body.name.trim();
        if (trimmed.length > 0) {
          hasProfile = true;
          profileName = trimmed.slice(0, 80);
        }
      }
    } else {
      console.log(`profile.json for ${pubky} returned HTTP ${response.status}.`);
    }
  }
  return { pubky, homeserver, onStagingHomeserver, hasProfile, profileName };
}
