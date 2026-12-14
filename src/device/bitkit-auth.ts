import type { Page } from 'playwright-core';
import logger from '@wdio/logger';
import {
  confirmInputOnKeyboard,
  elementById,
  enterAddressViaScanPrompt,
  tap,
  typeText,
} from '@bitkit/helpers/actions';
import { clearBitkitLogcat, saveAuthWindowLogcat } from './bitkit-log';
import { noteAuthDuration, noteSyncMarker } from '../lib/videos';

/** Staging can sit on Authorizing for a minute and still succeed. */
const AUTH_TIMEOUT_MS = 180_000;

type AuthWatch = {
  startedAt: number;
  journey: string;
  page?: Page;
  recorded: boolean;
  webWasWaiting: boolean;
};

let pendingJourney = 'pubky';
let pendingPage: Page | undefined;
let authWatch: AuthWatch | undefined;

export type PubkyAuthContext = {
  page?: Page;
  journey?: string;
};

async function authSheetIsShowing(): Promise<boolean> {
  if (await authorizeStillShowing()) return true;
  if (await elementById('PubkySignupHomeserver').isDisplayed().catch(() => false)) return true;
  if (await elementById('PubkyAuthOK').isDisplayed().catch(() => false)) return true;
  return textDisplayed('Authorizing');
}

/**
 * A short swipe inside the approval sheet. A full-screen swipe runs on the
 * wallet home when this is called before the sheet exists, and that scrolls
 * the activity list off screen.
 */
async function swipeInsideAuthSheet(): Promise<void> {
  const rect = await driver.getWindowRect();
  const x = Math.round(rect.width / 2);
  const startY = Math.round(rect.height * 0.62);
  const endY = Math.round(rect.height * 0.46);
  await driver.performActions([
    {
      type: 'pointer',
      id: 'finger1',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x, y: startY },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerMove', duration: 280, x, y: endY },
        { type: 'pointerUp', button: 0 },
      ],
    },
  ]);
  await driver.releaseActions();
}

/** Scrolls the signup sheet until Authorize is visible. Does nothing on the home screen. */
async function revealAuthorizeOnSheet(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await authorizeStillShowing()) return;
    if (!(await authSheetIsShowing())) return;
    await swipeInsideAuthSheet();
    await driver.pause(300);
  }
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
    noteSyncMarker('authorize-visible');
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
      if (!(await authorizeStillShowing())) {
        rememberAuthorizeTap();
        return;
      }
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

function pagePath(page: Page): string {
  try {
    return new URL(page.url()).pathname;
  } catch {
    return '';
  }
}

function webStillWaiting(pathname: string): boolean {
  return pathname.includes('/sign-in') || pathname.includes('/onboarding/scan');
}

/** Home, profile, migration, or the shop means the web has left the auth screen. */
function webShowsSignedIn(pathname: string): boolean {
  if (!pathname || webStillWaiting(pathname)) return false;
  return (
    pathname.includes('/home') ||
    pathname.includes('/onboarding/profile') ||
    pathname.includes('/migration') ||
    pathname.includes('/shop')
  );
}

async function nudgeMigration(page: Page): Promise<void> {
  if (!pagePath(page).includes('/migration')) return;
  const confirm = page.locator('#social-migration-confirm-navigation-continue-btn');
  const summary = page.locator('#social-migration-summary-navigation-continue-btn');
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  else if (await summary.isVisible().catch(() => false)) await summary.click();
}

function rememberAuthorizeTap(): void {
  if (authWatch) return;
  const pathname = pendingPage ? pagePath(pendingPage) : '';
  authWatch = {
    startedAt: Date.now(),
    journey: pendingJourney,
    page: pendingPage,
    recorded: false,
    webWasWaiting: webStillWaiting(pathname),
  };
  clearBitkitLogcat();
}

function commitAuthDuration(elapsedMs: number): void {
  if (!authWatch || authWatch.recorded) return;
  authWatch.recorded = true;
  const journey = authWatch.journey;
  noteAuthDuration(journey, elapsedMs);
  saveAuthWindowLogcat(journey);
  const seconds = Math.ceil(elapsedMs / 1000);
  console.log(`${journey}: pubky auth took ${seconds}s`);
}

/** Records the Authorize-to-signed-in time once the web has left its auth screen. */
export async function noteWebReachedSignedIn(page: Page): Promise<void> {
  if (!authWatch || authWatch.recorded || !authWatch.webWasWaiting) return;
  if (page !== authWatch.page) return;
  await nudgeMigration(page);
  if (!webShowsSignedIn(pagePath(page))) return;
  commitAuthDuration(Date.now() - authWatch.startedAt);
}

/**
 * After Authorize, the sheet either asks for a new profile or shows the
 * confirmation. An existing profile can stay on Authorizing for a minute
 * while staging accepts the approval. The wait polls for up to 180s.
 */
async function waitForApprovalResult(profileName: string): Promise<'new-signup' | 'existing'> {
  const profile = elementById('CreateProfileUsername');
  const ok = elementById('PubkyAuthOK');
  const started = authWatch?.startedAt ?? Date.now();
  const deadline = started + AUTH_TIMEOUT_MS;
  let lastLog = started;
  let kind: 'new-signup' | 'existing' | undefined;
  while (Date.now() < deadline) {
    if (!kind && (await profile.isDisplayed().catch(() => false))) {
      await finishNewProfile(profileName);
      kind = 'new-signup';
    } else if (await ok.isDisplayed().catch(() => false)) {
      await tap('PubkyAuthOK');
      kind = kind ?? 'existing';
    }
    if (authWatch?.page) await noteWebReachedSignedIn(authWatch.page);
    const webDone = Boolean(authWatch?.webWasWaiting && authWatch.recorded);
    const bitkitDone = kind !== undefined;
    if (bitkitDone && (!authWatch?.webWasWaiting || webDone)) {
      if (!authWatch?.recorded) commitAuthDuration(Date.now() - started);
      return kind ?? 'existing';
    }
    if (webDone && !kind) {
      const profileVisible = await profile.isDisplayed().catch(() => false);
      const okVisible = await ok.isDisplayed().catch(() => false);
      const authorizing = await textDisplayed('Authorizing');
      const authorize = await authorizeStillShowing();
      if (!profileVisible && !okVisible && !authorizing && !authorize) {
        const settled = Date.now() + 8_000;
        while (Date.now() < settled) {
          if (await profile.isDisplayed().catch(() => false)) break;
          if (await ok.isDisplayed().catch(() => false)) break;
          await driver.pause(400);
        }
        if (!(await profile.isDisplayed().catch(() => false)) && !(await ok.isDisplayed().catch(() => false))) {
          return 'existing';
        }
      }
    }
    if (await authorizeStillShowing()) {
      await pressAuthorizeUntilDismissed();
      continue;
    }
    if (Date.now() - lastLog >= 15_000) {
      const seconds = Math.round((Date.now() - started) / 1000);
      console.log(`${authWatch?.journey ?? 'pubky'}: auth is still waiting after ${seconds}s.`);
      lastLog = Date.now();
    }
    await driver.pause(500);
  }
  if (authWatch?.page) await noteWebReachedSignedIn(authWatch.page);
  if (!authWatch?.recorded) commitAuthDuration(Date.now() - started);
  if (kind || authWatch?.recorded) return kind ?? 'existing';
  throw new Error(
    'Bitkit stayed on Authorizing after the approval was sent. The relay did not confirm the sign-in within 180s.',
  );
}

/**
 * Approves a pubkyauth link already pasted into the scan prompt.
 * A new signup shows the homeserver card and Create Profile. A sign-in, or a
 * signup for a pubky this wallet already holds, stops at Authorize.
 */
export async function authorisePubkyLink(
  link: string,
  profileName: string,
  context?: PubkyAuthContext,
): Promise<'new-signup' | 'existing'> {
  authWatch = undefined;
  pendingJourney = context?.journey ?? 'pubky';
  pendingPage = context?.page;
  logger.setLevel('webdriver', 'silent');
  logger.setMaskingPatterns(link);
  try {
    await enterAddressViaScanPrompt(link);
  } finally {
    logger.setLevel('webdriver', 'info');
  }
  const sheetDeadline = Date.now() + 15_000;
  while (Date.now() < sheetDeadline) {
    if (await authorizeStillShowing()) break;
    if (await elementById('PubkySignupHomeserver').isDisplayed().catch(() => false)) break;
    await driver.pause(300);
  }
  if (!(await authorizeStillShowing())) {
    await revealAuthorizeOnSheet(8_000);
  }
  await elementById('PubkyAuthAuthorize').waitForDisplayed({ timeout: 30_000 });
  await pressAuthorizeUntilDismissed();
  return waitForApprovalResult(profileName);
}
