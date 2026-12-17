import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { redact, redactDeviceXml, shortPubky } from '../../src/lib/env';

const SAVED_ENV = { ...process.env };

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in SAVED_ENV)) delete process.env[key];
  }
  Object.assign(process.env, SAVED_ENV);
});

describe('redact and redactDeviceXml', () => {
  it('redacts direct env values, derived base64 auth, WireGuard keys, and auth headers', () => {
    process.env.STAGING_BASIC_AUTH_USER = 'stageuser';
    process.env.STAGING_BASIC_AUTH_PASS = 'stagepass123';
    process.env.BLOCKTANK_REGTEST_AUTH = 'btuser:btsecret99';
    process.env.PROTONVPN_WG_CONFIG = [
      '[Interface]',
      'PrivateKey = wgPrivKeySecretValue123456=',
      '[Peer]',
      'PresharedKey = wgPskSecretValue789012=',
      'Endpoint = 198.51.100.42:51820',
    ].join('\n');

    const basicB64 = Buffer.from('stageuser:stagepass123').toString('base64');
    const btB64 = Buffer.from('btuser:btsecret99').toString('base64');
    const sample = [
      `Authorization: Basic ${basicB64}`,
      `bt=${btB64}`,
      'url=pubkyauth://signin?secret=abc123&relay=https://httprelay.staging.pubky.app',
      'Authorization: Bearer supersecrettoken',
      'wgPrivKeySecretValue123456=',
      'wgPskSecretValue789012=',
      '198.51.100.42:51820',
    ].join('\n');

    const out = redact(sample);
    assert.ok(!out.includes(basicB64));
    assert.ok(!out.includes(btB64));
    assert.ok(!out.includes('stagepass123'));
    assert.ok(!out.includes('btsecret99'));
    assert.ok(!out.includes('pubkyauth://signin'));
    assert.ok(!out.includes('supersecrettoken'));
    assert.ok(!out.includes('wgPrivKeySecretValue123456='));
    assert.ok(!out.includes('wgPskSecretValue789012='));
    assert.ok(!out.includes('198.51.100.42:51820'));
  });

  it('masks Word-0..Word-23 seed words in device XML regardless of attribute order', () => {
    const xml = [
      '<hierarchy>',
      '<android.widget.EditText resource-id="Word-0" text="abandon" />',
      '<android.widget.EditText text="ability" resource-id="Word-1" />',
      '<android.widget.TextView resource-id="TotalBalance" text="1500" />',
      '</hierarchy>',
    ].join('');
    const out = redactDeviceXml(xml);
    assert.ok(!out.includes('abandon'));
    assert.ok(!out.includes('ability'));
    assert.ok(out.includes('text="1500"'));
  });

  it('truncates pubkeys to 8-character prefixes via shortPubky', () => {
    assert.equal(shortPubky('pubky6ihdj1drd8o6w5u3qt59n84nu5nue6cbrmdhuowe7nunfrm9dfjo'), '6ihdj1dr…');
    assert.equal(shortPubky('6ihdj1drd8o6w5u3qt59n84nu5nue6cbrmdhuowe7nunfrm9dfjo'), '6ihdj1dr…');
    assert.equal(shortPubky('   '), 'unknown');
  });

  it('redacts PEM private keys and wrapped delivery key / envelope fields', () => {
    const sample = [
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj\n-----END PRIVATE KEY-----',
      '{"wrappedPrivateKey":"secretWrappedBytes","delivery_address_envelope":"ciphertextBlob"}',
    ].join('\n');
    const out = redact(sample);
    assert.ok(!out.includes('MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj'));
    assert.ok(!out.includes('secretWrappedBytes'));
    assert.ok(!out.includes('ciphertextBlob'));
  });
});
