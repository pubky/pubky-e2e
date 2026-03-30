import { env } from '../../config/env';
import { clickFirstExisting, setValueFirstExisting, waitForEnabled, waitForExisting } from '../helpers/ui';
import { openPubkyApp, waitForUrlPart } from '../helpers/apps';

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
    await clickFirstExisting(['[data-testid="button"]']);
  }

  async completeProfileAndCreateFirstPost(): Promise<void> {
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
    await setValueFirstExisting(['#profile-name-input'], env.firstProfileName);
    await setValueFirstExisting(['#profile-bio-input'], env.firstProfileBio);
    await clickFirstExisting(['#profile-finish-btn']);

    await browser.waitUntil(
      async () => {
        const current = await browser.getUrl();
        return current.includes('/home') || current.includes('/feed');
      },
      { timeout: 30_000, interval: 1000 },
    );

    await this.dismissWelcomeModalIfPresent();

    await setValueFirstExisting(['[data-cy="home-post-input"] textarea', '[data-cy="home-post-input"]'], env.firstPostContent);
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
