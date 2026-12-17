import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normaliseCountry, sellingBlockReason } from '../../src/lib/exit-country';

describe('exit-country', () => {
  it('normalises UK to GB and trims whitespace', () => {
    assert.equal(normaliseCountry(' uk '), 'GB');
    assert.equal(normaliseCountry('ch'), 'CH');
  });

  it('allows Switzerland and Canada and blocks EU, UK, US, and unknown codes', () => {
    assert.equal(sellingBlockReason('CH', 'Shop'), undefined);
    assert.equal(sellingBlockReason('CA', 'Shop'), undefined);
    assert.match(sellingBlockReason('GB', 'Shop') ?? '', /blocks selling/);
    assert.match(sellingBlockReason('US', 'Shop') ?? '', /blocks selling/);
    assert.match(sellingBlockReason('DE', 'Shop') ?? '', /blocks selling/);
    assert.match(sellingBlockReason('XX', 'Shop') ?? '', /did not report a country/);
    assert.match(sellingBlockReason('', 'Shop') ?? '', /did not report a country/);
  });
});
