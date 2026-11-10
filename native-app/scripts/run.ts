import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { root, settings } from '../settings.ts';

// Use a simulator explicitly, never agent-device's pool of all connected devices.
const platform = process.argv[2];
if (platform !== 'ios' && platform !== 'android') throw new Error('Choose ios or android.');
if (platform === 'android') {
  throw new Error('Android is prepared in e2e.config.ts, but its app fixture adapter and shared test IDs still need implementation. No Android test has run.');
}

const appPath = settings.ios.appPath;
if (!existsSync(appPath)) throw new Error(`Simulator app missing: ${appPath}. Run npm run build:ios or set IOS_APP_PATH in .env.local.`);
const plist = (key: string) => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', resolve(appPath, 'Info.plist')], { encoding: 'utf8' }).trim();
if (plist('DTPlatformName') !== 'iphonesimulator') throw new Error('IOS_APP_PATH must be an iOS simulator .app.');
if (plist('CFBundleIdentifier') !== settings.ios.bundleId) throw new Error('Unexpected app bundle ID.');
const executable = plist('CFBundleExecutable');
// Xcode's Debug dylib mode keeps Swift code beside a small launcher binary.
const hasFixtures = [executable, `${executable}.debug.dylib`]
  .map(name => resolve(appPath, name))
  .some(path => existsSync(path) && readFileSync(path).includes(Buffer.from('-uiFixture')));
if (!hasFixtures) throw new Error('The app has no debug fixture marker. Build Debug; this pilot requires fake services.');

type Simulator = { udid: string; name: string; state: string };
const inventory = JSON.parse(execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], { encoding: 'utf8' })) as { devices: Record<string, Simulator[]> };
const matches = Object.values(inventory.devices).flat().filter(d => d.udid === settings.ios.device || d.name === settings.ios.device);
if (matches.length !== 1) throw new Error(`IOS_DEVICE must identify exactly one available simulator. Found ${matches.length} matches for ${settings.ios.device}. See README for creating a dedicated simulator.`);
const simulator = matches[0];
if (settings.mode === 'gateway' && (!settings.agentModel || !process.env.AI_GATEWAY_API_KEY)) {
  throw new Error('Gateway mode requires PILOT_AGENT_MODEL and AI_GATEWAY_API_KEY. Codex mode uses your existing Codex login.');
}
if (settings.mode === 'codex') {
  const auth = spawnSync(process.execPath, [resolve(root, 'node_modules/@openai/codex/bin/codex.js'), 'login', 'status'], { encoding: 'utf8' });
  if (auth.status !== 0) throw new Error('Codex is not signed in. Run codex login, then rerun the AI pilot.');
  if (!/Logged in using ChatGPT/i.test(`${auth.stdout}\n${auth.stderr}`)) {
    throw new Error('This Codex pilot expects a ChatGPT login. Sign in with codex login, or choose a different pilot mode.');
  }
  console.log('AI executor: Codex, using the existing local login.');
}
if (simulator.state === 'Shutdown') execFileSync('xcrun', ['simctl', 'boot', simulator.udid], { stdio: 'inherit' });
execFileSync('xcrun', ['simctl', 'bootstatus', simulator.udid, '-b'], { stdio: 'inherit' });
execFileSync('xcrun', ['simctl', 'install', simulator.udid, appPath], { stdio: 'inherit' });

const output = resolve(root, '.local/runs', new Date().toISOString().replaceAll(':', '-'));
mkdirSync(output, { recursive: true });
const provenancePath = resolve(dirname(appPath), 'pilot-build.json');
writeFileSync(resolve(output, 'pilot-run.json'), JSON.stringify({
  startedAt: new Date().toISOString(),
  mode: settings.mode,
  model: settings.agentModel ?? (settings.mode === 'codex' ? 'Codex default; see report for resolved model' : null),
  simulator,
  appPath,
  build: existsSync(provenancePath) ? JSON.parse(readFileSync(provenancePath, 'utf8')) : { provenance: 'external build; no pilot-build.json supplied' },
}, null, 2) + '\n');
console.log(`Pilot artifacts: ${output}`);
const result = spawnSync(process.execPath, [resolve(root, 'node_modules/e2e/dist/cli/bin.js'), 'run', '--target', platform, ...process.argv.slice(3)], {
  cwd: root,
  env: { ...process.env, PILOT_MODE: settings.mode, IOS_DEVICE: simulator.udid, PILOT_OUTPUT_DIR: output, E2E_TELEMETRY_DISABLED: '1' },
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
