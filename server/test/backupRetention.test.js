import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupRetention } from '../../web/src/format.js';

test('PVE backup retention objects become the same text used by the schedule editor', () => {
  const rules = { 'keep-daily': 7, 'keep-monthly': 12, 'keep-weekly': 4, 'keep-yearly': 2 };
  assert.equal(backupRetention(rules), 'keep-daily=7,keep-monthly=12,keep-weekly=4,keep-yearly=2');
  assert.equal(backupRetention({ 'keep-all': 1 }), 'keep-all=1');
});

test('the same retention rules display consistently across refreshes', () => {
  const first = { 'keep-yearly': 2, 'keep-monthly': 12, 'keep-weekly': 4, 'keep-daily': 7 };
  const next = { 'keep-monthly': 12, 'keep-weekly': 4, 'keep-daily': 7, 'keep-yearly': 2 };
  assert.equal(backupRetention(first), backupRetention(next));
});

test('PVE backup retention preserves strings and leaves storage defaults empty', () => {
  assert.equal(backupRetention('keep-last=3'), 'keep-last=3');
  for (const value of [undefined, null, '', {}]) assert.equal(backupRetention(value), '');
});
