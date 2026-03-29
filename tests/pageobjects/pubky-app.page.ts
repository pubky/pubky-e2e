import { env } from '../../config/env';
import { clickFirstExisting, setValueFirstExisting } from '../helpers/ui';
import { openPubkyApp, waitForUrlPart } from '../helpers/apps';

export class PubkyAppPage {
  async openLandingPage(): Promise<void> {
    await openPubkyApp();
    await $('body').waitForDisplayed({ timeout: 20000 });
  }

  async goToHumanOnboardingFromLanding(): Promise<void> {
    await clickFirstExisting([
      '#create-account-btn',
      '#header-sign-in-btn',
      '[data-testid="create-account-button"]',
      '//button[contains(., "Create account")]',
      '//button[contains(., "New here")]',
    ]);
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
      const codeInputs = await $$('input[maxlength="1"]');
      const inputCount = await codeInputs.length;
      if (inputCount >= 6) {
        for (let i = 0; i < 6; i += 1) {
          await codeInputs[i].setValue(env.stagingSmsBypassCode.charAt(i));
        }
        await clickFirstExisting(['#human-phone-send-code-btn', '[data-testid="human-phone-send-code-btn"]']);
      }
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
    await waitForUrlPart('/onboarding/profile');
    await setValueFirstExisting(['#profile-name-input'], env.firstProfileName);
    await setValueFirstExisting(['#profile-bio-input'], env.firstProfileBio);
    await clickFirstExisting(['#profile-finish-btn']);

    await browser.waitUntil(
      async () => {
        const current = await browser.getUrl();
        return current.includes('/home') || current.includes('/feed');
      },
      { timeout: 60000, interval: 1000 },
    );

    await clickFirstExisting(['[data-cy="post-input"]', '[data-cy="new-post-input"]']);
    await setValueFirstExisting(
      ['[data-cy="post-input"] textarea', '[data-cy="new-post-input"] textarea', 'textarea'],
      env.firstPostContent,
    );
    await clickFirstExisting(['//button[contains(., "Post")]', '//button[contains(., "Publish")]']);
    await $(`//*[contains(., "${env.firstPostContent}")]`).waitForDisplayed({ timeout: 60000 });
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
