// ESM entry exports the same implementation as CommonJS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Birinchishop, {
  Birinchishop as Named, BirinchishopError, PermissionDeniedError, NetworkError, verifyWebhookSignature, VERSION,
  TEST_HEADER, TEST_KEY_PREFIX, TEST_ID_BASE, POSTBACK_MACROS,
} from '../src/index.mjs';

const require = createRequire(import.meta.url);
const cjs = require('../src/index.cjs');

test('ESM default and named exports', () => {
  assert.equal(Birinchishop, Named);
  assert.equal(Birinchishop, cjs.Birinchishop);
  assert.equal(BirinchishopError, cjs.BirinchishopError);
  assert.equal(typeof verifyWebhookSignature, 'function');
  assert.equal(VERSION, require('../package.json').version);
  assert.equal(PermissionDeniedError, cjs.PermissionDeniedError);
  assert.equal(NetworkError, cjs.NetworkError);
  assert.equal(TEST_HEADER, cjs.TEST_HEADER);
  assert.equal(TEST_KEY_PREFIX, 'bsk_test_');
  assert.equal(TEST_ID_BASE, 2000000000);
  assert.ok(POSTBACK_MACROS.includes('payout_earned'));
  const cjsNames = Object.keys(cjs).filter((k) => k !== 'default').sort();
  return import('../src/index.mjs').then((esm) => assert.deepEqual(Object.keys(esm).filter((k) => k !== 'default').sort(), cjsNames));
});
