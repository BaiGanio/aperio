// T3.5 - range check on int keys (spec S3.5 decision 2a). v1 accepted RECALL_TOP_K = -5.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REGISTRY } from '../../src/config/registry.js';
import { readConfig, validateSetting, ConfigError } from '../../src/config/read-config.js';

test('every int key has an integer min and max, and its default is inside them', () => {
  for (const e of REGISTRY.filter((x) => x.type === 'int')) {
    assert.ok(Number.isInteger(e.min) && Number.isInteger(e.max), `${e.key}: min / max`);
    assert.ok(e.min <= e.max, `${e.key}: min <= max`);
    const d = Number(e.default);
    assert.ok(d >= e.min && d <= e.max, `${e.key}: default ${d} in ${e.min}-${e.max}`);
  }
});

test('min / max only on int keys', () => {
  for (const e of REGISTRY.filter((x) => x.type !== 'int')) {
    assert.equal(e.min, undefined, e.key);
    assert.equal(e.max, undefined, e.key);
  }
});

test('validateSetting refuses a value out of range, with the range in the message', () => {
  assert.throws(() => validateSetting('RECALL_TOP_K', '-5'), (err) => err instanceof ConfigError && /RECALL_TOP_K/.test(err.message) && /1-10/.test(err.message));
  assert.throws(() => validateSetting('RECALL_TOP_K', '11'), ConfigError);
  assert.throws(() => validateSetting('LLAMACPP_PORT', '99999'), ConfigError);
  assert.equal(validateSetting('RECALL_TOP_K', ' 10 '), '10');
  assert.equal(validateSetting('RECALL_TOP_K', '1'), '1');
});

test('readConfig: an out-of-range value from env or the DB stops boot (ConfigError), as a bad type does', () => {
  assert.throws(() => readConfig({ env: { RECALL_TOP_K: '0' } }), ConfigError);
  assert.throws(() => readConfig({ settings: { CONTEXT_TRIM_AT_PCT: '120' } }), ConfigError);
  assert.equal(readConfig({ env: { RECALL_TOP_K: '10' } }).values.RECALL_TOP_K, 10);
});

test('a stub entry with no range keeps the old rule (type only)', () => {
  const registry = [{ key: 'N', tier: 1, type: 'int', default: '1', help: 'x' }];
  assert.equal(readConfig({ settings: { N: '-99' }, registry }).values.N, -99);
});
