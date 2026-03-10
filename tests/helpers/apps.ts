import { env } from '../../config/env';

export async function openPubkyApp(pathname: string): Promise<void> {
  await browser.url(new URL(pathname, env.pubkyAppBaseUrl).toString());
}

function isIOS(): boolean {
  const platformName = String(browser.capabilities.platformName || '').toLowerCase();
  return platformName === 'ios';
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
