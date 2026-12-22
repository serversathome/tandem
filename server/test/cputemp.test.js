import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digestCputemp, isVirtual, makeCpuTemp, parseSensors } from '../cputemp.js';

const intel = 'TANDEM_VIRT none\nTANDEM_T coretemp|Package id 0|42000|100000\nTANDEM_T coretemp|Core 0|41000|100000\nTANDEM_T coretemp|Core 1|44000|100000\n';
test('reads the chip reading on Intel and AMD', () => {
  assert.deepEqual(parseSensors(intel), { now: 42, limit: 100 });
  assert.deepEqual(parseSensors('TANDEM_VIRT none\nTANDEM_T k10temp|Tctl|51250|\n'), { now: 51, limit: null });
  assert.deepEqual(parseSensors('TANDEM_VIRT none\nTANDEM_T k10temp|Tctl|77000|\nTANDEM_T k10temp|Tdie|50000|\n'), { now: 50, limit: null });
  assert.deepEqual(parseSensors('TANDEM_VIRT none\nTANDEM_T coretemp|Package id 0|42000|90000\nTANDEM_T coretemp|Package id 1|60000|90000\n'), { now: 60, limit: 90 });
});
test('says nothing for virtual machines, containers and missing sensors', () => {
  assert.equal(parseSensors(intel.replace('none', 'kvm')), null);
  assert.equal(parseSensors(intel.replace('none', 'lxc')), null);
  assert.equal(parseSensors(intel.replace('none', 'unknown')), null);
  assert.equal(parseSensors('TANDEM_VIRT none\n'), null);
  assert.equal(parseSensors('TANDEM_VIRT none\nTANDEM_T coretemp|Package id 0|0|\n'), null);
  assert.equal(isVirtual({ system_manufacturer: 'QEMU', system_product: 'Standard PC (i440FX + PIIX, 1996)' }), true);
  assert.equal(isVirtual({ system_manufacturer: 'VMware, Inc.', system_product: 'VMware20,1' }), true);
  assert.equal(isVirtual({ system_manufacturer: 'Gigabyte Technology Co., Ltd.', system_product: 'Z590 AORUS MASTER' }), false);
  assert.equal(isVirtual({ system_manufacturer: 'Dell Inc.', system_product: 'PowerEdge R730xd' }), false);
  assert.equal(isVirtual({}), false);
});
test('TrueNAS: the hottest core of each minute, not the average', () => {
  const g = { legend: ['time', 'cpu0', 'cpu1', 'cpu'], data: [[60, 30, 40, 35], [61, 31, 45, 38], [120, 33, 32, 32], [121, null, null, null]] };
  assert.deepEqual(digestCputemp(g), { now: 33, limit: null, times: [60000, 120000], values: [45, 33] });
  assert.equal(digestCputemp({ legend: ['time', 'cpu'], data: [[60, 0]] }), null);
  assert.equal(digestCputemp(null), null);
});
test('a TrueNAS that is a virtual machine is never asked for its temperature', async () => {
  const asked = [];
  const client = { call: async (m) => { asked.push(m); return { system_manufacturer: 'QEMU' }; } };
  const t = makeCpuTemp({ servers: { pick: () => ({ client }), sshTarget: () => null } });
  assert.equal(await t('a', 'tn'), null);
  assert.deepEqual(asked, ['system.info']);
  assert.equal(await t('b', 'pve'), null); // no shell access
});
