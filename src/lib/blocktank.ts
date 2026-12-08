/**
 * Blocktank regtest helper for a later buyer journey.
 * J3 does not call it. The auth value is never logged.
 */

const BLOCKTANK_URL = process.env.BLOCKTANK_URL ?? 'https://api.stag0.blocktank.to/blocktank/api/v2';

export function blocktankAuthConfigured(): boolean {
  return (process.env.BLOCKTANK_REGTEST_AUTH ?? '').trim().length > 0;
}

function headers(): Record<string, string> {
  const auth = (process.env.BLOCKTANK_REGTEST_AUTH ?? '').trim();
  if (!auth) {
    throw new Error('BLOCKTANK_REGTEST_AUTH is not set. No value is printed.');
  }
  return {
    'Content-Type': 'application/json',
    Authorization: `Basic ${Buffer.from(auth).toString('base64')}`,
  };
}

/** Sends regtest coins to an address. Returns the txid. */
export async function depositRegtestCoins(address: string, amountSat?: number): Promise<string> {
  const body: { address: string; amountSat?: number } = { address };
  if (amountSat !== undefined) body.amountSat = amountSat;
  const response = await fetch(`${BLOCKTANK_URL}/regtest/chain/deposit`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Blocktank deposit failed (HTTP ${response.status}).`);
  }
  return (await response.text()).trim();
}

/** Mines regtest blocks so a deposit can confirm. */
export async function mineRegtestBlocks(count: number): Promise<void> {
  const response = await fetch(`${BLOCKTANK_URL}/regtest/chain/mine`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ count }),
  });
  if (!response.ok) {
    throw new Error(`Blocktank mine failed (HTTP ${response.status}).`);
  }
}
