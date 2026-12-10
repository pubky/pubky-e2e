import fs from 'node:fs';
import path from 'node:path';
import { completeOnboarding, getSeed } from '@bitkit/helpers/actions';
import { readPubkyFromProfileCopy } from '@bitkit/helpers/profile';
import { reinstallApp } from '@bitkit/helpers/setup';
import { authoriseSignupInBitkit } from '../../src/device/bitkit-signup';
import { saveBitkitSetupLogcat } from '../../src/device/bitkit-wallet';
import { requireJ2Env } from '../../src/lib/env';
import { RUN_ID } from '../../src/lib/run';
import { keepAppiumAlive } from '../../src/lib/session';
import { currentRecording } from '../../src/lib/videos';
import { launchStagingBrowser, type StagingBrowser } from '../../src/web/browser';
import { copyProfilePublicKey, createHomePost } from '../../src/web/pages/home';
import { startSignUp } from '../../src/web/pages/landing';
import { chooseBitkit, copySignupGrant, finishOnboarding, submitSmsCode, waitForProfileStep } from '../../src/web/pages/onboarding';

describe('SMS sign-up approved in Bitkit', () => {
  it('signs up on staging with SMS and Bitkit', async () => {
    const env = requireJ2Env();
    const profileName = `e2e-${RUN_ID}`;
    const post = `Hello from E2E ${RUN_ID}`;
    let web: StagingBrowser | undefined;
    let stopKeepAlive: (() => void) | undefined;

    try {
      console.log('signup step 1: reinstall Bitkit and finish wallet onboarding');
      await reinstallApp();
      try {
        await completeOnboarding();
      } catch (error) {
        saveBitkitSetupLogcat();
        throw error;
      }
      if (process.env.SAVE_SEED === '1') {
        const seed = await getSeed();
        const seedFile = path.resolve('artifacts', 'bitkit-seed.txt');
        fs.mkdirSync(path.dirname(seedFile), { recursive: true });
        fs.writeFileSync(seedFile, `${seed}\n`, { mode: 0o600 });
        console.log('signup step 1: seed written to artifacts/bitkit-seed.txt');
      }

      console.log('signup step 2: open staging and start sign-up');
      web = await launchStagingBrowser({
        baseUrl: env.pubkyAppBaseUrl,
        username: env.basicAuthUser,
        password: env.basicAuthPass,
        recordVideoTo: currentRecording(),
      });
      stopKeepAlive = keepAppiumAlive();
      await startSignUp(web.page, env.pubkyAppBaseUrl);

      console.log('signup step 3: submit SMS number and code');
      await submitSmsCode(web.page, env.smsNumber, env.smsCode);

      console.log('signup step 4: choose Bitkit on the install step');
      await chooseBitkit(web.page);

      console.log('signup step 5: copy the signup_grant link');
      const link = await copySignupGrant(web.page);
      stopKeepAlive();
      stopKeepAlive = undefined;

      console.log('signup step 6: approve the grant in Bitkit and save a profile');
      await authoriseSignupInBitkit(link, profileName, web.page);

      console.log('signup step 7: finish pubky-app onboarding through /home');
      stopKeepAlive = keepAppiumAlive();
      await waitForProfileStep(web.page);
      await finishOnboarding(web.page, profileName, `Signed up by pubky-e2e ${RUN_ID}`);
      if (!new URL(web.page.url()).pathname.includes('/home')) {
        throw new Error(`Expected /home after onboarding (path ${new URL(web.page.url()).pathname}).`);
      }

      console.log('signup step 8: post, then compare the pubky with Bitkit');
      await createHomePost(web.page, post);
      const webPubky = await copyProfilePublicKey(web.page);
      stopKeepAlive();
      stopKeepAlive = undefined;
      const bitkitPubky = (await readPubkyFromProfileCopy(webPubky)).trim();
      if (bitkitPubky !== webPubky) {
        throw new Error('Bitkit profile pubky does not match the pubky copied from pubky-app.');
      }
      console.log('signup step 8: pubky matched');
    } finally {
      stopKeepAlive?.();
      if (web) {
        try {
          await web.saveArtefacts(path.resolve('artifacts', 'web'));
        } finally {
          await web.close();
        }
      }
    }
  });
});
