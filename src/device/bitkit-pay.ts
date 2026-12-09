import { dragOnElement, elementById, getReceiveAddress, getTotalBalance, swipeFullScreen, tap } from '@bitkit/helpers/actions';
import { depositRegtestCoins, mineRegtestBlocks } from '../lib/blocktank';
import { pressAuthorizeUntilDismissed } from './bitkit-auth';

async function displayed(resourceId: string): Promise<boolean> {
  return elementById(resourceId)
    .isDisplayed()
    .catch(() => false);
}

async function clickIfDisplayed(resourceId: string): Promise<boolean> {
  if (!(await displayed(resourceId))) return false;
  await tap(resourceId);
  return true;
}

async function readOnchainBalance(): Promise<number> {
  try {
    const balance = await getTotalBalance();
    if (!Number.isFinite(balance) || balance < 0) return 0;
    return balance;
  } catch {
    // A fresh seed has no balance row yet. That is 0 sats.
    return 0;
  }
}

/**
 * Tops up on-chain savings when the restored buyer cannot cover the listing and a miner fee.
 * A fresh seed is 0 sats, so the deposit runs. The receive address is not logged.
 */
export async function ensureBuyerOnchainBalance(minimumSats: number): Promise<void> {
  let balance = await readOnchainBalance();
  console.log(`J4: buyer on-chain balance is ${balance} sats. The purchase needs ${minimumSats} sats.`);
  if (balance >= minimumSats) return;

  console.log('J4: balance is below the purchase. Depositing with Blocktank regtest and mining 1 block.');
  const address = await getReceiveAddress('bitcoin');
  await swipeFullScreen('down');
  const amount = Math.max(minimumSats, 50_000);
  await depositRegtestCoins(address, amount);
  await mineRegtestBlocks(1);
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    await clickIfDisplayed('ReceivedTransactionButton');
    try {
      balance = await getTotalBalance();
    } catch {
      balance = 0;
    }
    if (balance >= minimumSats) {
      console.log(`J4: buyer on-chain balance is ${balance} sats after the deposit.`);
      return;
    }
    await driver.pause(3_000);
  }
  throw new Error(`Buyer balance stayed below ${minimumSats} sats after a regtest deposit and one mined block.`);
}

/** Swipe to pay, matching the Bitkit paykit journey. Retries the grab when the success sheet does not appear. */
export async function swipeToPay(): Promise<void> {
  await elementById('GRAB').waitForDisplayed({ timeout: 90_000 });
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await driver.pause(500);
    await dragOnElement('GRAB', 'right', 0.95);
    try {
      await elementById('SendSuccess').waitForDisplayed({ timeout: 20_000 });
      if (await displayed('Close')) await tap('Close');
      return;
    } catch {
      console.log(`J4: swipe to pay did not reach SendSuccess (attempt ${attempt}).`);
    }
  }
  throw new Error('Bitkit swipe to pay did not reach SendSuccess.');
}

/**
 * Completes whatever Bitkit showed for the checkout: a pushed payment sheet, or the grab slider.
 * Returns when the payment has left Bitkit's confirmation slider.
 */
export async function completeBitkitPayment(): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (await displayed('GRAB')) {
      await swipeToPay();
      return;
    }
    if (await displayed('ContinueAmount')) {
      await tap('ContinueAmount');
      continue;
    }
    if (await displayed('PubkyAuthAuthorize')) {
      await pressAuthorizeUntilDismissed();
    }
    await driver.pause(1_000);
  }
  throw new Error('Bitkit did not show a payment slider or an Authorize sheet for the checkout.');
}
