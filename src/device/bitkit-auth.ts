import {
  confirmInputOnKeyboard,
  elementById,
  enterAddressViaScanPrompt,
  swipeFullScreen,
  tap,
  typeText,
} from '@bitkit/helpers/actions';

async function swipeUntil(testId: string, timeoutMs: number): Promise<boolean> {
  const target = elementById(testId);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await target.isDisplayed().catch(() => false)) return true;
    await swipeFullScreen('up', { upStartYPercent: 0.75, upEndYPercent: 0.35 });
  }
  return target.isDisplayed().catch(() => false);
}

async function authorizeStillShowing(): Promise<boolean> {
  return elementById('PubkyAuthAuthorize')
    .isDisplayed()
    .catch(() => false);
}

/**
 * The signup sheet keeps Authorize in a footer over the navigation bar. A click
 * can be reported as successful while the sheet stays on Authorize, so Create
 * Profile never appears. Wait until the button has settled, tap its upper half,
 * and repeat while the sheet is still there.
 */
async function hideNavigationBar(): Promise<void> {
  try {
    await driver.execute('mobile: shell', {
      command: 'settings',
      args: ['put', 'global', 'policy_control', 'immersive.navigation=*'],
    });
    await driver.execute('mobile: shell', {
      command: 'settings',
      args: ['put', 'secure', 'navigation_mode', '2'],
    });
  } catch {
    // The emulator script also sets gestural immersive navigation before the suite.
  }
}

export async function pressAuthorizeUntilDismissed(): Promise<void> {
  await hideNavigationBar();
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const button = await elementById('PubkyAuthAuthorize');
    await button.waitForDisplayed({ timeout: 20_000 });
    const enabled = await button.getAttribute('enabled');
    if (enabled === 'false') {
      console.log('Bitkit Authorize is visible but not enabled yet.');
      await driver.pause(1_000);
      continue;
    }
    await driver.pause(400);
    const location = await button.getLocation();
    const size = await button.getSize();
    const x = Math.round(location.x + size.width / 2);
    const y = Math.round(location.y + Math.max(12, size.height * 0.35));
    await driver.performActions([
      {
        type: 'pointer',
        id: 'finger1',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x, y },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 120 },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ]);
    await driver.releaseActions();
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      if (!(await authorizeStillShowing())) return;
      await driver.pause(250);
    }
    console.log(
      `Bitkit Authorize was still showing after tap ${attempt}. The button sits on the navigation bar, so the tap is repeated.`,
    );
  }
  throw new Error(
    'Bitkit stayed on the Authorize sheet. The tap reached the button, and the sheet did not move on to Authorizing or Create Profile.',
  );
}

async function textDisplayed(fragment: string): Promise<boolean> {
  const element = driver.$(`android=new UiSelector().textContains("${fragment}")`);
  return element.isDisplayed().catch(() => false);
}

async function sheetStillUp(): Promise<boolean> {
  if (await elementById('PubkyAuthAuthorize').isDisplayed().catch(() => false)) return true;
  if (await elementById('PubkyAuthOK').isDisplayed().catch(() => false)) return true;
  return textDisplayed('Authorizing');
}

/** Leaves an approval sheet that is stuck, so a fresh grant can be scanned. */
export async function dismissPubkySheet(): Promise<void> {
  if (await elementById('NavigationBack').isDisplayed().catch(() => false)) {
    await tap('NavigationBack');
    await driver.pause(800);
  }
  if (!(await sheetStillUp())) return;
  // In-flight approval ignores the sheet's back control. The system back key closes it.
  await driver.back();
  await driver.pause(800);
}

async function finishNewProfile(profileName: string): Promise<void> {
  const username = elementById('CreateProfileUsername');
  await username.waitForDisplayed({ timeout: 30_000 });
  await typeText('CreateProfileUsername', profileName);
  await confirmInputOnKeyboard();
  const save = elementById('CreateProfileSave');
  if (!(await save.isDisplayed().catch(() => false))) {
    try {
      await driver.hideKeyboard();
    } catch {
      // The keyboard is already hidden, or this driver cannot hide it.
    }
  }
  await save.waitForDisplayed({ timeout: 15_000 });
  await tap('CreateProfileSave');
  await elementById('PayContactsContinue').waitForDisplayed({ timeout: 90_000 });
  await tap('PayContactsContinue');
}

/**
 * After Authorize, the sheet either asks for a new profile or shows the
 * confirmation. An existing identity can sit on "Authorizing…" when the relay
 * never answers; that is reported instead of waiting out a profile timeout.
 */
async function waitForApprovalResult(profileName: string): Promise<'new-signup' | 'existing'> {
  const profile = elementById('CreateProfileUsername');
  const ok = elementById('PubkyAuthOK');
  const deadline = Date.now() + 90_000;
  let authorizingSince: number | undefined;
  while (Date.now() < deadline) {
    if (await profile.isDisplayed().catch(() => false)) {
      await finishNewProfile(profileName);
      return 'new-signup';
    }
    if (await ok.isDisplayed().catch(() => false)) {
      await tap('PubkyAuthOK');
      return 'existing';
    }
    if (await authorizeStillShowing()) {
      authorizingSince = undefined;
      await pressAuthorizeUntilDismissed();
      continue;
    }
    if (await textDisplayed('Authorizing')) {
      authorizingSince ??= Date.now();
      if (Date.now() - authorizingSince > 45_000) {
        throw new Error(
          'Bitkit stayed on Authorizing after the approval was sent. The relay did not confirm the sign-in.',
        );
      }
    }
    await driver.pause(500);
  }
  if (await textDisplayed('Authorizing')) {
    throw new Error(
      'Bitkit stayed on Authorizing after the approval was sent. The relay did not confirm the sign-in.',
    );
  }
  throw new Error('Bitkit did not show Create Profile or the approval confirmation after Authorize.');
}

/**
 * Approves a pubkyauth link already pasted into the scan prompt.
 * A new signup shows the homeserver card and Create Profile. A sign-in, or a
 * signup for a pubky this wallet already holds, stops at Authorize.
 */
export async function authorisePubkyLink(link: string, profileName: string): Promise<'new-signup' | 'existing'> {
  await enterAddressViaScanPrompt(link);
  await swipeUntil('PubkySignupHomeserver', 12_000);
  await elementById('PubkyAuthAuthorize').waitForDisplayed({ timeout: 30_000 });
  await pressAuthorizeUntilDismissed();
  return waitForApprovalResult(profileName);
}
