import { RUN_ID } from './run';

export const BUYER_MINIMUM_SATS = 20_000;
export const WALLET_RESTORE_WARN_MS = 150_000;
export const EXPECTED_BUYER_PUBKY =
  process.env.BUYER_EXPECTED_PUBKY?.trim() || 'pubky6ihdj1drd8o6w5u3qt59n84nu5nue6cbrmdhuowe7nunfrm9dfjo';

export function normalisePubky(pubky: string): string {
  const trimmed = pubky.trim();
  return trimmed.startsWith('pubky') ? trimmed : `pubky${trimmed}`;
}

/**
 * Produces a unique listing title scoped to the current run and listing kind so
 * digital and physical specs running in the same CI job never collide on /orders.
 */
export function buildListingTitle(kind: 'digital' | 'physical', runId?: string): string {
  const run = (runId ?? process.env.GITHUB_RUN_ID ?? RUN_ID).trim() || RUN_ID;
  if (kind === 'digital') return `e2e-${run}-shop`;
  return `Heinz Baked Beans Print e2e-${run}-physical`;
}
