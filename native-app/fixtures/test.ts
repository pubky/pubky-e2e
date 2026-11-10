import { test as base } from '@e2e-dev/mobile';
import { expect } from 'e2e';
import { settings } from '../settings.ts';
import { launchArguments, type Scenario } from './platform.ts';

interface Pilot {
  start(scenario: Scenario): Promise<void>;
}

export const test = base.extend<{ pilot: Pilot }>({
  pilot: async ({ device, platform, screen }, use) => {
    await use({
      async start(scenario) {
        // Resolve the adapter before installing anything. Unsupported platforms fail.
        const args = launchArguments(platform, scenario);
        await device.installApp(undefined, { reinstall: true });
        const bundleId = platform === 'ios' ? settings.ios.bundleId : process.env.ANDROID_BUNDLE_ID!;
        await device.openApp(bundleId, { relaunch: true, launchArguments: args });
        await expect(screen.getByTestId(scenario === 'onboarding' ? 'signIn.button' : 'home.compose')).toBeVisible();
      },
    });
  },
});

export { expect };
