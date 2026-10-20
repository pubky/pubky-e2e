function isAndroid(): boolean {
  return String(browser.capabilities.platformName || '').toLowerCase() === 'android';
}

/** Accessibility id on iOS, resource id on Android. Bitkit uses the same string on both. */
export function nativeId(id: string): string {
  if (isAndroid()) return `android=new UiSelector().resourceId("${id}")`;
  return `~${id}`;
}

export async function nativeText(id: string): Promise<string> {
  const element = await $(nativeId(id));
  await element.waitForDisplayed({ timeout: 20_000 });
  const chunks = [await element.getText().catch(() => '')];
  for (const attribute of ['label', 'value', 'name', 'content-desc']) {
    const value = await element.getAttribute(attribute).catch(() => '');
    if (value) chunks.push(value);
  }
  return chunks.map((chunk) => chunk.trim()).find((chunk) => chunk.length > 0) ?? '';
}

export function parseDisplayedSats(text: string): number | null {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact || compact.includes('•')) return null;
  if (/[$€£]|USD|EUR|GBP/i.test(compact) && !/sat/i.test(compact)) return null;
  const numeric = compact.replace(/[^\d.]/g, '');
  if (!numeric) return null;
  if (/\d+\.\d{8}/.test(numeric)) return Math.round(Number(numeric) * 100_000_000);
  const digits = numeric.replace(/\./g, '');
  return digits ? Number(digits) : null;
}

/** Drag the Bitkit confirm handle across the screen. The control is the `GRAB` accessibility id. */
export async function swipeGrabToConfirm(): Promise<void> {
  const grab = await $(nativeId('GRAB'));
  await grab.waitForDisplayed({ timeout: 60_000 });
  const location = await grab.getLocation();
  const size = await grab.getSize();
  const windowSize = await browser.getWindowSize();
  const startX = Math.round(location.x + size.width / 2);
  const startY = Math.round(location.y + size.height / 2);
  const endX = Math.round(windowSize.width * 0.92);

  if (isAndroid()) {
    await browser.execute('mobile: dragGesture', {
      startX,
      startY,
      endX,
      endY: startY,
      speed: 800,
    });
    return;
  }

  await browser.execute('mobile: dragFromToForDuration', {
    fromX: startX,
    fromY: startY,
    toX: endX,
    toY: startY,
    duration: 0.8,
  });
}
