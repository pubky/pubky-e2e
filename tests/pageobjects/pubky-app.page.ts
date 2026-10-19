import { env } from '../../config/env';
import {
  dismissIosSystemDialogs,
  openAppViaDeeplink,
  openPubkyApp,
  openPubkyPath,
  openRingViaDeeplink,
  switchToMobileBrowser,
  toBitkitAuthUrl,
  waitForUrlPart,
} from '../helpers/apps';
import { bitkitPage } from './bitkit.page';
import { clickFirstExisting, setValueFirstExisting, waitForEnabled, waitForExisting } from '../helpers/ui';

function xpathLiteral(value: string): string {
  if (!value.includes("'")) return `'${value}'`;
  return `concat('${value.replace(/'/g, `', "'", '`)}')`;
}

export class PubkyAppPage {
  async dismissWelcomeModalIfPresent(): Promise<void> {
    const dismissSelectors = [
      '[data-cy="welcome-modal-close-btn"]',
      '[data-testid="welcome-modal-close-btn"]',
      '//button[contains(., "Continue")]',
      '//button[contains(., "Close")]',
      '//button[contains(., "Got it")]',
      '//button[contains(., "Skip")]',
    ];

    for (const selector of dismissSelectors) {
      const button = await $(selector);
      if (await button.isExisting()) {
        await button.waitForDisplayed({ timeout: 5000 });
        await button.click();
        return;
      }
    }
  }

  async openLandingPage(): Promise<void> {
    await openPubkyApp();
    await $('body').waitForDisplayed({ timeout: 20000 });
  }

  async goToHumanOnboardingFromLanding(): Promise<void> {
    const selectors = [
      '#create-account-btn',
      '#header-sign-in-btn',
      '[data-testid="create-account-button"]',
      '//button[contains(., "Create account")]',
      '//button[contains(., "New here")]',
    ];
    await waitForExisting(selectors, 20000);
    await clickFirstExisting(selectors);
    await waitForUrlPart('/onboarding/human');
    // Safari may show "Save Password?" after basic auth; dismiss before SMS UI.
    await dismissIosSystemDialogs();
  }

  async goToSignInFromLanding(): Promise<void> {
    await clickFirstExisting([
      '#sign-in-btn',
      '[data-testid="sign-in-button"]',
      '//button[contains(., "Sign in")]',
    ]);
    await waitForUrlPart('/sign-in');
  }

  async startSmsSignUpFlow(phoneNumber: string): Promise<void> {
    await clickFirstExisting(['[data-testid="human-sms-card-receive-sms-btn"]']);
    await setValueFirstExisting(['input[type="tel"]', 'input[type="text"]'], phoneNumber);
    await clickFirstExisting(['#human-phone-send-code-btn', '[data-testid="human-phone-send-code-btn"]']);

    if (env.stagingSmsBypassCode) {
      const code = env.stagingSmsBypassCode.trim();
      if (code.length !== 6) {
        throw new Error('STAGING_SMS_BYPASS_CODE must be exactly 6 characters');
      }

      await browser.waitUntil(
        async () => {
          const codeInputs = await $$('input[maxlength="1"]');
          return (await codeInputs.length) >= 6;
        },
        { timeout: 15000, interval: 250, timeoutMsg: 'Expected 6 SMS code inputs to be visible' },
      );

      for (let i = 0; i < 6; i += 1) {
        const codeInputs = await $$('input[maxlength="1"]');
        const input = codeInputs[i];
        await input.waitForDisplayed({ timeout: 5000 });
        await input.click();
        await input.clearValue();
        await input.addValue(code.charAt(i));
      }

      await clickFirstExisting(['#human-phone-send-code-btn', '[data-testid="human-phone-send-code-btn"]']);
    }
  }

  async waitUntilScanScreen(): Promise<void> {
    await waitForUrlPart('/onboarding/scan');
  }

  async continueWithPubkyRing(): Promise<void> {
    await browser.waitUntil(
      async () => {
        const current = await browser.getUrl();
        return current.includes('/onboarding/install') || current.includes('/onboarding/scan');
      },
      { timeout: 60000, interval: 1000 },
    );

    const currentUrl = await browser.getUrl();
    if (currentUrl.includes('/onboarding/install')) {
      await clickFirstExisting([
        '#continue-with-pubky-ring-btn',
        '//button[contains(., "Continue with Pubky Ring")]',
        '//button[contains(., "Continue with")]',
      ]);
    }

    await this.waitUntilScanScreen();
  }

  async continueWithBrowserKeys(): Promise<void> {
    await browser.waitUntil(
      async () => {
        const current = await browser.getUrl();
        return current.includes('/onboarding/install') || current.includes('/onboarding/pubky');
      },
      { timeout: 60000, interval: 1000 },
    );

    await clickFirstExisting([
      '#create-keys-in-browser-btn',
      '[data-testid="create-keys-in-browser-btn"]',
      '//button[contains(., "Create keys in browser")]',
      '//a[contains(., "Create keys in browser")]',
    ]);
  }

  async tapAuthoriseWithRing(): Promise<void> {
    const authorizeSelectors = [
      '[data-testid="button"]',
      '//button[contains(., "Authorize with Pubky Ring")]',
      '//button[contains(., "Authorize")]',
    ];
    await waitForEnabled(authorizeSelectors, 60000);

    // Safari under Appium often cannot hand off custom URL schemes.
    // Read the auth deeplink from React state, then open Ring via Appium.
    const capturedDeeplink = await browser.execute(() => {
      const button = document.querySelector('[data-testid="button"]');
      if (!button) return null;

      const fibreKey = Object.keys(button).find(
        (key) => key.startsWith('__reactFiber') || key.startsWith('__reactInternalInstance'),
      );
      if (!fibreKey) return null;

      type Fibre = {
        memoizedState?: { memoizedState?: unknown; next?: Fibre['memoizedState'] } | null;
        return?: Fibre | null;
        child?: Fibre | null;
        sibling?: Fibre | null;
      };

      const visit = (fibre: Fibre | null | undefined, depth: number): string | null => {
        if (!fibre || depth > 80) return null;

        let hook = fibre.memoizedState;
        while (hook) {
          const value = hook.memoizedState;
          if (typeof value === 'string' && /^(pubkyauth|pubkyring):/i.test(value)) {
            return value;
          }
          hook = hook.next ?? null;
        }

        return visit(fibre.child, depth + 1) || visit(fibre.sibling, depth + 1) || visit(fibre.return, depth + 1);
      };

      return visit((button as unknown as Record<string, Fibre>)[fibreKey], 0);
    });

    if (capturedDeeplink && /^(pubkyauth|pubkyring):/i.test(capturedDeeplink)) {
      await openRingViaDeeplink(capturedDeeplink);
      return;
    }

    // Fallback: click the in-page authorize control and hope Safari hands off.
    await clickFirstExisting(authorizeSelectors);
  }

  async completeProfileAndCreateFirstPost(options: {
    profileName: string;
    profileBio: string;
    postContent: string;
  }): Promise<void> {
    const { profileName, profileBio, postContent } = options;

    await browser.waitUntil(
      async () => {
        const current = await browser.getUrl();
        return (
          current.includes('/onboarding/pubky') ||
          current.includes('/onboarding/backup') ||
          current.includes('/onboarding/profile')
        );
      },
      { timeout: 60000, interval: 1000 },
    );

    const currentUrl = await browser.getUrl();
    if (currentUrl.includes('/onboarding/pubky')) {
      await clickFirstExisting([
        '#continue-btn',
        '[data-testid="continue-btn"]',
        '//button[contains(., "Continue")]',
      ]);
      await waitForUrlPart('/onboarding/backup');
    }

    const afterPubkyUrl = await browser.getUrl();
    if (afterPubkyUrl.includes('/onboarding/backup')) {
      await clickFirstExisting([
        '#continue-btn',
        '[data-testid="continue-btn"]',
        '//button[contains(., "Continue")]',
      ]);
    }

    await waitForUrlPart('/onboarding/profile');
    await setValueFirstExisting(['#profile-name-input'], profileName);
    await setValueFirstExisting(['#profile-bio-input'], profileBio);
    await clickFirstExisting(['#profile-finish-btn']);

    await browser.waitUntil(
      async () => {
        const current = await browser.getUrl();
        return current.includes('/home') || current.includes('/feed');
      },
      { timeout: 30_000, interval: 1000 },
    );

    await this.dismissWelcomeModalIfPresent();

    const postInputSelectors = ['[data-cy="home-post-input"] textarea', '[data-cy="home-post-input"]'];
    await waitForExisting(postInputSelectors, 20000);
    await waitForEnabled(postInputSelectors, 10000);
    await setValueFirstExisting(postInputSelectors, postContent);
    const postButtonSelectors = [
      '[data-cy="post-input-action-bar-post"]',
      '//button[contains(., "Post")]',
    ];
    await waitForEnabled(postButtonSelectors, 10000);
    await clickFirstExisting(postButtonSelectors);
    await $('[data-cy="toast"]').waitForDisplayed();
    await $('[data-cy="toast"]/*[contains("Post created")]').waitForDisplayed();
  }

  async openSignIn(): Promise<void> {
    await this.openLandingPage();
    await this.goToSignInFromLanding();
  }

  async tapSignInWithRing(): Promise<void> {
    await clickFirstExisting(['[data-testid="button"]']);
  }

  async assertSignedInFromRing(): Promise<void> {
    await browser.waitUntil(
      async () => {
        const current = await browser.getUrl();
        return current.includes('/home') || current.includes('/feed') || current.includes('/profile');
      },
      { timeout: 90000, interval: 1000, timeoutMsg: 'Expected authenticated route after Ring sign-in' },
    );
  }

  async readLocksRuntimeConfig(): Promise<{ lockServer?: string; paykitServerUrl?: string }> {
    await browser.waitUntil(
      async () =>
        browser.execute(() => {
          const config = (window as Window & { __PUBKY_CONFIG__?: { lockServer?: string } }).__PUBKY_CONFIG__;
          return Boolean(config);
        }),
      { timeout: 30_000, interval: 500, timeoutMsg: 'window.__PUBKY_CONFIG__ was not injected' },
    );
    return browser.execute(() => {
      const config = (window as Window & { __PUBKY_CONFIG__?: { lockServer?: string; paykitServerUrl?: string } })
        .__PUBKY_CONFIG__;
      return { lockServer: config?.lockServer, paykitServerUrl: config?.paykitServerUrl };
    });
  }

  async signInWithBitkit(profile: { name: string; bio: string }): Promise<void> {
    await this.openSignIn();
    await this.handOffVisibleBitkitButton('//button[contains(., "Authorize with Bitkit")]');
    await bitkitPage.approvePubkyRequest();
    await switchToMobileBrowser();
    await this.finishProfileOnboardingIfPresent(profile);
    await this.assertSignedInFromRing();
    await this.dismissWelcomeModalIfPresent();
  }

  async publishLockedPost(options: { secret: string; teaser: string; title: string; priceSats: number }): Promise<string> {
    await setValueFirstExisting(['[data-cy="home-post-input"] textarea'], options.secret);
    await clickFirstExisting(['[data-cy="post-input-action-bar-lock-switch"]']);
    await this.completeLocksSetup();
    await this.setLockPriceSats(options.priceSats);
    await clickFirstExisting(['[data-cy="lock-content-apply"]']);
    await setValueFirstExisting(['[data-cy="lock-title-input"]'], options.title);
    await setValueFirstExisting(
      ['textarea[placeholder="Write a short announcement to tease your content."]'],
      options.teaser,
    );
    await clickFirstExisting(['[data-cy="post-input-action-bar-post"]']);
    await $('[data-cy="toast"]').waitForDisplayed({ timeout: 60_000 });

    const teaserText = await $(`//*[@data-cy="post-text" and contains(., ${xpathLiteral(options.teaser)})]`);
    await teaserText.waitForDisplayed({ timeout: 30_000 });
    await teaserText.click();
    await waitForUrlPart('/post/');
    return browser.getUrl();
  }

  async openPostUrl(postUrl: string): Promise<void> {
    const target = new URL(postUrl);
    await openPubkyPath(`${target.pathname}${target.search}`);
    await $('body').waitForDisplayed({ timeout: 20_000 });
  }

  async payToUnlockWithBitkit(secret: string): Promise<void> {
    await this.authoriseLocksPermissionIfNeeded();
    const unlock = await $('//button[contains(., "Unlock")]');
    await unlock.waitForDisplayed({ timeout: 30_000 });
    await unlock.click();
    await browser.pause(400);
    await $('//*[@role="dialog" and contains(., "Pay to Unlock")]').waitForDisplayed({ timeout: 30_000 });

    const install = await $('[data-cy="pay-to-unlock-retry"]');
    if ((await install.isExisting()) && (await install.getText()).includes('I completed the steps')) {
      throw new Error(
        'pubky-app is showing the Bitkit install steps. The buyer pubky has no Paykit receiver yet. Finish profile and Pay Contacts in Bitkit, then retry.',
      );
    }

    const contactLink = await $('[data-cy="pay-to-unlock-bitkit-link"]');
    if ((await contactLink.isExisting()) && (await contactLink.isDisplayed())) {
      const href = await contactLink.getAttribute('href');
      if (!href) throw new Error('Open in Bitkit link had no href');
      await openAppViaDeeplink(href);
      await browser.pause(2_000);
    }

    await bitkitPage.payIncomingRequest();
    await switchToMobileBrowser();
    const recheck = await $('[data-cy="pay-to-unlock-recheck"]');
    if ((await recheck.isExisting()) && (await recheck.isDisplayed())) await recheck.click();
    const viewContent = await $('[data-cy="pay-to-unlock-view-content"]');
    if ((await viewContent.isExisting()) && (await viewContent.isDisplayed())) await viewContent.click();

    await this.assertTextShown('Unlocked');
    await this.assertTextShown(secret);
  }

  async assertTextShown(text: string): Promise<void> {
    const node = await $(`//*[contains(., ${xpathLiteral(text)})]`);
    await node.waitForDisplayed({
      timeout: 90_000,
      timeoutMsg: `Could not find "${text}" in pubky-app`,
    });
  }

  private async finishProfileOnboardingIfPresent(profile: { name: string; bio: string }): Promise<void> {
    const current = await browser.getUrl();
    if (!current.includes('/onboarding/')) return;

    await browser.waitUntil(
      async () => {
        const url = await browser.getUrl();
        return url.includes('/onboarding/pubky') || url.includes('/onboarding/backup') || url.includes('/onboarding/profile');
      },
      { timeout: 60_000, interval: 1_000 },
    );

    if ((await browser.getUrl()).includes('/onboarding/pubky')) {
      await clickFirstExisting(['#continue-btn', '[data-testid="continue-btn"]', '//button[contains(., "Continue")]']);
    }
    if ((await browser.getUrl()).includes('/onboarding/backup')) {
      await clickFirstExisting(['#continue-btn', '[data-testid="continue-btn"]', '//button[contains(., "Continue")]']);
    }
    await waitForUrlPart('/onboarding/profile');
    await setValueFirstExisting(['#profile-name-input'], profile.name);
    await setValueFirstExisting(['#profile-bio-input'], profile.bio);
    await clickFirstExisting(['#profile-finish-btn']);
  }

  private async completeLocksSetup(): Promise<void> {
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      if (await this.dialogContains('Locks Enabled')) {
        await this.clickEnabledButton('Continue');
        return;
      }
      if (await this.iframeExists('iframe[title="Lock Server authorization"]')) {
        await this.openIframeBitkitLink('iframe[title="Lock Server authorization"]');
        await bitkitPage.approvePubkyRequest();
        await switchToMobileBrowser();
        continue;
      }
      if (await this.iframeExists('iframe[title="Bitkit payout account setup"]')) {
        await this.openIframeBitkitLink('iframe[title="Bitkit payout account setup"]');
        await bitkitPage.approvePubkyRequest();
        await switchToMobileBrowser();
        continue;
      }
      if (await this.dialogContains('Pubky Locks allows you to lock content')) {
        await this.clickEnabledButton('Continue');
        continue;
      }
      if (await this.dialogContains('Something went wrong')) {
        await this.clickEnabledButton('Try again');
        continue;
      }
      if (await $('#lock-amount').isDisplayed().catch(() => false)) return;
      if (await $('[data-cy="lock-title-input"]').isDisplayed().catch(() => false)) return;
      await browser.pause(500);
    }
    throw new Error('Timed out enabling Locks in pubky-app');
  }

  private async authoriseLocksPermissionIfNeeded(): Promise<void> {
    const notice = await $('[data-testid="locks-permission-notice"]');
    if (!(await notice.isExisting())) return;
    await clickFirstExisting(['//button[contains(., "Authorize with Pubky Ring")]']);
    await this.handOffVisibleBitkitButton('//button[contains(., "Continue with Bitkit")]');
    await bitkitPage.approvePubkyRequest();
    await switchToMobileBrowser();
  }

  private async handOffVisibleBitkitButton(buttonSelector: string): Promise<void> {
    await waitForExisting([buttonSelector], 30_000);
    const captured = await this.readPubkyAuthDeeplink();
    const deeplink = captured ? toBitkitAuthUrl(captured) : '';
    if (/^(bitkit|pubkyauth):/i.test(deeplink)) {
      await openAppViaDeeplink(deeplink);
      return;
    }
    await clickFirstExisting([buttonSelector]);
  }

  private async openIframeBitkitLink(frameSelector: string): Promise<void> {
    const frame = await $(frameSelector);
    await frame.waitForExist({ timeout: 30_000 });
    let href = '';
    try {
      await browser.switchFrame(frame);
      href = await browser.execute(() => {
        const button = document.querySelector('a.bitkit-btn');
        if (!(button instanceof HTMLAnchorElement)) return '';
        const iosHref = button.dataset.iosHref ?? '';
        const androidHref = button.dataset.androidHref ?? '';
        if (/Android/i.test(navigator.userAgent) && androidHref) return androidHref;
        if (/iPhone|iPad|iPod/i.test(navigator.userAgent) && iosHref) return iosHref;
        return button.href || iosHref || androidHref;
      });
    } finally {
      await browser.switchFrame(null).catch(() => undefined);
    }
    if (!href) throw new Error(`Bitkit link was missing in ${frameSelector}`);
    await openAppViaDeeplink(href);
  }

  private async readPubkyAuthDeeplink(): Promise<string | null> {
    return browser.execute(() => {
      const button = document.querySelector('[data-testid="button"]') ?? document.querySelector('button');
      if (!button) return null;
      const fibreKey = Object.keys(button).find(
        (key) => key.startsWith('__reactFiber') || key.startsWith('__reactInternalInstance'),
      );
      if (!fibreKey) return null;

      type Fibre = {
        memoizedState?: { memoizedState?: unknown; next?: Fibre['memoizedState'] } | null;
        memoizedProps?: { url?: unknown };
        return?: Fibre | null;
        child?: Fibre | null;
        sibling?: Fibre | null;
      };

      const visit = (fibre: Fibre | null | undefined, depth: number): string | null => {
        if (!fibre || depth > 80) return null;
        const propUrl = fibre.memoizedProps?.url;
        if (typeof propUrl === 'string' && /^pubkyauth:/i.test(propUrl)) return propUrl;
        let hook = fibre.memoizedState;
        while (hook) {
          const value = hook.memoizedState;
          if (typeof value === 'string' && /^(pubkyauth|pubkyring|bitkit):/i.test(value)) return value;
          hook = hook.next ?? null;
        }
        return visit(fibre.child, depth + 1) || visit(fibre.sibling, depth + 1) || visit(fibre.return, depth + 1);
      };

      return visit((button as unknown as Record<string, Fibre>)[fibreKey], 0);
    });
  }

  private async dialogContains(text: string): Promise<boolean> {
    const dialog = await $('[role="dialog"]');
    if (!(await dialog.isExisting())) return false;
    const body = await dialog.getText().catch(() => '');
    return body.includes(text);
  }

  private async iframeExists(selector: string): Promise<boolean> {
    const frame = await $(selector);
    return (await frame.isExisting()) && (await frame.isDisplayed().catch(() => false));
  }

  private async clickEnabledButton(label: string): Promise<void> {
    const buttons = await $$('[role="dialog"] button');
    for (const button of buttons) {
      const text = (await button.getText().catch(() => '')).trim();
      if (text !== label) continue;
      if (!(await button.isDisplayed().catch(() => false))) continue;
      if (!(await button.isEnabled().catch(() => false))) continue;
      await button.click();
      return;
    }
    throw new Error(`No enabled "${label}" button in the open dialog`);
  }

  private async setLockPriceSats(sats: number): Promise<void> {
    await $('#lock-amount').waitForDisplayed({ timeout: 20_000 });
    await browser.execute((amount: number) => {
      const input = document.querySelector('#lock-amount');
      if (!(input instanceof HTMLInputElement)) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, String(amount));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, sats);
    await $('[data-cy="lock-content-apply"]').waitForEnabled({ timeout: 10_000 });
  }
}

export const pubkyAppPage = new PubkyAppPage();
