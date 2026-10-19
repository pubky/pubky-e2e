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

export async function captureAuthDeeplink(): Promise<string | null> {
  await switchToWebviewContext();
  const captured = await browser.execute(() => {
    const authUrl = /pubkyauth:\/\/|pubkyring:\/\//i;
    const consider = (value: unknown): string | null => {
      if (typeof value === 'string' && authUrl.test(value)) return value;
      return null;
    };

    type Fibre = {
      memoizedState?: { memoizedState?: unknown; next?: Fibre['memoizedState'] } | null;
      memoizedProps?: { url?: unknown } | null;
      child?: Fibre | null;
      sibling?: Fibre | null;
      return?: Fibre | null;
    };

    const stack: Fibre[] = [];
    const seen = new Set<Fibre>();
    const pushElement = (element: Element) => {
      const record = element as unknown as Record<string, Fibre>;
      const fibreKey = Object.keys(record).find(
        (key) => key.startsWith('__reactFiber') || key.startsWith('__reactInternalInstance'),
      );
      if (fibreKey && record[fibreKey]) stack.push(record[fibreKey]);
    };

    const button = document.querySelector('[data-testid="button"]');
    if (button) pushElement(button);
    document.querySelectorAll('button, a').forEach((element) => pushElement(element));

    let steps = 0;
    while (stack.length > 0 && steps < 8000) {
      const fibre = stack.pop();
      steps += 1;
      if (!fibre || seen.has(fibre)) continue;
      seen.add(fibre);

      const propUrl = consider(fibre.memoizedProps?.url);
      if (propUrl) return propUrl;

      let hook = fibre.memoizedState;
      let hookSteps = 0;
      while (hook && hookSteps < 40) {
        hookSteps += 1;
        const found = consider(hook.memoizedState);
        if (found) return found;
        hook = hook.next ?? null;
      }

      if (fibre.return) stack.push(fibre.return);
      if (fibre.child) stack.push(fibre.child);
      if (fibre.sibling) stack.push(fibre.sibling);
    }

    return null;
  });

  return typeof captured === 'string' && /^(pubkyauth|pubkyring):/i.test(captured) ? captured : null;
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
    return;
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

  if (isIOS() && appIdentifier === env.ringAppBundleId) {
    await switchToNativeContext();
  }
  if (isIOS() && appIdentifier === env.safariBundleId) {
    await switchToWebviewContext();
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
