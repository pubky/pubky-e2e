import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { env } from '../../config/env';

const execFileAsync = promisify(execFile);

function isIOS(): boolean {
  const platformName = String(browser.capabilities.platformName || '').toLowerCase();
  return platformName === 'ios';
}

function isAndroid(): boolean {
  const platformName = String(browser.capabilities.platformName || '').toLowerCase();
  return platformName === 'android';
}

export function bitkitAppId(): string {
  return isAndroid() ? env.androidBitkitAppId : env.iosBitkitBundleId;
}

/** Bitkit's local E2E backend always dials electrum on port 60001. */
export function localRegtestElectrumHost(electrumUrl: string): string | null {
  try {
    const parsed = new URL(electrumUrl);
    if (parsed.protocol !== 'tcp:' || parsed.port !== '60001' || !parsed.hostname) return null;
    return parsed.hostname;
  } catch {
    return null;
  }
}

function contextName(context: unknown): string {
  if (typeof context === 'string') return context;
  if (context && typeof context === 'object' && 'id' in context) {
    return String((context as { id: string }).id);
  }
  return '';
}

function isStaleElementError(error: unknown): boolean {
  return String(error).toLowerCase().includes('stale element');
}

async function setNativeFieldValue(selector: string, value: string): Promise<boolean> {
  try {
    const fields = await $$(selector);
    const fieldsLength = await fields.length;
    if (fieldsLength === 0) return false;
    const field = fields[0];
    await field.click();
    try {
      await field.clearValue();
    } catch {
      // Some iOS prompt fields do not support clearValue reliably.
    }
    await field.setValue(value);
    return true;
  } catch {
    return false;
  }
}

async function getBasicAuthUsernameField() {
  // Prefer fields scoped to the auth alert so we never type into Safari's URL bar.
  const scopedSelectors = [
    '//XCUIElementTypeAlert//XCUIElementTypeTextField',
    '//XCUIElementTypeSheet//XCUIElementTypeTextField',
    '//*[contains(@name, "Sign in") or contains(@label, "Sign in")]//XCUIElementTypeTextField',
  ];

  for (const selector of scopedSelectors) {
    const fields = await $$(selector);
    if ((await fields.length) > 0) return fields[0];
  }

  // Fallback: among all text fields, skip Safari's address bar (usually index 0).
  const fields = await $$('//XCUIElementTypeTextField');
  const fieldsLength = await fields.length;
  if (fieldsLength === 0) return null;
  return fieldsLength > 1 ? fields[1] : fields[0];
}

async function setNativeUsernameFieldValue(value: string): Promise<boolean> {
  try {
    const initialUsernameField = await getBasicAuthUsernameField();
    if (!initialUsernameField) return false;

    await initialUsernameField.click();

    // Re-query after focusing because keyboard/prompt transitions can recreate elements.
    const usernameField = await getBasicAuthUsernameField();
    if (!usernameField) return false;

    try {
      await usernameField.clearValue();
    } catch {
      // iOS prompt fields may not support clearValue reliably.
    }
    await usernameField.setValue(value);
    return true;
  } catch {
    return false;
  }
}

async function clickNativeElement(selector: string, attempts = 2): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const elements = await $$(selector);
      if ((await elements.length) === 0) return false;
      await elements[0].click();
      return true;
    } catch (error) {
      console.error('Error clicking native element:', error);
    }
  }
  return false;
}

function stagingUrlWithBasicAuth(): string {
  const baseUrl = env.pubkyAppBaseUrl;
  if (!env.stagingBasicAuthUsername || !env.stagingBasicAuthPassword) return baseUrl;
  if (!baseUrl.includes('staging')) return baseUrl;

  try {
    const url = new URL(baseUrl);
    url.username = env.stagingBasicAuthUsername;
    url.password = env.stagingBasicAuthPassword;
    return url.toString();
  } catch {
    return baseUrl;
  }
}

async function dismissSafariFeatureTips(): Promise<void> {
  if (!isIOS()) return;

  // Fresh sims can show a one-time tip on Appium's initial Safari page.
  await switchToNativeContext();
  try {
    const tips = await $$(
      '//XCUIElementTypeStaticText[contains(@name, "View Bookmarks") or contains(@label, "View Bookmarks")]',
    );
    if ((await tips.length) === 0) return;

    const closeButtons = await $$('//XCUIElementTypeButton[@name="Close"]');
    if ((await closeButtons.length) === 0) return;
    await closeButtons[0].click();
  } catch {
    // Tip may not be present.
  } finally {
    await switchToWebviewContext();
  }
}

async function maybeHandleIosSafariBasicAuthPrompt(): Promise<void> {
  const hasCreds = !!env.stagingBasicAuthUsername && !!env.stagingBasicAuthPassword;
  const isStagingTarget = env.pubkyAppBaseUrl.includes('staging');
  if (!isIOS() || !hasCreds || !isStagingTarget) return;

  const passwordSelector = '//XCUIElementTypeSecureTextField';
  const submitButtonSelector = '//XCUIElementTypeButton[@name="Sign In"]';

  await switchToNativeContext();

  // Only cancel non-auth sheets. Never tap Cancel while Sign In is visible.
  try {
    const signInButtons = await $$(submitButtonSelector);
    if ((await signInButtons.length) === 0) {
      const cancelButtons = await $$('//XCUIElementTypeButton[@name="Cancel"]');
      if ((await cancelButtons.length) > 0) {
        await cancelButtons[0].click();
        await browser.pause(300);
      }
    }
  } catch {
    // Best-effort.
  }

  // Wait briefly for the native Safari auth prompt when it appears.
  try {
    await browser.waitUntil(
      async () => {
        const passwordFields = await $$(passwordSelector);
        const submitButtons = await $$(submitButtonSelector);
        return (await passwordFields.length) > 0 && (await submitButtons.length) > 0;
      },
      { timeout: 5000, interval: 250 },
    );
  } catch {
    await switchToWebviewContext();
    return;
  }

  const usernameSet = await setNativeUsernameFieldValue(env.stagingBasicAuthUsername);
  if (!usernameSet) {
    await switchToWebviewContext();
    return;
  }
  const passwordSet = await setNativeFieldValue(passwordSelector, env.stagingBasicAuthPassword);
  if (!passwordSet) {
    await switchToWebviewContext();
    return;
  }
  await clickNativeElement(submitButtonSelector);
  await browser.pause(500);
  await switchToWebviewContext();
}

export async function switchToNativeContext(): Promise<void> {
  try {
    const contexts = await browser.getContexts();
    const nativeContext = contexts.find((ctx) => contextName(ctx) === 'NATIVE_APP');
    if (nativeContext) {
      await browser.switchContext(nativeContext as never);
    }
  } catch {
    // Continue with current context as a fallback.
  }
}

export async function switchToWebviewContext(): Promise<void> {
  try {
    const contexts = await browser.getContexts();
    const webviewContext = contexts.find((ctx) => contextName(ctx) !== 'NATIVE_APP');
    if (webviewContext) {
      await browser.switchContext(webviewContext as never);
    }
  } catch {
    // Continue with current context as a fallback.
  }
}

export async function dismissIosSystemDialogs(): Promise<void> {
  if (!isIOS()) return;

  await switchToNativeContext();

  for (let attempt = 0; attempt < 5; attempt += 1) {
    let dismissed = false;

    try {
      await browser.execute('mobile: dismissAlert');
      dismissed = true;
    } catch {
      // No alert API target available.
    }

    const dismissSelectors = [
      '//XCUIElementTypeButton[@name="Not Now"]',
      '//XCUIElementTypeButton[@name="Don’t Allow"]',
      '//XCUIElementTypeButton[@name="Don\'t Allow"]',
      '//XCUIElementTypeButton[@name="Later"]',
      // Leftover "Open in Pubky Ring?" prompts use Cancel (basic auth uses Sign In).
      '//XCUIElementTypeButton[@name="Cancel"]',
    ];

    for (const selector of dismissSelectors) {
      try {
        const buttons = await $$(selector);
        if ((await buttons.length) === 0) continue;
        await buttons[0].click();
        dismissed = true;
        break;
      } catch {
        // Best-effort dismissal of system prompts.
      }
    }

    if (!dismissed) break;
    await browser.pause(300);
  }

  await switchToWebviewContext();
}

export async function confirmIosOpenInAppPrompt(): Promise<void> {
  if (!isIOS()) return;

  await switchToNativeContext();

  const openSelectors = [
    '//XCUIElementTypeButton[@name="Open"]',
    '//XCUIElementTypeButton[@name="Allow"]',
  ];

  for (const selector of openSelectors) {
    try {
      const buttons = await $$(selector);
      if ((await buttons.length) === 0) continue;
      await buttons[0].click();
      return;
    } catch {
      // Prompt may not be present.
    }
  }
}

export async function openRingViaDeeplink(deeplink: string): Promise<void> {
  if (!deeplink) {
    throw new Error('Missing Pubky Ring deeplink');
  }

  try {
    await browser.execute('mobile: deepLink', {
      url: deeplink,
      bundleId: env.ringAppBundleId,
    });
  } catch {
    // Fallback for drivers that only accept url.
    await browser.execute('mobile: deepLink', { url: deeplink });
  }
}

export async function waitForRingAppOrConfirmOpenPrompt(timeout = 60000): Promise<void> {
  await browser.waitUntil(
    async () => {
      if (isIOS()) {
        await confirmIosOpenInAppPrompt();
        const appInfo = (await browser.execute('mobile: activeAppInfo')) as { bundleId?: string };
        if (appInfo?.bundleId === env.ringAppBundleId) {
          await switchToNativeContext();
          return true;
        }
      }
      return false;
    },
    {
      timeout,
      interval: 500,
      timeoutMsg: `Timed out waiting for app in foreground: ${env.ringAppBundleId}`,
    },
  );
}

export async function openPubkyApp(): Promise<void> {
  await dismissSafariFeatureTips();
  // Prefer credentials in the URL to avoid flaky native Safari auth prompts.
  await browser.url(stagingUrlWithBasicAuth());
  await maybeHandleIosSafariBasicAuthPrompt();
}

export async function openPubkyPath(pathname: string): Promise<void> {
  const authenticated = new URL(stagingUrlWithBasicAuth());
  const target = new URL(pathname, authenticated.origin);
  target.username = authenticated.username;
  target.password = authenticated.password;
  target.pathname = pathname.startsWith('/') ? pathname : `/${pathname}`;
  await browser.url(target.toString());
  await maybeHandleIosSafariBasicAuthPrompt();
}

export async function openPubkyAppWithBasicAuth(): Promise<void> {
  await openPubkyApp();
  // Dismiss leftover non-auth system prompts only (e.g. Save Password).
  await switchToNativeContext();
  try {
    const notNow = await $$('//XCUIElementTypeButton[@name="Not Now"]');
    if ((await notNow.length) > 0) await notNow[0].click();
  } catch {
    // Best-effort.
  }
  await switchToWebviewContext();
}

export async function maybeCleanupPubkySessionStateAndReload(): Promise<void> {
  await switchToWebviewContext();

  try {
    await browser.execute(() => {
      try {
        window.localStorage.clear();
        window.sessionStorage.clear();
      } catch (error) {
        // Best-effort storage cleanup.
        console.error('Error cleaning browser session state:', error);
      }
      try {
        window.indexedDB.deleteDatabase('franky');
      } catch (error) {
        // Best-effort database cleanup.
        console.error('Error cleaning indexedDB database:', error);
      }
    });
  } catch {
    // Page may not be ready for script execution yet.
  }

  await browser.refresh();
  await switchToWebviewContext();
}

export async function switchToPubkyRing(): Promise<void> {
  if (isIOS()) {
    await browser.execute('mobile: activateApp', { bundleId: env.ringAppBundleId });
    await switchToNativeContext();
  }
}

export async function switchToMobileBrowser(): Promise<void> {
  if (isIOS()) {
    await browser.execute('mobile: activateApp', { bundleId: env.safariBundleId });
    await browser.waitUntil(
      async () => {
        const contexts = await browser.getContexts();
        return contexts.some((context) => contextName(context) !== 'NATIVE_APP');
      },
      { timeout: 20000, interval: 500, timeoutMsg: 'Timed out waiting for the Safari webview' },
    );
    await switchToWebviewContext();
    return;
  }
  if (isAndroid()) {
    await browser.execute('mobile: activateApp', { appId: env.androidBrowserPackage });
    await switchToWebviewContext();
  }
}

async function launchIosBitkitWithRegtestEnv(bundleId: string): Promise<void> {
  if (env.bitkitE2eBackend !== 'local') return;
  const host = localRegtestElectrumHost(env.regtestElectrumUrl);
  if (!host) {
    throw new Error(
      'BITKIT_E2E_BACKEND=local requires REGTEST_ELECTRUM_URL=tcp://<host>:60001. Bitkit always uses port 60001 in that mode.',
    );
  }

  const childEnv = {
    ...process.env,
    SIMCTL_CHILD_E2E: 'true',
    SIMCTL_CHILD_E2E_LOCAL_HOST: host,
  };
  try {
    await execFileAsync('xcrun', ['simctl', 'terminate', 'booted', bundleId], { timeout: 20_000 }).catch(() => undefined);
    await execFileAsync('xcrun', ['simctl', 'launch', 'booted', bundleId], { env: childEnv, timeout: 30_000 });
    console.log(`Launched Bitkit on regtest electrum tcp://${host}:60001 (homegate http://${host}:6288).`);
  } catch (error) {
    console.warn(`Could not launch Bitkit via simctl with regtest env: ${String(error)}`);
  }
}

export async function reinstallBitkit(): Promise<void> {
  const appId = bitkitAppId();
  const appPath = path.resolve(process.cwd(), isAndroid() ? env.androidBitkitAppPath : env.iosBitkitAppPath);
  const target = isAndroid() ? { appId } : { bundleId: appId };
  await browser.execute('mobile: terminateApp', target).catch(() => undefined);
  await browser.execute('mobile: removeApp', target).catch(() => undefined);
  await browser.execute('mobile: installApp', { app: appPath });
}

export async function switchToBitkit(): Promise<void> {
  const bundleId = bitkitAppId();
  if (isIOS()) {
    await browser.execute('mobile: activateApp', { bundleId });
  } else {
    await browser.execute('mobile: activateApp', { appId: bundleId });
  }
  await switchToNativeContext();
}

/** Reinstalls Bitkit and, on iOS local backend, starts it against the regtest electrum host. */
export async function launchFreshBitkit(): Promise<void> {
  await reinstallBitkit();
  if (isIOS()) await launchIosBitkitWithRegtestEnv(bitkitAppId());
  await switchToBitkit();
}

export async function openAppViaDeeplink(deeplink: string, bundleId = bitkitAppId()): Promise<void> {
  if (!deeplink) throw new Error('Missing deeplink');
  try {
    await browser.execute('mobile: deepLink', { url: deeplink, bundleId, package: bundleId });
  } catch {
    await browser.execute('mobile: deepLink', { url: deeplink });
  }
  if (isIOS()) await confirmIosOpenInAppPrompt();
  await switchToNativeContext();
}

/** iOS Bitkit only accepts grant auth on its own scheme. Android opens pubkyauth directly. */
export function toBitkitAuthUrl(pubkyAuthUrl: string): string {
  if (!isIOS()) return pubkyAuthUrl;
  const prefix = 'pubkyauth://signin_grant?';
  if (!pubkyAuthUrl.startsWith(prefix)) return pubkyAuthUrl;
  const query = pubkyAuthUrl.slice(prefix.length);
  return query ? `bitkit://pubky-auth/signin?${query}` : pubkyAuthUrl;
}

export async function waitForAppInForeground(appIdentifier: string, timeout = 30000): Promise<void> {
  await browser.waitUntil(
    async () => {
      if (isIOS()) {
        const appInfo = (await browser.execute('mobile: activeAppInfo')) as { bundleId?: string };
        return appInfo?.bundleId === appIdentifier;
      }
      const currentPackage = await driver.getCurrentPackage();
      return currentPackage === appIdentifier;
    },
    {
      timeout,
      interval: 500,
      timeoutMsg: `Timed out waiting for app in foreground: ${appIdentifier}`,
    },
  );

  if (isIOS() && appIdentifier === env.ringAppBundleId) {
    await switchToNativeContext();
  }
  if (isIOS() && appIdentifier === env.safariBundleId) {
    await switchToWebviewContext();
  }
  if (appIdentifier === bitkitAppId()) {
    await switchToNativeContext();
  }
}

export async function waitForUrlPart(urlPart: string, timeout = 60000): Promise<void> {
  await browser.waitUntil(
    async () => {
      const currentUrl = await browser.getUrl();
      return currentUrl.includes(urlPart);
    },
    {
      timeout,
      interval: 1000,
      timeoutMsg: `Timed out waiting for URL containing "${urlPart}"`,
    },
  );
}
