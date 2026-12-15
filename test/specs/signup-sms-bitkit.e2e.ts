import fs from 'node:fs';
import path from 'node:path';
import { completeOnboarding, getSeed } from '@bitkit/helpers/actions';
import { readPubkyFromProfileCopy } from '@bitkit/helpers/profile';
import { reinstallApp } from '@bitkit/helpers/setup';
import { authoriseSignupInBitkit } from '../../src/device/bitkit-signup';
import { noteActiveWallet, saveBitkitSetupLogcat } from '../../src/device/bitkit-wallet';
import { requireSignupEnv } from '../../src/lib/env';
import { RUN_ID } from '../../src/lib/run';
import { keepAppiumAlive } from '../../src/lib/session';
import { currentRecording, runStep } from '../../src/lib/videos';
import { launchStagingBrowser, type StagingBrowser } from '../../src/web/browser';
import { assertProfileName, copyProfilePublicKey, createHomePost } from '../../src/web/pages/home';
import { startSignUp } from '../../src/web/pages/landing';
import { chooseBitkit, copySignupGrant, finishOnboarding, submitSmsCode, waitForProfileStep } from '../../src/web/pages/onboarding';

describe('SMS sign-up approved in Bitkit', () => {
  it('signs up on staging with SMS and Bitkit', async () => {
    const env = requireSignupEnv();
    const profileName = `e2e-${RUN_ID}`;
    const post = `Hello from E2E ${RUN_ID}`;
    let web: StagingBrowser | undefined;
    let stopKeepAlive: (() => void) | undefined;

    try {
      await runStep('signup: create wallet', async () => {
        await reinstallApp();
        try {
          await completeOnboarding();
          noteActiveWallet('fresh');
        } catch (error) {
          saveBitkitSetupLogcat();
          throw error;
        }
      });
      if (process.env.SAVE_SEED === '1') {
        const seed = await getSeed();
        const seedFile = path.resolve('artifacts', 'bitkit-seed.txt');
        fs.mkdirSync(path.dirname(seedFile), { recursive: true });
        fs.writeFileSync(seedFile, `${seed}\n`, { mode: 0o600 });
        console.log('signup step 1: seed written to artifacts/bitkit-seed.txt');
      }

      web = await launchStagingBrowser({
        baseUrl: env.pubkyAppBaseUrl,
        username: env.basicAuthUser,
        password: env.basicAuthPass,
        recordVideoTo: currentRecording(),
      });
      const link = await runStep('signup: submit SMS', async () => {
        stopKeepAlive = keepAppiumAlive();
        await startSignUp(web!.page, env.pubkyAppBaseUrl);
        await submitSmsCode(web!.page, env.smsNumber, env.smsCode);
        await chooseBitkit(web!.page);
        const grant = await copySignupGrant(web!.page);
        stopKeepAlive?.();
        stopKeepAlive = undefined;
        return grant;
      });
      await runStep('signup: approve in Bitkit', () => authoriseSignupInBitkit(link, profileName, web!.page));
      await runStep('signup: finish profile', async () => {
        stopKeepAlive = keepAppiumAlive();
        await waitForProfileStep(web!.page);
        await finishOnboarding(web!.page, profileName, `Signed up by pubky-e2e ${RUN_ID}`);
        if (!new URL(web!.page.url()).pathname.includes('/home')) {
          throw new Error(`Expected /home after onboarding (path ${new URL(web!.page.url()).pathname}).`);
        }
        await createHomePost(web!.page, post);
        const webPubky = await copyProfilePublicKey(web!.page);
        await assertProfileName(web!.page, profileName);
        stopKeepAlive?.();
        stopKeepAlive = undefined;
        await driver.setClipboard('', 'plaintext').catch(() => undefined);
        const bitkitPubky = (await readPubkyFromProfileCopy(webPubky)).trim();
        if (bitkitPubky !== webPubky) {
          throw new Error('Bitkit profile pubky does not match the pubky copied from pubky-app.');
        }
      });
    } finally {
      stopKeepAlive?.();
      if (web) {
        try {
          await web.saveArtefacts(path.resolve('artifacts', 'web', 'signup-sms-bitkit'));
        } finally {
          await web.close();
        }
      }
    }
  });
});
