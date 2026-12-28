import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wrapSudo } from '../ssh.js';
import { cleanPort, cleanUser, makeServers } from '../servers.js';

test('ssh: wrapSudo only wraps non-root users and escapes single quotes', () => {
  const cmd = "echo 'hi' && smartctl -x /dev/sda | tail -1";
  assert.equal(wrapSudo(cmd, 'root'), cmd);
  assert.equal(wrapSudo(cmd, ''), cmd);
  assert.equal(wrapSudo(cmd, undefined), cmd);
  assert.equal(
    wrapSudo(cmd, 'tandem'),
    "sudo -n bash -c 'echo '\\''hi'\\'' && smartctl -x /dev/sda | tail -1'",
  );
});

test('ssh: cleanPort and cleanUser validate inputs and keep 22/root defaults', () => {
  assert.equal(cleanPort(undefined), 22);
  assert.equal(cleanPort(''), 22);
  assert.equal(cleanPort('2222'), 2222);
  assert.equal(cleanPort(99999), 65535);
  assert.equal(cleanPort(-5), 1);

  assert.equal(cleanUser(undefined), 'root');
  assert.equal(cleanUser('   '), 'root');
  assert.equal(cleanUser('admin_1'), 'admin_1');
  assert.throws(() => cleanUser('bad user'), /Bad SSH username/);
  assert.throws(() => cleanUser('root;id'), /Bad SSH username/);
  assert.throws(() => cleanUser('a'.repeat(33)), /Bad SSH username/);
});

test('ssh: sshTarget, sshNode, and shellKey support custom port/username with 22/root defaults', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-ssh-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'servers.json'), JSON.stringify([
    { id: 'legacy', kind: 'pve', name: 'legacy', url: 'https://10.0.0.1:8006', token: 'a', ssh: { key: 'k1', hostHash: 'h1', node: 'n1' } },
    { id: 'custom', kind: 'pve', name: 'custom', url: 'https://10.0.0.2:8006', token: 'b', ssh: { key: 'k2', hostHash: 'h2', port: 2222, username: 'ops', node: 'n2' } },
  ]));

  const servers = makeServers({ dataDir: dir });

  assert.deepEqual(servers.sshTarget('legacy'), { host: '10.0.0.1', port: 22, username: 'root', privateKey: 'k1', hostHash: 'h1', node: 'n1' });
  assert.equal(servers.sshNode('legacy', 'n2', '10.0.0.12').port, 22);
  assert.equal(servers.sshNode('legacy', 'n2', '10.0.0.12').username, 'root');

  assert.deepEqual(servers.sshTarget('custom'), { host: '10.0.0.2', port: 2222, username: 'ops', privateKey: 'k2', hostHash: 'h2', node: 'n2' });
  assert.equal(servers.sshNode('custom', 'n3', '10.0.0.23').port, 2222);
  assert.equal(servers.sshNode('custom', 'n3', '10.0.0.23').username, 'ops');

  const { line } = servers.shellKey('custom');
  assert.match(line, /mkdir -p ~\/\.ssh/);
  assert.doesNotMatch(line, /\/root\/\.ssh/);
});
