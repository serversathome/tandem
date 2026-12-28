// Shell access from start to end, against a small SSH server made here. Commands really run,
// in a throwaway home folder, with stand-ins for `id` and `sudo`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ssh2 from 'ssh2';
import { makeServers } from '../servers.js';
import { sshExec, sshShell } from '../ssh.js';

const OTHER = 'ssh-ed25519 AAAAOTHER someone@else';

async function host(t, { user, sudo }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-host-'));
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
  fs.mkdirSync(bin);
  // like Proxmox: the key list is a link to a file shared by the cluster
  const shared = path.join(dir, 'shared_keys');
  const keys = path.join(home, '.ssh', 'authorized_keys');
  fs.writeFileSync(shared, `${OTHER}\n`);
  fs.symlinkSync(shared, keys);
  const script = (name, text) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  script('id', user === 'root' ? 'echo 0' : 'echo "${FAKE_UID:-1000}"');
  script('hostname', 'echo node1');
  if (sudo === 'yes') script('sudo', 'shift; export FAKE_UID=0; [ "$1" = -i ] && exec sh; exec "$@"');
  if (sudo === 'asks') script('sudo', 'echo "sudo: a password is required" >&2; exit 1');
  if (sudo === 'missing') script('sudo', 'echo "bash: line 1: sudo: command not found" >&2; exit 127');

  const run = (cmd, stream) => {
    const p = spawn('bash', ['-c', cmd], { env: { HOME: home, PATH: `${bin}:${process.env.PATH}` } });
    p.stdout.on('data', (d) => stream.write(d));
    p.stderr.on('data', (d) => stream.stderr.write(d));
    stream.on('data', (d) => p.stdin.write(d));
    p.stdin.on('error', () => {});
    p.on('close', (code) => { stream.exit(code || 0); stream.end(); });
  };
  const server = new ssh2.Server({ hostKeys: [ssh2.utils.generateKeyPairSync('ed25519').private] }, (c) => {
    c.on('error', () => {});
    c.on('authentication', (ctx) => {
      if (ctx.username !== user) return ctx.reject();
      if (ctx.method === 'password' && ctx.password === 'pw') return ctx.accept();
      if (ctx.method === 'publickey' && fs.readFileSync(keys, 'utf8').includes(ctx.key.data.toString('base64'))) return ctx.accept();
      return ctx.reject(['password', 'publickey']);
    });
    c.on('ready', () => c.on('session', (accept) => {
      const s = accept();
      s.on('pty', (ok) => ok && ok());
      s.on('exec', (ok, _no, info) => run(info.command, ok()));
      s.on('shell', (ok) => run('sh', ok()));
    }));
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const data = path.join(dir, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'servers.json'), JSON.stringify([{ id: 'p1', kind: 'pve', name: 'pve', url: 'https://127.0.0.1:1', token: 'a' }]));
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { servers: makeServers({ dataDir: data }), port: server.address().port, shared, keys };
}

for (const [user, sudo] of [['root', 'missing'], ['ops', 'yes']]) {
  test(`shell access as ${user}: set up, used and removed, without replacing the linked key file`, async (t) => {
    const h = await host(t, { user, sudo });
    await h.servers.enableShell('p1', 'pw', h.port, user);
    await h.servers.enableShell('p1', 'pw', h.port, user); // again: the old key goes, one stays
    const lines = fs.readFileSync(h.shared, 'utf8').trim().split('\n');
    assert.equal(lines[0], OTHER);
    assert.equal(lines.length, 2);
    assert.match(lines[1], / tandem-p1$/);
    assert.ok(fs.lstatSync(h.keys).isSymbolicLink());

    const target = h.servers.sshTarget('p1');
    assert.equal(target.node, 'node1');
    assert.equal((await sshExec(target, 'id -u', { sudo: true })).out.trim(), '0');

    // the terminal, where library scripts run, must be root too
    const seen = await new Promise((resolve, reject) => {
      let out = '';
      sshShell(target, { onData: (d) => { out += d; }, onEnd: () => resolve(out) }).then((sh) => sh.write('echo "uid=$(id -u)"; exit\n'), reject);
    });
    assert.match(seen, /uid=0/);

    await h.servers.disableShell('p1');
    assert.equal(fs.readFileSync(h.shared, 'utf8'), `${OTHER}\n`);
    assert.ok(fs.lstatSync(h.keys).isSymbolicLink());
  });
}

for (const [sudo, says] of [['asks', /cannot use sudo without a password/], ['missing', /sudo is not installed/]]) {
  test(`shell access is refused, and no key left behind, when sudo ${sudo === 'asks' ? 'asks for a password' : 'is missing'}`, async (t) => {
    const h = await host(t, { user: 'ops', sudo });
    await assert.rejects(h.servers.enableShell('p1', 'pw', h.port, 'ops'), says);
    assert.equal(fs.readFileSync(h.shared, 'utf8'), `${OTHER}\n`);
    assert.equal(h.servers.sshTarget('p1'), null);
  });
}

test('the pasted line works for another user, and is checked for root rights', async (t) => {
  const h = await host(t, { user: 'ops', sudo: 'yes' });
  const { line } = h.servers.shellKey('p1');
  await assert.rejects(h.servers.shellCheck('p1', h.port, 'ops'), /does not accept Tandem's key yet/);
  fs.appendFileSync(h.shared, `${/echo '([^']+)'/.exec(line)[1]}\n`);
  await h.servers.shellCheck('p1', h.port, 'ops');
  assert.equal(h.servers.sshTarget('p1').username, 'ops');
});

test('another cluster node that lacks the user says what to do', async (t) => {
  const h = await host(t, { user: 'ops', sudo: 'yes' });
  await h.servers.enableShell('p1', 'pw', h.port, 'ops');
  fs.writeFileSync(h.shared, `${OTHER}\n`);
  await assert.rejects(sshExec(h.servers.sshNode('p1', 'node2', '127.0.0.1'), 'true'), /node2 does not accept Tandem's key for ops/);
});
