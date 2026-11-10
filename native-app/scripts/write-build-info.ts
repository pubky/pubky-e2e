import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = resolve(process.argv[2]);
const products = resolve(process.argv[3]);
const git = (...args: string[]) => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8' }).trim();
writeFileSync(resolve(products, 'pilot-build.json'), JSON.stringify({
  source,
  revision: git('rev-parse', 'HEAD'),
  dirty: Boolean(git('status', '--porcelain', '--untracked-files=no')),
  configuration: 'Debug',
  architecture: 'arm64',
  fixtureServices: true,
  swiftSolverWorkaround: process.env.PILOT_SWIFT_SOLVER_WORKAROUND === '1',
  xcode: execFileSync('xcodebuild', ['-version'], { encoding: 'utf8' }).trim(),
  builtAt: new Date().toISOString(),
}, null, 2) + '\n');
