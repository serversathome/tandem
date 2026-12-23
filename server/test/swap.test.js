import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHostSmart, parseVmSwap } from '../hostsmart.js';

test('reads each virtual machine\'s share of the host swap', () => {
  const t = 'Welcome banner\nTANDEM_SWAP /sys/fs/cgroup/qemu.slice/102.scope/memory.swap.current 828530688\nTANDEM_SWAP /sys/fs/cgroup/qemu.slice/9001.scope/memory.swap.current 0\nTANDEM_SWAP /sys/fs/cgroup/qemu.slice/103.scope/memory.swap.current \n';
  assert.deepEqual(parseVmSwap(t), { 102: 828530688, 9001: 0 });
  assert.deepEqual(parseVmSwap(''), {});
});
test('without shell access there is no figure, not a zero', async () => {
  assert.equal(await makeHostSmart({ servers: { sshTarget: () => null } }).vmSwap('x'), null);
});
