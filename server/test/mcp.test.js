// Run with: npm test (in server/). The MCP endpoint, driven like an agent would, on the demo's sample servers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

test('mcp: tokens, read-only by default, changes only with permission', async (t) => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(here, '..', 'index.js')], {
    env: { ...process.env, DEMO_MODE: 'true', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-mcp-')), PORT: String(port), UPDATE_CHECK: 'false', COMMUNITY_SCRIPTS: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => /listening/.test(d) && resolve());
    child.on('exit', (code) => reject(new Error(`Tandem exited with ${code}`)));
  });
  const post = (p, body, headers = {}) => new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: p, headers: { 'content-type': 'application/json', ...headers } }, (x) => {
      let b = ''; x.on('data', (c) => { b += c; }); x.on('end', () => resolve({ status: x.statusCode, body: b ? JSON.parse(b) : null }));
    });
    r.on('error', reject);
    r.write(data);
    r.end();
  });
  const make = async (perms) => (await post('/api/mcp', { action: 'create', name: `test ${perms.join(',') || 'read'}`, perms }, { 'x-tandem': '1' })).body.data.token;
  let id = 0;
  const rpc = (token, method, params) => post('/mcp', { jsonrpc: '2.0', id: ++id, method, params }, token ? { authorization: `Bearer ${token}` } : {});
  const call = async (token, name, args = {}) => (await rpc(token, 'tools/call', { name, arguments: args })).body.result;

  // no token, or a wrong one: refused
  assert.equal((await rpc(null, 'tools/list')).status, 401);
  assert.equal((await rpc('tandem_nope', 'tools/list')).status, 401);
  // a page on another site cannot drive it
  assert.equal((await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' })).status, 403);

  const reader = await make([]);
  const init = (await rpc(reader, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })).body.result;
  assert.equal(init.serverInfo.name, 'tandem');
  assert.equal(init.protocolVersion, '2025-06-18');
  // a notification gets no body
  assert.equal((await post('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, { authorization: `Bearer ${reader}` })).status, 202);
  const names = (await rpc(reader, 'tools/list')).body.result.tools.map((x) => x.name);
  assert.ok(names.includes('list_servers') && names.includes('list_guests') && names.includes('current_problems'));
  assert.ok(!names.includes('guest_power') && !names.includes('install_updates'), 'a read-only token lists no changing tools');
  for (const bad of ['delete_guest', 'shell', 'add_server']) assert.ok(!names.includes(bad));

  const servers = JSON.parse((await call(reader, 'list_servers')).content[0].text);
  const pve = servers.find((s) => s.kind === 'pve');
  assert.ok(pve);
  const guests = JSON.parse((await call(reader, 'list_guests', { server: pve.id })).content[0].text);
  const g = guests.find((x) => x.status === 'running' && !x.template);
  assert.ok(g);
  // the read token cannot change anything, even by naming the tool
  const denied = await call(reader, 'guest_power', { server: pve.id, node: g.node, type: g.type, vmid: g.vmid, action: 'reboot' });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /not allowed to power/);

  // a token with power may
  const power = await make(['power']);
  const ok = await call(power, 'guest_power', { server: pve.id, node: g.node, type: g.type, vmid: g.vmid, action: 'reboot' });
  assert.notEqual(ok.isError, true, ok.content[0].text);
  assert.match(ok.content[0].text, /reboot sent/);
  // ...but still not Docker
  assert.equal((await call(power, 'container_action', { id: 'x', action: 'stop' })).isError, true);
  // bad arguments come back as a tool error, not a crash
  assert.equal((await call(power, 'guest_power', { server: pve.id, node: '../x', type: 'qemu', vmid: 1, action: 'stop' })).isError, true);

  // removing a token locks it out at once
  const list = (await post('/api/mcp', { action: 'list' }, { 'x-tandem': '1' })).body.data.tokens;
  await post('/api/mcp', { action: 'remove', id: list.find((x) => x.perms.includes('power')).id }, { 'x-tandem': '1' });
  assert.equal((await rpc(power, 'tools/list')).status, 401);
});
