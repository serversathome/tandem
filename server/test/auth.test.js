// Run with: npm test (in server/). Sign-in (auth.js) on its own, then through a running Tandem.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeAuth, totp } from '../auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-auth-'));
const req = (cookie, ip = '10.0.0.5', headers = {}) => ({ headers: { cookie: cookie || '', ...headers }, socket: { remoteAddress: ip } });
const res = () => { const r = { cookie: null, setHeader: (k, v) => { if (k === 'Set-Cookie') r.cookie = v.split(';')[0]; } }; return r; };

test('auth: off unless asked, and never in demo mode', () => {
  assert.equal(makeAuth({ dataDir: tmp(), enabled: false, proxyFrom: [], proxyViewers: [] }).on, false);
  assert.equal(makeAuth({ dataDir: tmp(), enabled: true, demo: true, proxyFrom: [], proxyViewers: [] }).on, false);
});

test('auth: first admin, sign in, wrong passwords lock the account, roles', () => {
  const dir = tmp();
  const a = makeAuth({ dataDir: dir, enabled: true, proxyFrom: [], proxyViewers: [] });
  assert.throws(() => a.setup(req(), res(), false, { name: 'evan', password: 'short' }), /10 characters/);
  const r1 = res();
  a.setup(req(), r1, false, { name: 'evan', password: 'a long password' });
  assert.deepEqual(a.user(req(r1.cookie)), { name: 'evan', role: 'admin' });
  assert.throws(() => a.setup(req(), res(), false, { name: 'x', password: 'another password' }), /already exists/);
  // the file holds a hash, never the password
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'users.json'), 'utf8'), /a long password/);
  // a viewer
  a.add({ name: 'kid', password: 'viewer password', role: 'viewer' });
  const r2 = res();
  a.login(req(), r2, false, { name: 'kid', password: 'viewer password' });
  assert.equal(a.user(req(r2.cookie)).role, 'viewer');
  // five wrong passwords lock it, even with the right one after
  for (let i = 0; i < 5; i++) assert.throws(() => a.login(req(), res(), false, { name: 'kid', password: 'wrong wrong' }), /do not match/);
  assert.throws(() => a.login(req(), res(), false, { name: 'kid', password: 'viewer password' }), /locked/);
  // signing out ends the session
  a.logout(req(r1.cookie), res(), false);
  assert.equal(a.user(req(r1.cookie)), null);
  // the last admin cannot be demoted or removed
  assert.throws(() => a.update({ name: 'evan' }, { name: 'evan', role: 'viewer' }), /at least one admin/);
});

test('auth: two-factor codes, each usable once', () => {
  const a = makeAuth({ dataDir: tmp(), enabled: true, proxyFrom: [], proxyViewers: [] });
  a.setup(req(), res(), false, { name: 'evan', password: 'a long password' });
  const { secret } = a.totpStart({ name: 'evan' });
  const step = Math.floor(Date.now() / 30000);
  assert.throws(() => a.totpConfirm({ name: 'evan' }, { code: '000000' === totp(secret, step) ? '111111' : '000000' }), /not right/);
  a.totpConfirm({ name: 'evan' }, { code: totp(secret, step) });
  const first = a.login(req(), res(), false, { name: 'evan', password: 'a long password' });
  assert.equal(first.needCode, true);
  // the code already used to turn it on is refused
  assert.throws(() => a.login(req(), res(), false, { token: first.token, code: totp(secret, step) }), /not right/);
  const r = res();
  a.login(req(), r, false, { token: first.token, code: totp(secret, step + 1) });
  assert.equal(a.user(req(r.cookie)).name, 'evan');
});

test('auth: proxy header trusted only from the listed addresses', () => {
  const a = makeAuth({ dataDir: tmp(), enabled: false, proxyHeader: 'Remote-User', proxyFrom: ['172.18.0.0/16'], proxyViewers: ['guest'] });
  assert.equal(a.on, true);
  assert.deepEqual(a.user(req('', '172.18.0.9', { 'remote-user': 'evan' })), { name: 'evan', role: 'admin', proxy: true });
  assert.equal(a.user(req('', '172.18.0.9', { 'remote-user': 'guest' })).role, 'viewer');
  assert.equal(a.user(req('', '10.0.0.9', { 'remote-user': 'evan' })), null);
});

test('auth: through a running Tandem, nothing answers before signing in, and viewers cannot change things', async (t) => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(here, '..', 'index.js')], {
    env: { ...process.env, LOGIN: 'true', DATA_DIR: tmp(), PORT: String(port), UPDATE_CHECK: 'false', COMMUNITY_SCRIPTS: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => /listening/.test(d) && resolve());
    child.on('exit', (code) => reject(new Error(`Tandem exited with ${code}`)));
  });
  const ask = (method, p, body, cookie) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'x-tandem': '1', ...(data ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) } }, (x) => {
      let b = ''; x.on('data', (c) => { b += c; }); x.on('end', () => resolve({ status: x.statusCode, cookie: (x.headers['set-cookie'] || [''])[0].split(';')[0], body: b }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
  assert.equal((await ask('GET', '/api/status')).status, 401);
  assert.equal(JSON.parse((await ask('GET', '/api/auth')).body).data.setupOpen, true);
  const s = await ask('POST', '/api/auth', { action: 'setup', name: 'evan', password: 'a long password' });
  assert.equal(s.status, 200);
  const st = JSON.parse((await ask('GET', '/api/status', null, s.cookie)).body);
  assert.deepEqual(st.user, { name: 'evan', role: 'admin' });
  assert.equal(st.readOnly, false);
  await ask('POST', '/api/auth', { action: 'add', name: 'kid', password: 'viewer password', role: 'viewer' }, s.cookie);
  const v = await ask('POST', '/api/auth', { action: 'login', name: 'kid', password: 'viewer password' });
  assert.equal(JSON.parse((await ask('GET', '/api/status', null, v.cookie)).body).readOnly, true);
  // a viewer's change is refused, and so is their user list
  assert.equal((await ask('POST', '/api/notify', { action: 'events', events: { tasks: true } }, v.cookie)).status, 403);
  assert.equal((await ask('POST', '/api/auth', { action: 'users' }, v.cookie)).status, 403);
});

test('auth: the demo shows the sign-in pages but never asks anyone to sign in', () => {
  const a = makeAuth({ dataDir: tmp(), enabled: true, demo: true, proxyFrom: [], proxyViewers: [] });
  assert.equal(a.on, false, 'no sign-in gate in the demo');
  assert.deepEqual(a.user(req()), { name: 'demo', role: 'admin', demo: true });
  const names = a.list().map((u) => u.name);
  assert.ok(names.includes('demo') && names.includes('family'));
  // the options work, in memory only
  a.add({ name: 'visitor', password: 'a long password', role: 'viewer' });
  assert.ok(a.list().some((u) => u.name === 'visitor'));
  assert.deepEqual(a.changePassword({ name: 'demo' }, { current: 'x', password: 'whatever long' }), { ok: true, demo: true });
});
