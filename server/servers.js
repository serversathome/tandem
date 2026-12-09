import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { makeProxmox } from './proxmox.js';
import { makeTrueNAS } from './truenas.js';
import { makeDocker } from './docker.js';

// The servers Tandem manages. They are added in the web interface and kept in
// one file in the data folder (DATA_DIR, /data in the container), readable only
// by Tandem. API keys never leave the server: the browser is only ever told a
// server's id, name, kind and address.
//
// kind 'pve' = a Proxmox VE host or cluster · kind 'tn' = a TrueNAS

const clean = (v, max = 200) => String(v == null ? '' : v).trim().slice(0, max);

function validate(input, old) {
  const kind = old ? old.kind : input.kind === 'pve' || input.kind === 'tn' ? input.kind : null;
  if (!kind) throw new Error('Choose Proxmox or TrueNAS.');
  let url = clean(input.url != null ? input.url : old && old.url, 300).replace(/\/+$/, '');
  if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url;
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error('That address is not valid. It should look like https://192.168.1.10' + (kind === 'pve' ? ':8006' : ''));
  }
  if (kind === 'tn' && u.protocol !== 'https:') throw new Error('The TrueNAS address must start with https:// (TrueNAS revokes any API key it sees used over plain http).');
  if (kind === 'pve' && !u.port && u.protocol === 'https:') url = `${u.protocol}//${u.hostname}:8006`;
  else url = `${u.protocol}//${u.host}`;
  const s = { kind, url, name: clean(input.name != null ? input.name : old && old.name, 60) || new URL(url).hostname, verifyTls: input.verifyTls != null ? !!input.verifyTls : !!(old && old.verifyTls) };
  if (kind === 'pve') {
    s.token = clean(input.token, 300) || (old && old.token) || '';
    if (!/^[^@\s]+@[^!\s]+![^=\s]+=\S+$/.test(s.token)) throw new Error('The Proxmox API token should look like root@pam!tandem=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx (user, an exclamation mark, the token name, an equals sign, then the secret).');
  } else {
    s.apiKey = clean(input.apiKey, 300) || (old && old.apiKey) || '';
    if (!s.apiKey) throw new Error('Paste the TrueNAS API key.');
    s.username = clean(input.username != null ? input.username : old && old.username, 80);
    s.docker = input.docker != null ? !!input.docker : !!(old && old.docker);
  }
  return s;
}

function build(s) {
  return s.kind === 'pve' ? makeProxmox({ url: s.url, token: s.token, verifyTls: s.verifyTls }) : makeTrueNAS({ url: s.url, apiKey: s.apiKey, username: s.username, verifyTls: s.verifyTls });
}

// Connect once and ask the server who it is. Throws a readable reason on failure.
async function probe(s) {
  const c = build(s);
  try {
    if (s.kind === 'pve') {
      const v = await c.request('GET', '/version');
      const nodes = await c.request('GET', '/nodes').catch(() => []);
      return { version: v && v.version, detail: nodes.length > 1 ? `Cluster of ${nodes.length} nodes` : nodes[0] ? `Node ${nodes[0].node}` : '' };
    }
    const i = await c.call('system.info');
    return { version: i && i.version, detail: i && i.hostname ? `Host name ${i.hostname}` : '' };
  } finally {
    if (c.close) c.close();
  }
}

// localDocker: the Docker client for the machine Tandem itself runs on (a mounted socket), if any.
export function makeServers({ dataDir, demo, mock, mock2, localDocker }) {
  const file = path.join(dataDir, 'servers.json');
  let list = [];
  const clients = new Map(); // id -> { client } or { problem }

  if (demo) {
    list = [
      { id: 'demo-pve', kind: 'pve', name: 'pve', url: 'https://pve.demo:8006' },
      { id: 'demo-pve2', kind: 'pve', name: 'pve2', url: 'https://pve2.demo:8006' },
      { id: 'demo-nas', kind: 'tn', name: 'truenas', url: 'https://nas.demo', docker: true },
      { id: 'demo-nas2', kind: 'tn', name: 'truenas-backup', url: 'https://nas2.demo' },
    ];
    clients.set('demo-pve', { client: mock.pve });
    clients.set('demo-nas', { client: mock.tn });
    clients.set('demo-pve2', { client: mock2.pve });
    clients.set('demo-nas2', { client: mock2.tn });
  } else {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(saved)) list = saved.filter((s) => s && s.id && (s.kind === 'pve' || s.kind === 'tn'));
    } catch (e) {
      if (e.code !== 'ENOENT') console.error(`Could not read ${file}: ${e.message}`);
    }
    list.forEach(open);
  }

  function open(s) {
    try {
      const client = build(s);
      // Every TrueNAS can show its Docker containers: through its shell, unless it is the one Tandem runs on.
      clients.set(s.id, { client, docker: s.kind === 'tn' ? makeDocker(null, client.docker) : null });
    } catch (e) {
      clients.set(s.id, { problem: e.message });
    }
  }
  function shut(id) {
    const c = clients.get(id);
    if (c && c.client && c.client.close) c.client.close();
    clients.delete(id);
  }
  function save() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (e) {
      throw new Error(`Tandem could not save to ${dataDir} (${e.code || e.message}). Mount a writable volume there so your servers are remembered.`);
    }
  }
  // How this TrueNAS's Docker containers are reached: 'socket' (Tandem runs on it), 'shell' (it does not), or null.
  const isLocal = (s) => !!localDocker && s.kind === 'tn' && (s.docker || (!list.some((x) => x.docker) && list.filter((x) => x.kind === 'tn').length === 1));
  const dockerVia = (s) => (s.kind !== 'tn' ? null : demo ? (s.docker ? 'socket' : null) : isLocal(s) ? 'socket' : (clients.get(s.id) || {}).docker ? 'shell' : null);
  const pub = (s) => ({ id: s.id, kind: s.kind, name: s.name, url: s.url, verifyTls: !!s.verifyTls, username: s.username || '', docker: !!s.docker, dockerVia: dockerVia(s), problem: (clients.get(s.id) || {}).problem || null });
  const guard = () => {
    if (demo) throw new Error('This is the demo: its sample servers cannot be changed. Install Tandem to add your own.');
  };

  return {
    list: () => list.map(pub),
    // The Docker client for a TrueNAS (or for the machine Tandem runs on when no server is named).
    docker(id) {
      const s = id ? list.find((x) => x.id === id && x.kind === 'tn') : null;
      if (!s) return localDocker || null;
      const via = dockerVia(s);
      if (via === 'socket') return localDocker;
      return via === 'shell' ? clients.get(s.id).docker : null;
    },
    dockerVia: (id) => { const s = list.find((x) => x.id === id); return s ? dockerVia(s) : null; },
    // The server of this kind with this id, or the first of that kind when no id is given.
    pick(kind, id) {
      const s = id ? list.find((x) => x.id === id && x.kind === kind) : list.find((x) => x.kind === kind);
      if (!s) return null;
      const c = clients.get(s.id) || {};
      return { spec: s, client: c.client || null, problem: c.problem || null };
    },
    async test(input) {
      guard();
      const old = input.id ? list.find((x) => x.id === input.id) : null;
      return probe(validate(input, old));
    },
    async add(input) {
      guard();
      const s = validate(input, null);
      if (list.some((x) => x.kind === s.kind && x.url === s.url)) throw new Error('That server has already been added.');
      const found = await probe(s);
      s.id = crypto.randomBytes(5).toString('hex');
      if (s.docker) list.forEach((x) => { x.docker = false; });
      list.push(s);
      save();
      open(s);
      return { server: pub(s), found };
    },
    async update(input) {
      guard();
      const i = list.findIndex((x) => x.id === input.id);
      if (i < 0) throw new Error('That server no longer exists.');
      const s = { ...validate(input, list[i]), id: list[i].id };
      const found = await probe(s);
      if (s.docker) list.forEach((x) => { x.docker = false; });
      list[i] = s;
      save();
      shut(s.id);
      open(s);
      return { server: pub(s), found };
    },
    remove(id) {
      guard();
      const i = list.findIndex((x) => x.id === id);
      if (i < 0) throw new Error('That server no longer exists.');
      list.splice(i, 1);
      save();
      shut(id);
      return { removed: true };
    },
  };
}
