import { env } from '../../config/env';
import {
  captureAuthDeeplink,
  dismissIosSystemDialogs,
  openPubkyApp,
  openRingViaDeeplink,
  waitForUrlPart,
} from '../helpers/apps';
import { clickFirstExisting, setValueFirstExisting, waitForEnabled, waitForExisting } from '../helpers/ui';

export class PubkyAppPage {
  async dismissWelcomeModalIfPresent(): Promise<void> {
    const dismissSelectors = [
      '#welcome-explore-pubky-btn',
      '[data-cy="welcome-modal-close-btn"]',
      '[data-testid="welcome-modal-close-btn"]',
      '//button[contains(., "Explore Pubky")]',
    ];

    try {
      await waitForExisting(['#welcome-explore-pubky-btn', '#welcome-title'], 15000);
    } catch {
      return;
    }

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
      '[data-testid="create-account-button"]',
      '//button[contains(., "Join now")]',
      '//button[contains(., "Create account")]',
      '//button[contains(., "New here")]',
    ];
    await waitForExisting(selectors, 20000);
    await clickFirstExisting(selectors);
    await browser.waitUntil(
      async () => {
        const current = await browser.getUrl();
        return current.includes('/onboarding/human') || current.includes('/onboarding/join');
      },
      { timeout: 60000, interval: 1000, timeoutMsg: 'Expected /onboarding/human or /onboarding/join' },
    );

    if ((await browser.getUrl()).includes('/onboarding/join')) {
      await clickFirstExisting([
        '[data-testid="join-manage-own-keys"]',
        '//button[contains(., "Manage your own keys")]',
      ]);
      await waitForUrlPart('/onboarding/human');
    }

    // Safari may show "Save Password?" after basic auth; dismiss before SMS UI.
    await dismissIosSystemDialogs();
  }

  async goToSignInFromLanding(): Promise<void> {
    await clickFirstExisting([
      '#header-sign-in-btn',
      '[data-cy="header-sign-in-btn"]',
      '[data-testid="header-sign-in-btn"]',
      '#sign-in-btn',
      '//button[contains(., "Sign in")]',
    ]);
    await waitForUrlPart('/sign-in');
  }

  async startSmsSignUpFlow(phoneNumber: string): Promise<void> {
    const receiveSelectors = ['[data-testid="human-sms-card-receive-sms-btn"]'];
    await waitForEnabled(receiveSelectors, 30000);
    await clickFirstExisting(receiveSelectors);
    await setValueFirstExisting(
      ['[data-testid="human-phone-input"]', 'input[type="tel"]', 'input[type="text"]'],
      phoneNumber,
    );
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
        const indexed = await $(`#human-phone-code-input-${i}-input`);
        const input = (await indexed.isExisting()) ? indexed : (await $$('input[maxlength="1"]'))[i];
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
    await waitForEnabled(authorizeSelectors, 90000);

    // Safari under Appium often cannot hand off custom URL schemes.
    // Read the auth deeplink from React state, then open Ring via Appium.
    const capturedDeeplink = await captureAuthDeeplink();
    if (capturedDeeplink) {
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
        '#public-key-navigation-continue-btn',
        '#continue-btn',
        '[data-testid="continue-btn"]',
        '//button[contains(., "Continue")]',
      ]);
      await waitForUrlPart('/onboarding/backup');
    }

    const afterPubkyUrl = await browser.getUrl();
    if (afterPubkyUrl.includes('/onboarding/backup')) {
      await clickFirstExisting([
        '#backup-navigation-continue-btn',
        '#continue-btn',
        '[data-testid="continue-btn"]',
        '//button[contains(., "Continue")]',
      ]);
    }

    await waitForUrlPart('/onboarding/profile');
    await setValueFirstExisting(['#profile-name-input'], profileName);
    await setValueFirstExisting(['#profile-bio-input'], profileBio);
    await waitForEnabled(['[data-testid="create-profile-form"] #profile-finish-btn', '#profile-finish-btn'], 20000);
    await clickFirstExisting(['[data-testid="create-profile-form"] #profile-finish-btn', '#profile-finish-btn']);

    await waitForUrlPart('/onboarding/tags');
    await waitForExisting(['[data-testid="tags-of-interest-form"]'], 20000);
    await waitForEnabled(['[data-testid="tags-of-interest-form"] #profile-finish-btn'], 20000);
    await clickFirstExisting(['[data-testid="tags-of-interest-form"] #profile-finish-btn']);

    await waitForUrlPart('/onboarding/follow');
    await waitForExisting(
      ['[data-testid="suggested-people-grid"]', '[data-testid="suggested-people-empty"]'],
      90000,
    );
    await waitForEnabled(['[data-cy="follow-best-matches-form"] #profile-finish-btn'], 90000);
    await clickFirstExisting(['[data-cy="follow-best-matches-form"] #profile-finish-btn']);

    await browser.waitUntil(
      async () => {
        const current = await browser.getUrl();
        return current.includes('/home') || current.includes('/feed');
      },
      { timeout: 90_000, interval: 1000, timeoutMsg: 'Expected the home feed after onboarding' },
    );

    await this.dismissWelcomeModalIfPresent();

    const postInputSelectors = [
      '[data-cy="home-post-input"] textarea[name="post-input-textarea"]',
      '[data-cy="home-post-input"] textarea',
      'textarea[name="post-input-textarea"]',
    ];
    await waitForExisting(postInputSelectors, 20000);
    await clickFirstExisting(postInputSelectors);
    await waitForEnabled(postInputSelectors, 10000);
    await setValueFirstExisting(postInputSelectors, postContent);
    const postButtonSelectors = [
      '[data-cy="post-input-action-bar-post"]',
      '//button[contains(., "Post")]',
    ];
    await waitForExisting(['[data-testid="post-input-expanded-controls"]', ...postButtonSelectors], 20000);
    await waitForEnabled(postButtonSelectors, 20000);
    await clickFirstExisting(postButtonSelectors);
    await browser.waitUntil(
      async () => {
        const toast = await $('[data-cy="toast"]');
        if (!(await toast.isExisting())) return false;
        const text = await toast.getText();
        return text.includes('Post published') || text.includes('Post created');
      },
      { timeout: 30000, interval: 500, timeoutMsg: 'Expected a post published toast' },
    );
  }

  async openSignIn(): Promise<void> {
    await this.openLandingPage();
    await this.goToSignInFromLanding();
  }

  async tapSignInWithRing(): Promise<void> {
    await this.tapAuthoriseWithRing();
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
