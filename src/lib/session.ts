/** Pings Appium so a long Chromium stretch does not hit newCommandTimeout. */
export function keepAppiumAlive(intervalMs = 60_000): () => void {
  const timer = setInterval(() => {
    void driver.getContext().catch(() => undefined);
  }, intervalMs);
  return () => clearInterval(timer);
}
