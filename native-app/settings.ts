import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('.', import.meta.url));
if (existsSync(resolve(root, '.env.local'))) process.loadEnvFile(resolve(root, '.env.local'));

const mode = process.env.PILOT_MODE ?? 'codex';
if (mode !== 'codex' && mode !== 'gateway' && mode !== 'locators') {
  throw new Error('PILOT_MODE must be codex, gateway, or locators.');
}

export const settings = {
  ios: {
    appPath: resolve(root, process.env.IOS_APP_PATH ?? '.local/ios-build/Build/Products/Debug-iphonesimulator/Pubky.app'),
    bundleId: 'app.pubky.mobile',
    device: process.env.IOS_DEVICE ?? 'Pubky Native e2e Pilot',
  },
  agentModel: process.env.PILOT_AGENT_MODEL,
  mode,
  useAi: mode !== 'locators',
};
