import type { E2EConfig } from 'e2e';
import { mobile } from '@e2e-dev/mobile';
import { gateway } from 'ai';
import { codex } from '@e2e-dev/acp';
import { settings } from './settings.ts';

export default {
  projectId: 'pubky-native-app-pilot',
  tests: 'tests/**/*.e2e.ts',
  targets: [
    {
      name: 'ios',
      engine: mobile({ platform: 'ios', device: settings.ios.device, session: 'pubky-native-pilot-ios' }),
      app: {
        appPath: settings.ios.appPath,
        bundleId: settings.ios.bundleId,
        identity: 'pubky-native-ios-debug-fixtures-v1',
        launchArguments: ['-uiFixture', 'restored'],
      },
    },
    ...(process.env.ANDROID_APP_PATH ? [{
      name: 'android',
      engine: mobile({ platform: 'android' as const, device: process.env.ANDROID_DEVICE ?? 'emulator-5554', session: 'pubky-native-pilot-android' }),
      app: {
        appPath: process.env.ANDROID_APP_PATH,
        bundleId: process.env.ANDROID_BUNDLE_ID,
        identity: 'pubky-native-android-debug-fixtures-v1',
      },
    }] : []),
  ],
  workers: 1,
  retries: 0,
  timeout: settings.useAi ? 600_000 : 180_000,
  launchTimeout: 180_000,
  actionTimeout: 30_000,
  assertionTimeout: 15_000,
  trace: 'on',
  video: 'on',
  output: process.env.PILOT_OUTPUT_DIR ?? '.e2e',
  reporters: ['list', 'junit', 'markdown'],
  cache: { dir: `.e2e/cache-${settings.mode}`, mode: 'read-write' },
  ...(settings.mode === 'codex' ? {
    agents: { default: {
      executor: codex({ ...(settings.agentModel ? { model: settings.agentModel } : {}) }),
      maxSteps: 40,
      maxModelCalls: 20,
    } },
  } : settings.mode === 'gateway' ? {
    agents: { default: { model: gateway(settings.agentModel!), maxSteps: 40, maxModelCalls: 20 } },
  } : {}),
} satisfies E2EConfig;
