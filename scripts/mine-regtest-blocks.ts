import { mineRegtestBlocks } from '../src/lib/blocktank';

/**
 * Confirms mempool receives before a seller restore.
 * An unconfirmed 1,500 sat listing payment otherwise opens Bitkit's Received Bitcoin sheet.
 * The auth value is not printed.
 */
async function main(): Promise<void> {
  const count = Number(process.argv[2] ?? '2');
  if (!Number.isInteger(count) || count < 1 || count > 6) {
    console.error('Mine count must be an integer from 1 to 6.');
    process.exit(1);
  }
  const result = await mineRegtestBlocks(count);
  console.log(
    `Mined ${result.count} regtest blocks before wallet restore (HTTP ${result.status}).`,
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Blocktank mine failed.';
  console.error(message);
  process.exit(1);
});
