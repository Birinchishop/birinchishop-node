// ESM entry exports the same implementation as CommonJS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Birinchishop, { Birinchishop as Named, BirinchishopError, verifyWebhookSignature, VERSION } from '../src/index.mjs';

const require = createRequire(import.meta.url);
const cjs = require('../src/index.cjs');

test('ESM default and named exports', () => {
  assert.equal(Birinchishop, Named);
  assert.equal(Birinchishop, cjs.Birinchishop);
  assert.equal(BirinchishopError, cjs.BirinchishopError);
  assert.equal(typeof verifyWebhookSignature, 'function');
  assert.equal(VERSION, require('../package.json').version);
});
