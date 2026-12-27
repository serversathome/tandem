import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../smartdigest.js';

const row = (type, hours, passed = true) => ({ type: { string: type }, status: { string: passed ? 'Completed without error' : 'Completed: read failure', passed }, lifetime_hours: hours });
const read = (log) => digest('sda', JSON.stringify({ model_name: 'X', ata_smart_self_test_log: log })).tests;

test('reads the self-test history from the extended log that smartctl -x returns', () => {
  const tests = read({ extended: { revision: 1, table: [row('Extended offline', 42037), row('Short offline', 42030, false)] } });
  assert.deepEqual(tests, [
    { type: 'Extended offline', status: 'Completed without error', passed: true, hours: 42037 },
    { type: 'Short offline', status: 'Completed: read failure', passed: false, hours: 42030 },
  ]);
});
test('falls back to the standard log, also when the extended one is empty', () => {
  assert.equal(read({ standard: { table: [row('Short offline', 5)] } })[0].hours, 5);
  assert.equal(read({ extended: { count: 0 }, standard: { table: [row('Short offline', 6)] } })[0].hours, 6);
});
test('no history is an empty list', () => {
  assert.deepEqual(read({ extended: { count: 0 } }), []);
  assert.deepEqual(read(undefined), []);
});
