/**
 * Blocktank regtest helper. The auth value is never logged.
 * Mining runs before a seller restore, and again after a buyer purchase payment.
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

export type MineResult = {
  count: number;
  status: number;
  body: string;
};

/** Keeps block hashes and drops anything that could carry the basic-auth secret. */
function safeMineBody(body: string): string {
  return body
    .replace(/\b(Basic|Bearer)\s+\S+/gi, '$1 [REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

/**
 * Mines regtest blocks so a mempool receive can confirm.
 * Logs the HTTP status and a scrubbed body. The auth header is not logged.
 */
export async function mineRegtestBlocks(count: number): Promise<MineResult> {
  const response = await fetch(`${BLOCKTANK_URL}/regtest/chain/mine`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ count }),
  });
  const body = safeMineBody(await response.text());
  console.log(`Blocktank mine ${count} block(s): HTTP ${response.status}. Body: ${body || '(empty)'}`);
  if (!response.ok) {
    throw new Error(`Blocktank mine failed (HTTP ${response.status}).`);
  }
  return { count, status: response.status, body };
}
