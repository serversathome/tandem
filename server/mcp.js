// Tandem for AI agents (Claude Code, Codex and any other MCP client), at POST /mcp.
//
// The Model Context Protocol's HTTP transport: JSON-RPC 2.0 in a POST, one JSON answer back
// (Tandem never needs to stream). Every request needs a bearer token made on the "AI agents"
// page. Only its SHA-256 is kept (<data>/mcp.json, mode 600); the token itself is shown once.
//
// What an agent may do is fixed here, tool by tool. Reading is always allowed. Changes come in
// categories a token must be given: power, snapshots (and backups), docker, updates. Nothing
// here deletes anything, opens a shell, adds or removes servers, or passes an arbitrary API
// call through. READ_ONLY=true removes every changing tool.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hideSecrets, scrub } from './scrub.js';

export const CATEGORIES = [
  { id: 'power', name: 'Power', label: 'Start, stop and restart virtual machines and containers' },
  { id: 'snapshots', name: 'Snapshots', label: 'Take snapshots and run backups (never delete them)' },
  { id: 'docker', name: 'Docker', label: 'Start, stop and restart Docker containers' },
  { id: 'updates', name: 'Updates', label: 'Install updates on a server (it may restart)' },
];
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const ID = /^[A-Za-z0-9_.-]{1,80}$/;
const NODE = /^[A-Za-z0-9-]{1,63}$/;

export function makeMcp({ servers, fleet, notify, config, version, audit }) {
  const file = path.join(config.dataDir, 'mcp.json');
  let db = { tokens: [] };
  if (!config.demo) {
    try { db = { tokens: [], ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  }
  const save = () => {
    if (config.demo) return;
    try {
      fs.mkdirSync(config.dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(db), { mode: 0o600 });
    } catch (e) {
      console.error(`mcp: could not save ${file}: ${e.message}`);
    }
  };
  const pub = (t) => ({ id: t.id, name: t.name, perms: t.perms, created: t.created, lastUsed: t.lastUsed || null });

  // ---- helpers for the tools ----
  const fail = (msg) => { const e = new Error(msg); e.tool = true; return e; };
  function pick(kind, server) {
    const hit = servers.pick(kind, server ? String(server) : '');
    const word = { pve: 'Proxmox server', tn: 'TrueNAS', pbs: 'backup server' }[kind];
    if (!hit) throw fail(server ? `No ${word} with the id "${server}". Call list_servers for the ids.` : `No ${word} has been added to Tandem.`);
    if (!hit.client) throw fail(`${hit.spec.name} is not connected: ${hit.problem || 'unknown reason'}`);
    return hit;
  }
  const every = (kind) => servers.list().filter((s) => s.kind === kind);
  const guestPath = (a) => {
    if (!NODE.test(String(a.node || ''))) throw fail('node is required (from list_guests).');
    if (!['qemu', 'lxc'].includes(a.type)) throw fail('type must be qemu (a VM) or lxc (a container).');
    if (!/^\d{1,9}$/.test(String(a.vmid || ''))) throw fail('vmid must be the number of the VM or container.');
    return `/nodes/${a.node}/${a.type}/${a.vmid}`;
  };
  const str = { type: 'string' };
  const S = (props, required = []) => ({ type: 'object', properties: props, required, additionalProperties: false });
  const serverArg = { server: { type: 'string', description: 'Server id from list_servers. Leave out to use the first server of that kind.' } };
  const guestArgs = { ...serverArg, node: { type: 'string', description: 'Proxmox node name' }, type: { type: 'string', enum: ['qemu', 'lxc'] }, vmid: { type: 'integer' } };

  // ---- the tools ----
  // perm: null = reading, always allowed; otherwise the category a token needs.
  const TOOLS = [
    {
      name: 'list_servers', perm: null, schema: S({}),
      description: 'Every server added to Tandem: id, name, kind (pve = Proxmox VE, tn = TrueNAS, pbs = Proxmox Backup Server), address, and whether it is connected. Start here: other tools take these ids.',
      run: async () => servers.list().map((s) => ({ id: s.id, name: s.name, kind: s.kind, url: s.url, connected: !s.problem, problem: s.problem || undefined })),
    },
    {
      name: 'current_problems', perm: null, schema: S({}),
      description: 'What is wrong right now across every server, as Tandem\'s background check sees it: servers not answering, offline nodes, full or unavailable storage, unhealthy pools, TrueNAS alerts, failed backups and tasks, failing disks, old snapshots.',
      run: async () => { const p = await notify.problems(); return { now: p.now.map(({ server, kind, cat, tone, text }) => ({ server, kind, category: cat, severity: tone, text })), recent_events: p.once.map(({ server, cat, text }) => ({ server, category: cat, text })) }; },
    },
    {
      name: 'proxmox_overview', perm: null, schema: S(serverArg),
      description: 'One Proxmox server: its nodes (CPU, memory, uptime), storage (use and size) and how many VMs and containers run.',
      run: async (a) => {
        const { client, spec } = pick('pve', a.server);
        const [nodes, res] = await Promise.all([client.request('GET', '/nodes'), client.request('GET', '/cluster/resources')]);
        const guests = res.filter((r) => r.type === 'qemu' || r.type === 'lxc');
        return {
          server: spec.name,
          nodes: nodes.map((n) => ({ node: n.node, status: n.status, cpu_percent: n.cpu != null ? Math.round(n.cpu * 100) : null, memory_used_gb: n.mem ? +(n.mem / 2 ** 30).toFixed(1) : null, memory_total_gb: n.maxmem ? +(n.maxmem / 2 ** 30).toFixed(1) : null, uptime_hours: n.uptime ? Math.round(n.uptime / 3600) : null })),
          storage: res.filter((r) => r.type === 'storage').map((r) => ({ storage: r.storage, node: r.node, status: r.status, shared: !!r.shared, used_gb: r.disk ? +(r.disk / 2 ** 30).toFixed(1) : 0, size_gb: r.maxdisk ? +(r.maxdisk / 2 ** 30).toFixed(1) : 0 })),
          guests: { running: guests.filter((g) => g.status === 'running').length, stopped: guests.filter((g) => g.status !== 'running').length },
        };
      },
    },
    {
      name: 'list_guests', perm: null, schema: S(serverArg),
      description: 'Every virtual machine (qemu) and container (lxc) on a Proxmox server: vmid, name, node, status, CPU and memory use, uptime.',
      run: async (a) => {
        const { client } = pick('pve', a.server);
        const res = await client.request('GET', '/cluster/resources', { type: 'vm' });
        return res.map((g) => ({ vmid: g.vmid, name: g.name, type: g.type, node: g.node, status: g.status, template: !!g.template, cpu_percent: g.cpu != null ? Math.round(g.cpu * 100) : null, memory_used_mb: g.mem ? Math.round(g.mem / 2 ** 20) : null, memory_max_mb: g.maxmem ? Math.round(g.maxmem / 2 ** 20) : null, uptime_hours: g.uptime ? Math.round(g.uptime / 3600) : 0 }));
      },
    },
    {
      name: 'guest_details', perm: null, schema: S(guestArgs, ['node', 'type', 'vmid']),
      description: 'One VM or container: its current status and its configuration (CPU, memory, disks, network). Secrets such as cloud-init passwords are left out.',
      run: async (a) => {
        const { client } = pick('pve', a.server);
        const base = guestPath(a);
        const [status, cfg] = await Promise.all([client.request('GET', `${base}/status/current`), client.request('GET', `${base}/config`)]);
        return hideSecrets({ status, config: cfg });
      },
    },
    {
      name: 'list_snapshots', perm: null, schema: S(serverArg),
      description: 'Every snapshot of every VM and container on a Proxmox server, oldest first, with its age in days.',
      run: async (a) => {
        const { client } = pick('pve', a.server);
        const guests = (await client.request('GET', '/cluster/resources', { type: 'vm' })).filter((g) => !g.template);
        const out = [];
        for (const g of guests) {
          const l = await client.request('GET', `/nodes/${g.node}/${g.type}/${g.vmid}/snapshot`).catch(() => []);
          for (const s of l) if (s.name !== 'current') out.push({ vmid: g.vmid, guest: g.name, node: g.node, type: g.type, snapshot: s.name, description: s.description || '', taken: s.snaptime ? new Date(s.snaptime * 1000).toISOString() : null, age_days: s.snaptime ? Math.floor((Date.now() / 1000 - s.snaptime) / 86400) : null });
        }
        return out.sort((x, y) => (y.age_days || 0) - (x.age_days || 0));
      },
    },
    {
      name: 'proxmox_backups', perm: null, schema: S(serverArg),
      description: 'A Proxmox server\'s backup schedules and its backup runs of the last week, with their results.',
      run: async (a) => {
        const { client } = pick('pve', a.server);
        const [jobs, tasks] = await Promise.all([client.request('GET', '/cluster/backup'), client.request('GET', '/cluster/tasks').catch(() => [])]);
        const week = Date.now() / 1000 - 7 * 86400;
        return {
          schedules: jobs.map((j) => ({ id: j.id, schedule: j.schedule, storage: j.storage, what: Number(j.all) ? 'everything' : j.vmid ? `ids ${j.vmid}` : j.pool ? `pool ${j.pool}` : '', enabled: j.enabled == null || Number(j.enabled) === 1, keep: j['prune-backups'] || null })),
          runs: tasks.filter((t) => t.type === 'vzdump' && t.starttime > week).map((t) => ({ node: t.node, vmid: t.id || 'all', started: new Date(t.starttime * 1000).toISOString(), result: !t.endtime ? 'running' : t.status })),
        };
      },
    },
    {
      name: 'recent_tasks', perm: null, schema: S(serverArg),
      description: 'The last 50 things a Proxmox server was asked to do (starts, stops, backups, migrations...), newest first, with results.',
      run: async (a) => {
        const { client } = pick('pve', a.server);
        const tasks = await client.request('GET', '/cluster/tasks');
        return tasks.slice(0, 50).map((t) => ({ type: t.type, id: t.id || '', node: t.node, user: t.user, started: new Date(t.starttime * 1000).toISOString(), result: !t.endtime ? 'running' : t.status }));
      },
    },
    {
      name: 'truenas_overview', perm: null, schema: S(serverArg),
      description: 'One TrueNAS: version, uptime, pools (status, health, use) and its active alerts.',
      run: async (a) => {
        const { client, spec } = pick('tn', a.server);
        const [info, pools, alerts] = await Promise.all([client.call('system.info'), client.call('pool.query'), client.call('alert.list').catch(() => [])]);
        return {
          server: spec.name, version: info.version, hostname: info.hostname, uptime_hours: info.uptime_seconds ? Math.round(info.uptime_seconds / 3600) : null,
          pools: pools.map((p) => ({ name: p.name, status: p.status, healthy: p.healthy, used_percent: p.size ? Math.round((p.allocated / p.size) * 100) : null, size_tb: p.size ? +(p.size / 1e12).toFixed(2) : null, scan: p.scan ? { function: p.scan.function, state: p.scan.state, errors: p.scan.errors } : null })),
          alerts: alerts.filter((x) => !x.dismissed).map((x) => ({ level: x.level, text: x.formatted || x.text, since: x.datetime && x.datetime.$date ? new Date(x.datetime.$date).toISOString() : null })),
        };
      },
    },
    {
      name: 'truenas_datasets', perm: null, schema: S(serverArg),
      description: 'Every dataset on a TrueNAS with its space used and available.',
      run: async (a) => {
        const { client } = pick('tn', a.server);
        const ds = await client.call('pool.dataset.query', [[], { extra: { flat: true, properties: ['used', 'available', 'compressratio'] } }]);
        const size = (v) => (v ? v.value || (v.parsed != null ? `${(v.parsed / 2 ** 30).toFixed(1)} GiB` : null) : null);
        return ds.map((d) => ({ id: d.id, type: d.type, used: size(d.used), available: size(d.available), compression_ratio: d.compressratio && d.compressratio.value }));
      },
    },
    {
      name: 'truenas_data_protection', perm: null, schema: S(serverArg),
      description: 'A TrueNAS\'s snapshot schedules, replication tasks (with direction and last result) and cloud syncs.',
      run: async (a) => {
        const { client } = pick('tn', a.server);
        const [snap, repl, cloud] = await Promise.all([client.call('pool.snapshottask.query'), client.call('replication.query'), client.call('cloudsync.query')]);
        return {
          snapshot_schedules: snap.map((t) => ({ id: t.id, dataset: t.dataset, recursive: t.recursive, enabled: t.enabled, keep: `${t.lifetime_value} ${t.lifetime_unit}` })),
          replication: scrub('replication.query', repl, true).map((t) => ({ id: t.id, name: t.name, direction: t.transport === 'LOCAL' ? 'local' : t.direction, from: t.source_datasets, to: t.target_dataset, enabled: t.enabled, last: t.state && { state: t.state.state, error: t.state.error || undefined } })),
          cloud_sync: scrub('cloudsync.query', cloud, true).map((t) => ({ id: t.id, description: t.description, path: t.path, direction: t.direction, enabled: t.enabled, last: t.job && t.job.state })),
        };
      },
    },
    {
      name: 'list_containers', perm: null, schema: S(serverArg),
      description: 'Docker containers on a TrueNAS (or on the machine Tandem runs on): name, image, state, status.',
      run: async (a) => {
        const d = servers.docker(a.server ? String(a.server) : '');
        if (!d) throw fail('Docker is not connected for that server.');
        const list = await d.ops.list({});
        return list.map((c) => ({ id: c.Id ? c.Id.slice(0, 12) : c.id, name: (c.Names && c.Names[0] ? c.Names[0].replace(/^\//, '') : c.name), image: c.Image || c.image, state: c.State || c.state, status: c.Status || c.status, stack: c.Labels ? c.Labels['com.docker.compose.project'] : undefined }));
      },
    },
    {
      name: 'container_logs', perm: null, schema: S({ ...serverArg, id: { type: 'string', description: 'Container name or id' }, lines: { type: 'integer', description: 'How many of the last lines (default 100, at most 500)' } }, ['id']),
      description: 'The last lines a Docker container wrote to its log.',
      run: async (a) => {
        const d = servers.docker(a.server ? String(a.server) : '');
        if (!d) throw fail('Docker is not connected for that server.');
        if (!ID.test(String(a.id || ''))) throw fail('id must be a container name or id.');
        return d.ops.logs({ id: a.id, tail: Math.max(1, Math.min(500, Number(a.lines) || 100)) });
      },
    },
    {
      name: 'updates_waiting', perm: null, schema: S({}),
      description: 'Updates waiting on every server: Proxmox packages per node, and a newer TrueNAS version.',
      run: async () => {
        const out = [];
        for (const s of every('pve').concat(every('pbs'))) {
          const hit = servers.pick(s.kind, s.id);
          if (!hit || !hit.client) continue;
          const nodes = s.kind === 'pve' ? await hit.client.request('GET', '/nodes').catch(() => []) : [{ node: 'localhost', status: 'online' }];
          for (const n of nodes.filter((x) => x.status === 'online')) {
            const ups = await hit.client.request('GET', `/nodes/${n.node}/apt/update`).catch(() => null);
            out.push({ server: s.name, id: s.id, kind: s.kind, node: n.node, packages: ups ? ups.length : null, kernel: ups ? ups.some((u) => /kernel|pve-firmware/.test(u.Package)) : null });
          }
        }
        for (const s of every('tn')) {
          const hit = servers.pick('tn', s.id);
          if (!hit || !hit.client) continue;
          const st = await hit.client.call('update.status').catch(() => null);
          const nv = st && st.status && st.status.new_version;
          out.push({ server: s.name, id: s.id, kind: 'tn', new_version: nv ? nv.version : null });
        }
        return out;
      },
    },
    // ---- changes ----
    {
      name: 'guest_power', perm: 'power', schema: S({ ...guestArgs, action: { type: 'string', enum: ['start', 'shutdown', 'reboot', 'stop'], description: 'shutdown and reboot ask the guest nicely; stop cuts the power' } }, ['node', 'type', 'vmid', 'action']),
      description: 'Start, shut down, restart or force-stop a VM or container. Returns the Proxmox task id.',
      annotations: { destructiveHint: true },
      run: async (a) => {
        if (!['start', 'shutdown', 'reboot', 'stop'].includes(a.action)) throw fail('action must be start, shutdown, reboot or stop.');
        const { client, spec } = pick('pve', a.server);
        const task = await client.request('POST', `${guestPath(a)}/status/${a.action}`, {});
        return { done: `${a.action} sent to ${a.type === 'qemu' ? 'VM' : 'container'} ${a.vmid} on ${spec.name}`, task };
      },
    },
    {
      name: 'snapshot_guest', perm: 'snapshots', schema: S({ ...guestArgs, name: { type: 'string', description: 'Letters, numbers, dashes and underscores, starting with a letter' }, description: str }, ['node', 'type', 'vmid', 'name']),
      description: 'Take a snapshot (a save point) of a VM or container.',
      run: async (a) => {
        if (!/^[A-Za-z][A-Za-z0-9_-]{1,39}$/.test(String(a.name || ''))) throw fail('name: letters, numbers, dashes and underscores, starting with a letter.');
        const { client } = pick('pve', a.server);
        const task = await client.request('POST', `${guestPath(a)}/snapshot`, { snapname: a.name, ...(a.description ? { description: String(a.description).slice(0, 200) } : {}) });
        return { done: `snapshot ${a.name} started`, task };
      },
    },
    {
      name: 'backup_guest_now', perm: 'snapshots', schema: S({ ...guestArgs, storage: { type: 'string', description: 'Backup storage to write to; leave out for the one the backup schedule uses' } }, ['node', 'type', 'vmid']),
      description: 'Back up one VM or container now, while it keeps running.',
      run: async (a) => {
        const { client } = pick('pve', a.server);
        guestPath(a);
        let storage = a.storage;
        if (!storage) {
          const jobs = await client.request('GET', '/cluster/backup').catch(() => []);
          storage = (jobs.find((j) => j.storage) || {}).storage;
          if (!storage) throw fail('Say which backup storage to use: there is no backup schedule to take it from.');
        }
        if (!/^[A-Za-z0-9_.-]{1,64}$/.test(String(storage))) throw fail('storage is not a valid storage name.');
        const task = await client.request('POST', `/nodes/${a.node}/vzdump`, { vmid: String(a.vmid), storage, mode: 'snapshot', compress: 'zstd' });
        return { done: `backup of ${a.vmid} to ${storage} started`, task };
      },
    },
    {
      name: 'truenas_snapshot', perm: 'snapshots', schema: S({ ...serverArg, dataset: str, name: str, recursive: { type: 'boolean' } }, ['dataset', 'name']),
      description: 'Take a snapshot of a TrueNAS dataset (and the datasets inside it with recursive).',
      run: async (a) => {
        if (!/^[A-Za-z0-9_.:/ -]{1,200}$/.test(String(a.dataset || '')) || !/^[A-Za-z0-9_.:-]{1,80}$/.test(String(a.name || ''))) throw fail('dataset or name is not valid.');
        const { client } = pick('tn', a.server);
        const r = await client.call('pool.snapshot.create', [{ dataset: a.dataset, name: a.name, recursive: !!a.recursive }]);
        return { done: `snapshot ${a.dataset}@${a.name} taken`, id: r && r.id };
      },
    },
    {
      name: 'truenas_run_replication', perm: 'snapshots', schema: S({ ...serverArg, id: { type: 'integer', description: 'Replication task id from truenas_data_protection' } }, ['id']),
      description: 'Run a TrueNAS replication task now instead of waiting for its schedule.',
      run: async (a) => {
        const { client } = pick('tn', a.server);
        if (!Number.isInteger(Number(a.id))) throw fail('id must be a replication task id.');
        await client.call('replication.run', [Number(a.id)]);
        return { done: `replication task ${a.id} started` };
      },
    },
    {
      name: 'container_action', perm: 'docker', schema: S({ ...serverArg, id: { type: 'string', description: 'Container name or id' }, action: { type: 'string', enum: ['start', 'stop', 'restart'] } }, ['id', 'action']),
      description: 'Start, stop or restart a Docker container.',
      annotations: { destructiveHint: true },
      run: async (a) => {
        if (!['start', 'stop', 'restart'].includes(a.action)) throw fail('action must be start, stop or restart.');
        if (!ID.test(String(a.id || ''))) throw fail('id must be a container name or id.');
        const d = servers.docker(a.server ? String(a.server) : '');
        if (!d) throw fail('Docker is not connected for that server.');
        await d.ops[a.action]({ id: a.id });
        return { done: `${a.action} ${a.id}` };
      },
    },
    {
      name: 'install_updates', perm: 'updates', schema: S({ server: { type: 'string', description: 'Server id from list_servers' } }, ['server']),
      description: 'Install the waiting updates on one server, the way "Update all" on Health & updates does: a TrueNAS restarts into its new version, a Proxmox node installs its packages. Follow it with update_run_status.',
      annotations: { destructiveHint: true },
      run: async (a) => {
        const s = servers.list().find((x) => x.id === String(a.server || ''));
        if (!s) throw fail('No server with that id. Call list_servers.');
        const run = fleet.start({ servers: [{ id: s.id }], shutdown: false, reboot: false });
        return { done: `update run started on ${s.name}`, run: run && { status: run.status, steps: run.steps.map((x) => ({ server: x.name, state: x.state, detail: x.detail })) } };
      },
    },
    {
      name: 'update_run_status', perm: null, schema: S({}),
      description: 'How the latest update run is going, server by server.',
      run: async () => { const r = fleet.status(); return r ? { status: r.status, steps: r.steps.map((x) => ({ server: x.name, state: x.state, detail: x.detail, from: x.from, to: x.to })) } : { status: 'none' }; },
    },
  ];
  const allowed = (tok) => TOOLS.filter((t) => !t.perm || (!config.readOnly && tok.perms.includes(t.perm)));

  // ---- JSON-RPC ----
  async function one(msg, tok, req) {
    const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    const error = (code, message) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(-32600, 'Invalid request');
    const isNote = msg.id === undefined;
    switch (msg.method) {
      case 'initialize': {
        const want = msg.params && msg.params.protocolVersion;
        return reply({
          protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'tandem', title: 'Tandem', version },
          instructions: `Tandem manages Proxmox VE, TrueNAS and Proxmox Backup Server. Start with list_servers and current_problems. This token may ${tok.perms.length && !config.readOnly ? `change: ${tok.perms.join(', ')}` : 'only read'}. Nothing can be deleted through it. Confirm with the person before you change anything.`,
        });
      }
      case 'ping': return reply({});
      case 'tools/list':
        return reply({ tools: allowed(tok).map((t) => ({ name: t.name, description: t.description, inputSchema: t.schema, annotations: { readOnlyHint: !t.perm, destructiveHint: !!(t.annotations && t.annotations.destructiveHint), openWorldHint: false } })) });
      case 'tools/call': {
        const name = msg.params && msg.params.name;
        const args = (msg.params && msg.params.arguments) || {};
        const t = TOOLS.find((x) => x.name === name);
        if (!t) return error(-32602, `Unknown tool: ${name}`);
        if (!allowed(tok).includes(t)) return reply({ content: [{ type: 'text', text: config.readOnly ? 'Tandem is in read-only mode (READ_ONLY=true).' : `This token is not allowed to ${t.perm}. Tick "${(CATEGORIES.find((c) => c.id === t.perm) || {}).name}" for it on Tandem's AI agents page.` }], isError: true });
        const who = { ...req, user: { name: `agent:${tok.name}` } };
        try {
          const data = await t.run(args);
          if (t.perm) audit(who, 'mcp', `${name} ${JSON.stringify(args).slice(0, 200)}`, 'ok');
          return reply({ content: [{ type: 'text', text: JSON.stringify(data, null, 1) }], structuredContent: Array.isArray(data) ? { items: data } : data && typeof data === 'object' ? data : { value: data } });
        } catch (e) {
          if (t.perm) audit(who, 'mcp', `${name} ${JSON.stringify(args).slice(0, 200)}`, 'failed: ' + e.message);
          return reply({ content: [{ type: 'text', text: e.message || 'Failed' }], isError: true });
        }
      }
      default:
        if (isNote) return null; // notifications (initialized, cancelled...) need no answer
        return error(-32601, `Method not found: ${msg.method}`);
    }
  }

  return {
    // POST /mcp. Returns [status, body|null, headers].
    async handle(req, body) {
      const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
      const tok = m && db.tokens.find((t) => t.hash === sha(m[1]));
      if (!tok) return [401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Tandem needs a token: make one on its AI agents page and send it as "Authorization: Bearer <token>".' } }, { 'WWW-Authenticate': 'Bearer realm="tandem"' }];
      if (!tok.lastUsed || Date.now() - tok.lastUsed > 3600000) { tok.lastUsed = Date.now(); save(); }
      const batch = Array.isArray(body);
      const msgs = batch ? body : [body];
      const out = [];
      for (const msg of msgs.slice(0, 20)) {
        const r = await one(msg, tok, req);
        if (r) out.push(r);
      }
      if (!out.length) return [202, null, {}];
      return [200, batch ? out : out[0], {}];
    },
    // the AI agents page
    list: () => ({ tokens: db.tokens.map(pub), categories: CATEGORIES, readOnly: !!config.readOnly, tools: TOOLS.map((t) => ({ name: t.name, perm: t.perm, description: t.description })) }),
    create({ name, perms }) {
      const n = String(name || '').trim().slice(0, 60);
      if (!n) throw new Error('Give the token a name, like "Claude Code on my laptop".');
      if (db.tokens.length >= 50) throw new Error('Fifty tokens is the limit.');
      const p = (Array.isArray(perms) ? perms : []).filter((x) => CATEGORIES.some((c) => c.id === x));
      const token = `tandem_${crypto.randomBytes(32).toString('base64url')}`;
      const t = { id: crypto.randomBytes(5).toString('hex'), name: n, perms: p, hash: sha(token), created: Date.now() };
      db.tokens.push(t);
      save();
      return { token, ...pub(t) };
    },
    update({ id, perms, name }) {
      const t = db.tokens.find((x) => x.id === id);
      if (!t) throw new Error('That token no longer exists.');
      if (perms) t.perms = perms.filter((x) => CATEGORIES.some((c) => c.id === x));
      if (name) t.name = String(name).trim().slice(0, 60) || t.name;
      save();
      return pub(t);
    },
    remove({ id }) {
      const n = db.tokens.length;
      db.tokens = db.tokens.filter((x) => x.id !== id);
      if (db.tokens.length === n) throw new Error('That token no longer exists.');
      save();
      return { ok: true };
    },
  };
}
