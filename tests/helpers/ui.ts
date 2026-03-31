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
  for (const selector of selectors) {
    const el = await $(selector);
    if (await el.isExisting()) {
      await el.waitForDisplayed({ timeout });
      await el.click();
      await el.clearValue();
      await el.setValue(value);
      // confirm that value has been set
      if ((await el.getValue()) !== value) {
        throw new Error(`Failed to set value "${value}" for selector "${selector}"`);
      }
      return;
    }
  }
  throw new Error(`No input selector matched: ${selectors.join(', ')}`);
}
