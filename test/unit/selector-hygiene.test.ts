import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

/**
 * CI guard enforcing the repo-wide selector hygiene rule:
 * assertions, checks, and waitFor calls must target specific, unique elements —
 * never locator('body'), frame.content()/page.content(), or driver.getPageSource()
 * outside explicit diagnostics-only helpers.
 */
const DIAGNOSTICS_ALLOWLIST = new Set([
  'src/web/diagnostics.ts',
  'src/device/diagnostics.ts',
]);

const FORBIDDEN_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: "locator('body'|'html'|':root')", regex: /\blocator\(\s*['"](?:body|html|:root)['"]\s*\)/ },
  { name: "innerText/textContent('body'|'html')", regex: /\b(?:innerText|textContent)\(\s*['"](?:body|html|:root)['"]\s*\)/ },
  { name: '.content()', regex: /\.\s*content\s*\(\s*\)/ },
  { name: 'getPageSource()', regex: /\bgetPageSource\s*\(\s*\)/ },
];

function collectTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      results.push(full);
    }
  }
  return results;
}

describe('selector hygiene guard', () => {
  it('forbids locator("body"), .content(), and getPageSource() outside diagnostics helpers', () => {
    const root = path.resolve(process.cwd());
    const files = [
      ...collectTsFiles(path.join(root, 'src')),
      ...collectTsFiles(path.join(root, 'test', 'specs')),
    ];
    const violations: string[] = [];

    for (const file of files) {
      const rel = path.relative(root, file).replace(/\\/g, '/');
      if (DIAGNOSTICS_ALLOWLIST.has(rel)) continue;
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, index) => {
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
        for (const rule of FORBIDDEN_PATTERNS) {
          if (rule.regex.test(line)) {
            violations.push(`${rel}:${index + 1} uses forbidden ${rule.name}: ${trimmed}`);
          }
        }
      });
    }

    assert.deepEqual(
      violations,
      [],
      `Whole-page / body / page-source checks found outside diagnostics helpers:\n${violations.join('\n')}`,
    );
  });
});
