import { env } from '../../config/env';
import { dismissIosSystemDialogs, openPubkyApp, openRingViaDeeplink, waitForUrlPart } from '../helpers/apps';
import { clickFirstExisting, setValueFirstExisting, waitForEnabled, waitForExisting } from '../helpers/ui';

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
}

export const pubkyAppPage = new PubkyAppPage();
