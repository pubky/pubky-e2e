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

export async function setValueFirstExisting(selectors: string[], value: string, timeout = 15000): Promise<void> {
  for (const selector of selectors) {
    const el = await $(selector);
    if (await el.isExisting()) {
      await el.waitForDisplayed({ timeout });
      await el.click();
      await el.clearValue();
      await el.setValue(value);
      return;
    }
  }
  throw new Error(`No input selector matched: ${selectors.join(', ')}`);
}
