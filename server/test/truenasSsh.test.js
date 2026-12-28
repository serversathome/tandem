import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeServers } from '../servers.js';
import { makeTransfer } from '../transfer.js';

function fakeTnClient(calls) {
  return {
    call: async (method, args) => {
      calls.push({ method, args });
      if (method === 'pool.dataset.query') return [];
      if (method === 'keychaincredential.query') {
        if (args[0]?.[1]?.[2] === 'SSH_KEY_PAIR') return [{ id: 10, name: 'tandem' }];
        return [];
      }
      if (method === 'service.query') return [{ id: 1, service: 'ssh', state: 'RUNNING' }];
      if (method === 'auth.generate_token') return 'tok-123';
      if (method === 'keychaincredential.remote_ssh_semiautomatic_setup') {
        return { id: 42, attributes: { host: 'dst', port: 22 } };
      }
      if (method === 'keychaincredential.update') return { id: 42 };
      if (method === 'pool.snapshot.create') return {};
      if (method === 'replication.run_onetime') return { tandem_job_running: false };
      return null;
    },
  };
}

test('TrueNAS server list exposes sshUsername and sshPort without leaking sshPassword', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-tn-ssh-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'servers.json'),
      JSON.stringify([
        {
          id: 'tn1',
          kind: 'tn',
          name: 'nas1',
          url: 'https://10.0.0.10',
          apiKey: '1-secret',
          username: 'truenas_admin',
          sshUsername: 'ops',
          sshPort: 2222,
          sshPassword: 'ssh-secret-password',
        },
        {
          id: 'tn2',
          kind: 'tn',
          name: 'nas2',
          url: 'https://10.0.0.11',
          apiKey: '1-secret2',
          username: 'root',
        },
      ]),
    );
    const srv = makeServers({ dataDir: dir });
    const [tn1, tn2] = srv.list();
    assert.equal(tn1.sshUsername, 'ops');
    assert.equal(tn1.sshPort, 2222);
    assert.equal('sshPassword' in tn1, false);
    assert.equal(tn2.sshUsername, '');
    assert.equal(tn2.sshPort, 22);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TrueNAS transfer uses custom sshUsername, sshPassword, sshPort, and sudo', async () => {
  const srcCalls = [];
  const dstCalls = [];
  const src = { spec: { id: 'tn1', name: 'src', url: 'https://10.0.0.10', username: 'root' }, client: fakeTnClient(srcCalls) };
  const dst = {
    spec: { id: 'tn2', name: 'dst', url: 'https://10.0.0.11', username: 'api_user', sshUsername: 'ops', sshPassword: 'pw', sshPort: 2222 },
    client: fakeTnClient(dstCalls),
  };
  const transfer = makeTransfer({ servers: { pick: (_k, id) => (id === 'tn1' ? src : dst) }, demo: false });

  await transfer.dataset({ from: 'tn1', to: 'tn2', dataset: 'tank/data', target: 'tank/backup', direction: 'push' });

  const setup = srcCalls.find((c) => c.method === 'keychaincredential.remote_ssh_semiautomatic_setup');
  assert.equal(setup.args[0].admin_username, 'ops');
  assert.equal(setup.args[0].username, 'ops');
  assert.equal(setup.args[0].password, 'pw');
  assert.equal(setup.args[0].sudo, true);

  const upd = srcCalls.find((c) => c.method === 'keychaincredential.update');
  assert.deepEqual(upd.args, [42, { attributes: { host: 'dst', port: 2222 } }]);

  const repl = srcCalls.find((c) => c.method === 'replication.run_onetime');
  assert.equal(repl.args[0].sudo, true);
});

test('TrueNAS transfer defaults to root/22 with sudo false and skips port update', async () => {
  const srcCalls = [];
  const dstCalls = [];
  const src = { spec: { id: 'tn1', name: 'src', url: 'https://10.0.0.10', username: 'root' }, client: fakeTnClient(srcCalls) };
  const dst = { spec: { id: 'tn2', name: 'dst', url: 'https://10.0.0.11', username: 'root' }, client: fakeTnClient(dstCalls) };
  const transfer = makeTransfer({ servers: { pick: (_k, id) => (id === 'tn1' ? src : dst) }, demo: false });

  await transfer.dataset({ from: 'tn1', to: 'tn2', dataset: 'tank/data', target: 'tank/backup', direction: 'push' });

  const setup = srcCalls.find((c) => c.method === 'keychaincredential.remote_ssh_semiautomatic_setup');
  assert.equal(setup.args[0].username, 'root');
  assert.equal('password' in setup.args[0], false);
  assert.equal(setup.args[0].sudo, false);

  const upd = srcCalls.find((c) => c.method === 'keychaincredential.update');
  assert.equal(upd, undefined);

  const repl = srcCalls.find((c) => c.method === 'replication.run_onetime');
  assert.equal(repl.args[0].sudo, false);
});
