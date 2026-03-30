import { env } from '../../config/env';

function isIOS(): boolean {
  const platformName = String(browser.capabilities.platformName || '').toLowerCase();
  return platformName === 'ios';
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

async function getUsernameField(selector: string) {
  const fields = await $$(selector);
  const fieldsLength = await fields.length;
  if (fieldsLength === 0) return null;
  // prefer the second field (username), the first appears to be the browser URL field
  return fieldsLength > 1 ? fields[1] : fields[0];
}

async function setNativeUsernameFieldValue(value: string): Promise<boolean> {
  const selector = '//XCUIElementTypeTextField[1]';
  try {
    const initialField = await getUsernameField(selector);
    if (!initialField) return false;

    await initialField.click();
    // await browser.pause(250);

    // Re-query after focusing because keyboard/prompt transitions can recreate elements.
    const usernameField = await getUsernameField(selector);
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

async function maybeHandleIosSafariBasicAuthPrompt(): Promise<void> {
  const hasCreds = !!env.stagingBasicAuthUsername && !!env.stagingBasicAuthPassword;
  const isStagingTarget = env.pubkyAppBaseUrl.includes('staging');
  if (!isIOS() || !hasCreds || !isStagingTarget) return;

  const passwordSelector = '//XCUIElementTypeSecureTextField[1]';
  const submitButtonSelector = '//XCUIElementTypeButton[@name="Sign In"]';

  const fillAndSubmit = async (): Promise<boolean> => {
    const usernameSet = await setNativeUsernameFieldValue(env.stagingBasicAuthUsername);
    if (!usernameSet) return false;
    const passwordSet = await setNativeFieldValue(passwordSelector, env.stagingBasicAuthPassword);
    if (!passwordSet) return false;
    return clickNativeElement(submitButtonSelector);
  };

  try {
    const contexts = await browser.getContexts();
    const nativeContext = contexts.find((ctx) => contextName(ctx) === 'NATIVE_APP');
    if (nativeContext) {
      await browser.switchContext(nativeContext as never);
    }
  } catch {
    // Continue with current context as a fallback.
  }

  const submitted = await fillAndSubmit();
  if (!submitted) return;

  try {
    const contexts = await browser.getContexts();
    const webviewContext = contexts.find((ctx) => contextName(ctx) !== 'NATIVE_APP');
    if (webviewContext) {
      await browser.switchContext(webviewContext as never);
    }
  } catch {
    // Safe to continue; subsequent browser commands may restore context.
  }
}

export async function openPubkyApp(): Promise<void> {
  await browser.url(env.pubkyAppBaseUrl);
}

export async function openPubkyAppWithBasicAuth(): Promise<void> {
  await openPubkyApp();
  await maybeHandleIosSafariBasicAuthPrompt();
}

export async function maybeCleanupPubkySessionStateAndReload(): Promise<void> {
  // await switchToMobileBrowser();
  // await openPubkyAppWithBasicAuth();

  const currentUrl = await browser.getUrl();
  if (currentUrl.includes('/home')) {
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
  }

  await browser.refresh();
  // await switchToMobileBrowser();
}

export async function switchToPubkyRing(): Promise<void> {
  if (isIOS()) {
    await browser.execute('mobile: activateApp', { bundleId: env.ringAppBundleId });
    return;
  }
  await browser.execute('mobile: activateApp', { appId: env.ringAppBundleId });
}

export async function switchToMobileBrowser(): Promise<void> {
  if (isIOS()) {
    await browser.execute('mobile: activateApp', { bundleId: env.safariBundleId });
    return;
  }
  await browser.execute('mobile: activateApp', { appId: env.safariBundleId });
}

export async function switchToBitkit(): Promise<void> {
  await browser.execute('mobile: activateApp', { appId: env.bitkitAppPackage });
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
