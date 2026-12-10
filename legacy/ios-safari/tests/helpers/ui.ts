export async function clickFirstExisting(selectors: string[], timeout = 15000): Promise<void> {
  for (const selector of selectors) {
    const el = await $(selector);
    if (await el.isExisting()) {
      await el.waitForDisplayed({ timeout });
      await el.click();
      return;
    }
  }
  throw new Error(`None of the selectors were found: ${selectors.join(', ')}`);
}

export async function waitForExisting(selectors: string[], timeout = 15000, interval = 250): Promise<void> {
  await browser.waitUntil(
    async () => {
      for (const selector of selectors) {
        const el = await $(selector);
        if (await el.isExisting()) return true;
      }
      return false;
    },
    {
      timeout,
      interval,
      timeoutMsg: `None of the selectors were found: ${selectors.join(', ')}`,
    },
  );
}

export async function waitForEnabled(selectors: string[], timeout = 15000, interval = 250): Promise<void> {
  await browser.waitUntil(
    async () => {
      for (const selector of selectors) {
        const el = await $(selector);
        if ((await el.isExisting()) && (await el.isDisplayed()) && (await el.isEnabled())) return true;
      }
      return false;
    },
    {
      timeout,
      interval,
      timeoutMsg: `None of the selectors became enabled: ${selectors.join(', ')}`,
    },
  );
}

export async function setValueFirstExisting(selectors: string[], value: string, timeout = 15000): Promise<void> {
  await waitForExisting(selectors, timeout);

  let lastError: Error | undefined;
  for (const selector of selectors) {
    const el = await $(selector);
    if (!(await el.isExisting())) continue;

    try {
      await el.waitForDisplayed({ timeout });
      await el.waitForEnabled({ timeout });

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await el.click();
        try {
          await el.clearValue();
        } catch {
          // Some inputs do not support clearValue reliably.
        }
        await el.setValue(value);
        if ((await el.getValue()) === value) return;
        await browser.pause(200);
      }

      lastError = new Error(`Failed to set value "${value}" for selector "${selector}"`);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }

  throw lastError ?? new Error(`No input selector matched: ${selectors.join(', ')}`);
}
