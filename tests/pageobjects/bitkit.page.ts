import { env } from '../../config/env';
import { launchFreshBitkit, switchToBitkit, switchToNativeContext } from '../helpers/apps';
import { writeFundingAddress } from '../helpers/locks';
import { nativeId, nativeText, parseDisplayedSats, swipeGrabToConfirm } from '../helpers/native';

function isAndroid(): boolean {
  return String(browser.capabilities.platformName || '').toLowerCase() === 'android';
}

async function tap(id: string, timeout = 30_000): Promise<void> {
  const element = await $(nativeId(id));
  await element.waitForDisplayed({ timeout });
  await element.click();
}

async function tapIfDisplayed(id: string, timeout = 4_000): Promise<boolean> {
  const element = await $(nativeId(id));
  try {
    await element.waitForDisplayed({ timeout });
  } catch {
    return false;
  }
  await element.click();
  return true;
}

async function displayed(id: string): Promise<boolean> {
  const element = await $(nativeId(id));
  return element.isDisplayed().catch(() => false);
}

export class BitkitPage {
  async restoreWallet(mnemonic: string): Promise<void> {
    await launchFreshBitkit();
    await switchToNativeContext();
    await tap('Continue', 90_000);
    await tap('SkipIntro');
    await tap('RestoreWallet');
    await tap('MultipleDevices-button');
    await this.enterRecoveryPhrase(mnemonic);
    await tap('RestoreButton', 60_000);
    await tap('GetStartedButton', 180_000);
    // Upstream Paykit Bitcoin only. The USDT intro is the Arbitrum fork path and is declined.
    await tapIfDisplayed('UsdtIntroDecline', 8_000);
    await $(nativeId('TotalBalance-primary')).waitForDisplayed({ timeout: 90_000 });
  }

  async ensurePubkyProfile(profileName: string): Promise<void> {
    await switchToNativeContext();
    await tap('ProfileButton', 30_000);
    await tapIfDisplayed('ProfileIntro-button', 8_000);
    if (await tapIfDisplayed('PubkyChoiceCreate', 12_000)) {
      const nameField = await $(nativeId('CreateProfileUsername'));
      await nameField.waitForDisplayed({ timeout: 60_000 });
      const existing = (await nameField.getText().catch(() => '')).trim();
      if (!existing) await nameField.setValue(profileName);
      await tap('CreateProfileSave', 90_000);
    }
    // First-time profiles land on Pay Contacts. Continue publishes the Paykit receiver.
    await tapIfDisplayed('PayContactsContinue', 20_000);
    await this.returnToWalletHome();
  }

  /**
   * Prints the on-chain regtest receive address and polls until the savings balance can pay the lock.
   * Sending those coins is the only manual step.
   */
  async waitUntilFunded(minimumSats: number, timeoutMs: number): Promise<void> {
    const address = await this.readRegtestReceiveAddress();
    writeFundingAddress(address);
    const banner = [
      '',
      '========== REGTEST FUNDING ==========',
      `Send at least ${minimumSats} sats on regtest to:`,
      address,
      `Electrum: ${env.regtestElectrumUrl}`,
      `Bitkit backend: ${env.bitkitE2eBackend}`,
      `Also written to artifacts/locks-buyer-receive-address.txt`,
      'The test waits for the on-chain balance, then continues.',
      '=====================================',
      '',
    ].join('\n');
    console.log(banner);

    await this.returnToWalletHome();
    await browser.waitUntil(
      async () => {
        const balance = await this.readOnchainBalanceSats();
        console.log(`Bitkit on-chain balance: ${balance ?? 'unreadable'} sats (need ${minimumSats})`);
        return balance !== null && balance >= minimumSats;
      },
      {
        timeout: timeoutMs,
        interval: 5_000,
        timeoutMsg: `Timed out waiting for ${minimumSats} regtest sats at ${address}. Electrum ${env.regtestElectrumUrl}.`,
      },
    );
  }

  async approvePubkyRequest(): Promise<void> {
    await switchToBitkit();
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      if (await displayed('PubkyAuthUsdtUnavailable')) {
        throw new Error(
          'Bitkit required a USDT address for this approval. This scenario pays with upstream Paykit Bitcoin on regtest.',
        );
      }
      if (await tapIfDisplayed('PubkyAuthWatchOnlyApprove', 1_000)) continue;
      if (await tapIfDisplayed('PubkyAuthAuthorize', 1_000)) continue;
      if (await tapIfDisplayed('PubkyAuthOK', 1_000)) return;
      if (await displayed('TotalBalance-primary')) return;
      await browser.pause(500);
    }
    throw new Error('Timed out approving the Pubky request in Bitkit');
  }

  /** Confirms the payment request Bitkit presents after pubky-app starts the unlock. */
  async payIncomingRequest(): Promise<void> {
    await switchToBitkit();
    if (!(await displayed('PaymentRequestConfirm')) && !(await displayed('GRAB')) && !(await this.hasPaymentRequestPayButton())) {
      await this.returnToWalletHome();
    }
    await browser.waitUntil(
      async () =>
        (await displayed('PaymentRequestConfirm')) ||
        (await displayed('GRAB')) ||
        (await this.hasPaymentRequestPayButton()),
      {
        timeout: 180_000,
        interval: 1_000,
        timeoutMsg:
          'Bitkit did not show a payment request. The Debug build needs Paykit UI enabled, and the wallet should be on the home screen so the request can be presented.',
      },
    );

    await this.tapPaymentRequestPayIfShown();
    if (!(await displayed('GRAB'))) {
      await $(nativeId('GRAB')).waitForDisplayed({ timeout: 60_000 });
    }
    await swipeGrabToConfirm();
    await tap('Close', 90_000);
  }

  private async enterRecoveryPhrase(mnemonic: string): Promise<void> {
    const words = mnemonic.trim().split(/\s+/);
    const first = await $(nativeId('Word-0'));
    await first.waitForDisplayed({ timeout: 30_000 });
    await first.click();
    await first.setValue(mnemonic);
    const restoreButton = await $(nativeId('RestoreButton'));
    await browser.pause(1_000);
    if (await restoreButton.isEnabled().catch(() => false)) return;

    for (let index = 0; index < words.length; index += 1) {
      const field = await $(nativeId(`Word-${index}`));
      await field.waitForDisplayed({ timeout: 10_000 });
      await field.click();
      await field.setValue(words[index]);
    }
  }

  private async readRegtestReceiveAddress(): Promise<string> {
    await switchToNativeContext();
    await tap('Receive', 30_000);
    await tapIfDisplayed('Tab-savings', 8_000);
    let uri = '';
    await browser.waitUntil(
      async () => {
        const codes = await $$(nativeId('QRCode'));
        for (const code of codes) {
          const label =
            (await code.getAttribute('label').catch(() => '')) ||
            (await code.getAttribute('value').catch(() => '')) ||
            (await code.getText().catch(() => ''));
          if (/bcrt1/i.test(label) || /^bitcoin:/i.test(label)) {
            uri = label.trim();
            return true;
          }
        }
        return false;
      },
      { timeout: 60_000, interval: 1_000, timeoutMsg: 'Bitkit did not show a regtest receive QR' },
    );

    const address = uri.replace(/^bitcoin:/i, '').split('?')[0];
    if (!address.toLowerCase().startsWith('bcrt1')) {
      throw new Error(
        `Bitkit receive address "${address}" is not a regtest bech32 address. The build must be on regtest (${env.regtestElectrumUrl}).`,
      );
    }
    return address;
  }

  private async readOnchainBalanceSats(): Promise<number | null> {
    await this.returnToWalletHome();
    const text = await nativeText('ActivitySavings');
    return parseDisplayedSats(text);
  }

  private async returnToWalletHome(): Promise<void> {
    if (await displayed('TotalBalance-primary')) return;
    if (await displayed('NavigationBack')) {
      await tap('NavigationBack', 5_000);
    } else if (!(await displayed('HeaderMenu'))) {
      const size = await browser.getWindowSize();
      const y = Math.round(size.height / 2);
      if (isAndroid()) {
        await browser.execute('mobile: dragGesture', { startX: 8, startY: y, endX: Math.round(size.width * 0.6), endY: y });
      } else {
        await browser.execute('mobile: dragFromToForDuration', {
          fromX: 4,
          fromY: y,
          toX: Math.round(size.width * 0.7),
          toY: y,
          duration: 0.3,
        });
      }
    }
    if (!(await displayed('TotalBalance-primary')) && (await displayed('HeaderMenu'))) {
      await tap('HeaderMenu', 15_000);
      await tap('DrawerWallet', 15_000);
    }
    await $(nativeId('TotalBalance-primary')).waitForDisplayed({ timeout: 30_000 });
  }

  private paymentRequestPaySelector(): string {
    return isAndroid()
      ? 'android=new UiSelector().resourceIdMatches("PaymentRequestPay-.*")'
      : '-ios predicate string:name BEGINSWITH "PaymentRequestPay-"';
  }

  private async hasPaymentRequestPayButton(): Promise<boolean> {
    const buttons = await $$(this.paymentRequestPaySelector());
    return (await buttons.length) > 0 && (await buttons[0].isDisplayed().catch(() => false));
  }

  private async tapPaymentRequestPayIfShown(): Promise<void> {
    if (!(await this.hasPaymentRequestPayButton())) return;
    const buttons = await $$(this.paymentRequestPaySelector());
    await buttons[0].click();
  }
}

export const bitkitPage = new BitkitPage();
