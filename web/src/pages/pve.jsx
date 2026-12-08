import React, { useContext, useState } from 'react';
import { StatusCtx } from '../ctx.js';
import { pve } from '../api.js';
import { useLive } from '../hooks.js';
import { ago, bytes, duration, pct, when } from '../format.js';
import { Btn, Facts, Loading, Meter, Page, Search, Section, Status, Switch, Table, Tabs, useUI } from '../ui.jsx';

import { AreaChart, Ring, SERIES, StackBar } from '../charts.jsx';
import Term from '../Term.jsx';

const enc = encodeURIComponent;
const rate = (v) => `${bytes(v)}/s`;
const KIND = { qemu: 'Virtual machine', lxc: 'Container' };
const KIND_SHORT = { qemu: 'VM', lxc: 'Container' };
const OS_WORDS = { l26: 'Linux', l24: 'Linux (old 2.4 kernel)', win11: 'Windows 11 / Server 2022+', win10: 'Windows 10 / Server 2016+', win8: 'Windows 8 / Server 2012', win7: 'Windows 7', other: 'Other', solaris: 'Solaris' };

const VmIcon = () => (
  <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="10" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.7" /><path d="M7 17h6M10 13.5V17" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
);
const CtIcon = () => (
  <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true"><path d="M10 2.5l6.5 3.6v7.8L10 17.5l-6.5-3.6V6.1z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /><path d="M3.8 6.3L10 9.8l6.2-3.5M10 9.8v7.4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg>
);
// One badge that says, at a glance, virtual machine or LXC container.
export function KindBadge({ type, label = true }) {
  return (
    <span className={`gkind ${type === 'qemu' ? 'vm' : 'ct'}`} title={type === 'qemu' ? 'Virtual machine: a complete computer in software' : 'LXC container: a lightweight Linux system that shares the host kernel'}>
      <span className="gkind-icon">{type === 'qemu' ? <VmIcon /> : <CtIcon />}</span>
      {label && <span>{type === 'qemu' ? 'VM' : 'LXC'}</span>}
    </span>
  );
}

/* ---------- helpers ---------- */

// Most Proxmox actions return a task id (UPID). Wait for it to finish and
// turn a failed task into an error.
export async function waitTask(node, upid, timeoutMs = 120000) {
  if (typeof upid !== 'string' || !upid.startsWith('UPID:')) return;
  const start = Date.now();
  for (;;) {
    const s = await pve.get(`/nodes/${node}/tasks/${enc(upid)}/status`);
    if (s.status === 'stopped') {
      if (s.exitstatus && s.exitstatus !== 'OK' && !/^WARNINGS/.test(s.exitstatus)) throw new Error(s.exitstatus);
      return;
    }
    if (Date.now() - start > timeoutMs) return; // still running; leave it to the Activity page
    await new Promise((r) => setTimeout(r, 1200));
  }
}

function guestTone(g) {
  if (g.status === 'running') return 'good';
  if (g.status === 'paused' || g.status === 'suspended') return 'warn';
  return 'off';
}
const guestWord = (g) => ({ running: 'Running', stopped: 'Stopped', paused: 'Paused' }[g.status] || g.status);

function useNodes() {
  return useLive(() => pve.get('/nodes'), [], 0);
}

function NodePicker({ nodes, value, onChange }) {
  if (!nodes || nodes.length < 2) return null;
  return (
    <div className="seg" role="group" aria-label="Host">
      {nodes.map((n) => (
        <button key={n.node} type="button" aria-pressed={value === n.node} onClick={() => onChange(n.node)}>
          {n.node}
        </button>
      ))}
    </div>
  );
}

function usePickedNode() {
  const nodes = useNodes();
  const [picked, setPicked] = useState(null);
  const list = nodes.data || [];
  const node = picked || (list[0] && list[0].node) || null;
  return { nodes: list, node, setPicked, state: nodes };
}

function powerActions(ui, g, reload) {
  const base = `/nodes/${g.node}/${g.type}/${g.vmid}/status`;
  const name = g.name || `${KIND_SHORT[g.type]} ${g.vmid}`;
  const go = (verb, done, body) => async () => {
    await ui.act(async () => {
      const upid = await pve.post(`${base}/${verb}`, body);
      await waitTask(g.node, upid);
    }, `${name} ${done}`);
    reload();
  };
  return {
    start: go('start', 'started'),
    shutdown: go('shutdown', 'shut down'),
    reboot: go('reboot', 'restarted'),
    stop: async () => {
      const ok = await ui.confirm({
        title: `Force stop ${name}?`,
        body: 'This is like pulling the power cord. Anything not saved inside it is lost. Use Shut down when you can.',
        action: 'Force stop',
        danger: true,
      });
      if (ok) await go('stop', 'force stopped')();
    },
  };
}

/* ---------- Create a container or a virtual machine ---------- */

async function createContext(ui) {
  const nodes = (await pve.get('/nodes')).filter((n) => n.status === 'online');
  if (!nodes.length) throw new Error('No Proxmox host is online.');
  const node = nodes[0].node;
  const [vmid, stores, bridges] = await Promise.all([
    pve.get('/cluster/nextid'),
    pve.get(`/nodes/${node}/storage`, { enabled: 1 }),
    pve.get(`/nodes/${node}/network`, { type: 'any_bridge' }).catch(() => []),
  ]);
  const holding = (kind) => stores.filter((x) => String(x.content || '').split(',').includes(kind) && x.active !== 0);
  const files = async (kind) => (await Promise.all(holding(kind).map((x) => pve.get(`/nodes/${node}/storage/${x.storage}/content`, { content: kind }).catch(() => [])))).flat();
  const diskOptions = (kind) => holding(kind).map((x) => [x.storage, `${x.storage}${x.avail != null ? ` (${bytes(x.avail)} free)` : ''}`]);
  const bridgeOptions = (bridges.length ? bridges : [{ iface: 'vmbr0' }]).map((b) => [b.iface, b.iface]);
  return { node, vmid, files, diskOptions, bridgeOptions };
}

const validName = (n) => /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(n);

async function createContainer(ui, done) {
  let cx;
  let templates;
  try {
    cx = await createContext(ui);
    templates = await cx.files('vztmpl');
  } catch (e) {
    return ui.toast(e.message, 'bad');
  }
  const disks = cx.diskOptions('rootdir');
  if (!templates.length) return ui.toast('No container templates are downloaded yet. In Proxmox, open a storage, choose CT Templates, then Templates, and download one (Debian or Ubuntu are good starts).', 'bad');
  if (!disks.length) return ui.toast('No storage on this host can hold container disks.', 'bad');
  const v = await ui.ask({
    title: 'New container',
    body: 'A container is a lightweight Linux system. It starts in seconds and is ideal for running one service.',
    fields: [
      { name: 'hostname', label: 'Name', required: true, placeholder: 'my-service', help: 'Letters, numbers and dashes.' },
      { name: 'template', label: 'What to install', type: 'select', value: templates[0].volid, options: templates.map((t) => [t.volid, t.volid.split('/').pop().replace(/\.tar\.(zst|xz|gz)$/, '')]) },
      { name: 'password', label: 'Password for the root user', type: 'password', required: true, help: 'At least 5 characters. You log in to the container with user root and this password.' },
      { name: 'cores', label: 'Processor cores', type: 'number', min: 1, value: 1, required: true },
      { name: 'memory', label: 'Memory (MB)', type: 'number', min: 64, value: 1024, required: true, help: '1024 MB is 1 GB.' },
      { name: 'size', label: 'Disk size (GB)', type: 'number', min: 1, value: 8, required: true },
      { name: 'storage', label: 'Keep its disk on', type: 'select', value: disks[0][0], options: disks },
      { name: 'bridge', label: 'Network', type: 'select', value: cx.bridgeOptions[0][0], options: cx.bridgeOptions, help: 'It gets an address automatically from your router (DHCP).' },
      { name: 'nesting', type: 'checkbox', label: 'I plan to run Docker inside it', value: false, help: 'Turns on the "nesting" feature Docker needs.' },
      { name: 'start', type: 'checkbox', label: 'Start it as soon as it is created', value: true },
      { name: 'onboot', type: 'checkbox', label: 'Start automatically when the host boots', value: true },
    ],
    action: 'Create container',
  });
  if (!v) return;
  const hostname = v.hostname.trim();
  if (!validName(hostname)) return ui.toast('The name can only contain letters, numbers and dashes, and cannot start or end with a dash.', 'bad');
  if (String(v.password).length < 5) return ui.toast('The password needs at least 5 characters.', 'bad');
  const body = {
    vmid: cx.vmid, hostname, ostemplate: v.template, password: v.password,
    cores: Number(v.cores), memory: Number(v.memory), swap: 512,
    rootfs: `${v.storage}:${Number(v.size)}`,
    net0: `name=eth0,bridge=${v.bridge},ip=dhcp`,
    unprivileged: 1, start: v.start ? 1 : 0, onboot: v.onboot ? 1 : 0,
  };
  if (v.nesting) body.features = 'nesting=1';
  ui.toast(`Creating ${hostname}…`);
  const ok = await ui.act(async () => waitTask(cx.node, await pve.post(`/nodes/${cx.node}/lxc`, body), 300000), `${hostname} created (ID ${cx.vmid})`);
  done();
  if (ok) window.location.hash = `/pve/guest/${cx.node}/lxc/${cx.vmid}`;
}

async function createVm(ui, done) {
  let cx;
  let isos;
  try {
    cx = await createContext(ui);
    isos = await cx.files('iso');
  } catch (e) {
    return ui.toast(e.message, 'bad');
  }
  const disks = cx.diskOptions('images');
  if (!isos.length) return ui.toast('No install images (ISO files) are uploaded yet. In Proxmox, open a storage, choose ISO Images, then Upload or Download from URL.', 'bad');
  if (!disks.length) return ui.toast('No storage on this host can hold virtual machine disks.', 'bad');
  const v = await ui.ask({
    title: 'New virtual machine',
    body: 'A virtual machine is a complete computer in software. It boots from the install image you pick, and you finish the installation in its console.',
    fields: [
      { name: 'name', label: 'Name', required: true, placeholder: 'my-vm', help: 'Letters, numbers and dashes.' },
      { name: 'iso', label: 'Install image', type: 'select', value: isos[0].volid, options: isos.map((t) => [t.volid, t.volid.split('/').pop()]) },
      { name: 'os', label: 'What it will run', type: 'select', value: 'l26', options: [['l26', 'Linux'], ['win11', 'Windows 11 or Server 2022 and newer'], ['win10', 'Windows 10 or Server 2016 / 2019'], ['other', 'Something else']] },
      { name: 'cores', label: 'Processor cores', type: 'number', min: 1, value: 2, required: true },
      { name: 'memory', label: 'Memory (MB)', type: 'number', min: 256, value: 4096, required: true, help: '4096 MB is 4 GB.' },
      { name: 'size', label: 'Disk size (GB)', type: 'number', min: 1, value: 32, required: true },
      { name: 'storage', label: 'Keep its disk on', type: 'select', value: disks[0][0], options: disks },
      { name: 'bridge', label: 'Network', type: 'select', value: cx.bridgeOptions[0][0], options: cx.bridgeOptions },
      { name: 'start', type: 'checkbox', label: 'Start it as soon as it is created', value: true },
      { name: 'onboot', type: 'checkbox', label: 'Start automatically when the host boots', value: false },
    ],
    action: 'Create virtual machine',
  });
  if (!v) return;
  const name = v.name.trim();
  if (!validName(name)) return ui.toast('The name can only contain letters, numbers and dashes, and cannot start or end with a dash.', 'bad');
  const windows = v.os === 'win11' || v.os === 'win10';
  const body = {
    vmid: cx.vmid, name, ostype: v.os, sockets: 1, cores: Number(v.cores), memory: String(Number(v.memory)),
    cpu: 'x86-64-v2-AES', ide2: `${v.iso},media=cdrom`,
    start: v.start ? 1 : 0, onboot: v.onboot ? 1 : 0,
  };
  if (windows) {
    // Windows has no VirtIO drivers on its install disc, so use devices it knows.
    body.sata0 = `${v.storage}:${Number(v.size)},discard=on,ssd=1`;
    body.net0 = `e1000,bridge=${v.bridge}`;
    body.boot = 'order=sata0;ide2';
    if (v.os === 'win11') {
      body.bios = 'ovmf';
      body.machine = 'q35';
      body.efidisk0 = `${v.storage}:1,efitype=4m,pre-enrolled-keys=1`;
      body.tpmstate0 = `${v.storage}:1,version=v2.0`;
    }
  } else {
    body.scsihw = 'virtio-scsi-single';
    body.scsi0 = `${v.storage}:${Number(v.size)},discard=on,iothread=1`;
    body.net0 = `virtio,bridge=${v.bridge}`;
    body.boot = 'order=scsi0;ide2;net0';
  }
  ui.toast(`Creating ${name}…`);
  const ok = await ui.act(async () => waitTask(cx.node, await pve.post(`/nodes/${cx.node}/qemu`, body), 300000), `${name} created (ID ${cx.vmid}). Open its console in Proxmox to install the operating system.`);
  done();
  if (ok) window.location.hash = `/pve/guest/${cx.node}/qemu/${cx.vmid}`;
}

/* ---------- Guests list ---------- */

export function Guests() {
  const ui = useUI();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [kind, setKind] = useState('all');
  const st = useLive(() => pve.get('/cluster/resources', { type: 'vm' }), [], 6000);
  const all = (st.data || []).filter((g) => !g.template).sort((a, b) => a.vmid - b.vmid);
  const rows = all.filter(
    (g) =>
      (filter === 'all' || (filter === 'running' ? g.status === 'running' : g.status !== 'running')) &&
      (kind === 'all' || g.type === kind) &&
      (!q || `${g.name} ${g.vmid}`.toLowerCase().includes(q.toLowerCase()))
  );
  const running = all.filter((g) => g.status === 'running').length;

  return (
    <Page
      scope="pve"
      eyebrow="Proxmox"
      title="Virtual machines & containers"
      lede="Everything Proxmox runs for you. A virtual machine is a whole computer in software; a container is a lighter, faster box that shares the host's kernel."
      actions={<><Btn kind="primary" onClick={() => createContainer(ui, st.reload)}>New container</Btn><Btn kind="primary" onClick={() => createVm(ui, st.reload)}>New virtual machine</Btn></>}
    >
      {all.length > 0 && <GuestsSummary all={all} />}
      <div className="toolbar">
        <div className="seg" role="group" aria-label="Filter">
          {[
            ['all', `All ${all.length}`],
            ['running', `Running ${running}`],
            ['stopped', `Stopped ${all.length - running}`],
          ].map(([id, label]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {label}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Kind">
          {[
            ['all', 'Both kinds'],
            ['qemu', `Virtual machines ${all.filter((g) => g.type === 'qemu').length}`],
            ['lxc', `LXC containers ${all.filter((g) => g.type === 'lxc').length}`],
          ].map(([id, label]) => (
            <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)}>
              {label}
            </button>
          ))}
        </div>
        <Search value={q} onChange={setQ} placeholder="Search by name or ID" />
      </div>
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(g) => g.id}
          onRow={(g) => (window.location.hash = `/pve/guest/${g.node}/${g.type}/${g.vmid}`)}
          onContext={(g, e) => {
            const a = powerActions(ui, g, st.reload);
            ui.menu(e, [
              { label: 'Open', onClick: () => (window.location.hash = `/pve/guest/${g.node}/${g.type}/${g.vmid}`) },
              '-',
              g.status !== 'running' && { label: 'Start', onClick: a.start },
              g.status === 'running' && { label: 'Restart', onClick: a.reboot },
              g.status === 'running' && { label: 'Shut down', onClick: a.shutdown },
              g.status === 'running' && { label: 'Force stop', danger: true, onClick: a.stop },
            ]);
          }}
          empty="No virtual machines or containers match"
          cols={[
            { key: 'kind', head: 'Kind', width: 96, cell: (g) => <KindBadge type={g.type} /> },
            { key: 'name', head: 'Name', cls: 'name', cell: (g) => (<>{g.name || '(unnamed)'}<span className="sub">ID {g.vmid}{g.node ? ` · on ${g.node}` : ''}</span></>) },
            { key: 'status', head: 'Status', cell: (g) => <Status tone={guestTone(g)}>{guestWord(g)}</Status> },
            { key: 'cpu', head: 'Processor', width: 140, cell: (g) => (g.status === 'running' ? <Meter compact metric="cpu" value={(g.cpu || 0) * 100} text={`${((g.cpu || 0) * 100).toFixed(0)}% of ${g.maxcpu}`} /> : <span className="muted">-</span>) },
            { key: 'mem', head: 'Memory', width: 170, cell: (g) => (g.status === 'running' ? <Meter compact metric="mem" value={pct(g.mem, g.maxmem)} text={`${bytes(g.mem)} / ${bytes(g.maxmem)}`} /> : <span className="muted num">{bytes(g.maxmem)}</span>) },
            { key: 'up', head: 'Running for', cls: 'num', cell: (g) => (g.status === 'running' ? duration(g.uptime) : '-') },
            {
              key: 'act', head: '', right: true,
              cell: (g) => {
                const a = powerActions(ui, g, st.reload);
                return (
                  <div className="row-actions">
                    {g.status === 'running' ? (
                      <>
                        <Btn sm onClick={a.reboot}>Restart</Btn>
                        <Btn sm onClick={a.shutdown}>Shut down</Btn>
                      </>
                    ) : (
                      <Btn sm kind="primary" onClick={a.start}>Start</Btn>
                    )}
                  </div>
                );
              },
            },
          ]}
        />
      </Loading>
    </Page>
  );
}

function GuestsSummary({ all }) {
  const nodes = useLive(() => pve.get('/nodes'), [], 15000);
  const running = all.filter((g) => g.status === 'running');
  const hostMem = (nodes.data || []).reduce((a, n) => a + (n.maxmem || 0), 0);
  const top = [...running].sort((a, b) => (b.mem || 0) - (a.mem || 0));
  const shown = top.slice(0, 6);
  const rest = top.slice(6).reduce((a, g) => a + (g.mem || 0), 0);
  const segments = shown.map((g, i) => ({ label: g.name || `ID ${g.vmid}`, value: g.mem || 0, color: SERIES[i] }));
  if (rest > 0) segments.push({ label: `${top.length - 6} more`, value: rest, color: 'var(--muted)' });
  const cpuTop = [...running].sort((a, b) => (b.cpu || 0) * b.maxcpu - (a.cpu || 0) * a.maxcpu).slice(0, 4);
  return (
    <div className="panel-grid">
      <div className="panel panel-split">
        <Ring label="running" value={pct(running.length, all.length)} text={`${running.length}/${all.length}`} size={118} tone="scope" />
        <div>
          <div className="panel-title">Busiest right now</div>
          <ul className="list">
            {cpuTop.map((g) => (
              <li key={g.id}>
                <span style={{ width: 120, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{g.name || g.vmid}</span>
                <span className="grow"><Meter compact metric="cpu" value={(g.cpu || 0) * 100} text={`${((g.cpu || 0) * 100).toFixed(0)}% of ${g.maxcpu} cores`} /></span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="panel">
        <div className="panel-title">Who is using the host's memory</div>
        <StackBar segments={segments} total={hostMem || undefined} format={bytes} freeLabel="Not used by guests" />
      </div>
    </div>
  );
}

function GuestCharts({ base }) {
  const st = useLive(() => pve.get(`${base}/rrddata`, { timeframe: 'hour' }), [base], 30000);
  const d = st.data || [];
  const t = d.map((x) => x.time * 1000);
  return (
    <div className="panel-grid two">
      <div className="panel"><AreaChart title="Processor, last hour" times={t} max={100} format={(v) => `${v.toFixed(0)}%`} series={[{ name: 'Processor', color: 'var(--m-cpu)', values: d.map((x) => (x.cpu != null ? x.cpu * 100 : null)) }]} /></div>
      <div className="panel"><AreaChart title="Memory, last hour" times={t} max={d.length ? Math.max(...d.map((x) => x.maxmem || 0)) || undefined : undefined} format={bytes} series={[{ name: 'Memory', color: 'var(--m-mem)', values: d.map((x) => x.mem) }]} /></div>
      <div className="panel"><AreaChart title="Network, last hour" times={t} format={rate} series={[{ name: 'In', color: 'var(--m-net-in)', values: d.map((x) => x.netin) }, { name: 'Out', color: 'var(--m-net-out)', values: d.map((x) => x.netout) }]} /></div>
      <div className="panel"><AreaChart title="Disk activity, last hour" times={t} format={rate} series={[{ name: 'Read', color: 'var(--m-io-r)', values: d.map((x) => x.diskread) }, { name: 'Write', color: 'var(--m-io-w)', values: d.map((x) => x.diskwrite) }]} /></div>
    </div>
  );
}

/* ---------- Guest detail ---------- */

export function Guest({ node, kind, vmid }) {
  const ui = useUI();
  const [tab, setTab] = useState('summary');
  const status = useContext(StatusCtx);
  const consoleUrl = `${status.proxmox.url}/?console=${kind === 'qemu' ? 'kvm' : 'lxc'}&novnc=1&vmid=${vmid}&node=${node}${kind === 'qemu' ? '' : '&xtermjs=1'}`;
  const base = `/nodes/${node}/${kind}/${vmid}`;
  const st = useLive(async () => {
    const [cur, cfg] = await Promise.all([pve.get(`${base}/status/current`), pve.get(`${base}/config`)]);
    return { cur, cfg };
  }, [base], 5000);
  const cur = st.data && st.data.cur;
  const cfg = st.data && st.data.cfg;
  const g = cur ? { ...cur, node, type: kind, vmid, name: cur.name || (cfg && (cfg.name || cfg.hostname)) } : null;
  const name = g ? g.name || `${KIND_SHORT[kind]} ${vmid}` : `${KIND_SHORT[kind]} ${vmid}`;
  const a = g ? powerActions(ui, g, st.reload) : null;

  const remove = async () => {
    const ok = await ui.confirm({
      title: `Delete ${name}?`,
      body: `This permanently deletes the ${KIND[kind].toLowerCase()} and all of its disks. Backups of it are kept.`,
      warning: 'There is no undo. If you are not sure, take a backup first.',
      typed: String(vmid),
      action: 'Delete forever',
      danger: true,
    });
    if (!ok) return;
    const done = await ui.act(async () => {
      const upid = await pve.del(base, { purge: 1 });
      await waitTask(node, upid);
    }, `${name} deleted`);
    if (done) window.location.hash = '/pve/guests';
  };

  return (
    <Page
      scope="pve"
      crumb={<a href="#/pve/guests">Virtual machines & containers</a>}
      eyebrow={<span className="eyebrow-kind"><KindBadge type={kind} label={false} /> {kind === 'qemu' ? 'Virtual machine' : 'LXC container'} · ID {vmid}</span>}
      title={name}
      actions={
        g &&
        (g.status === 'running' ? (
          <>
            {status.shell && <Btn kind="primary" onClick={() => ui.view({ title: `${kind === 'lxc' ? 'Shell' : 'Serial console'}: ${name}`, content: <><Term params={{ target: 'pve', kind, node, vmid }} />{kind === 'qemu' && <p className="muted small" style={{ marginTop: 8 }}>A virtual machine only answers here if it has a serial port set up. For its normal screen use "Screen in Proxmox".</p>}</> })}>{kind === 'lxc' ? 'Shell' : 'Serial console'}</Btn>}
            <a className="btn" href={consoleUrl} target="_blank" rel="noreferrer noopener" title="Opens the screen of this machine in Proxmox (you sign in to Proxmox there)">Screen in Proxmox</a>
            <Btn onClick={a.reboot}>Restart</Btn>
            <Btn onClick={a.shutdown}>Shut down</Btn>
            <Btn kind="danger" onClick={a.stop}>Force stop</Btn>
          </>
        ) : (
          <>
            <Btn kind="primary" onClick={a.start}>Start</Btn>
            <Btn kind="danger" onClick={remove}>Delete</Btn>
          </>
        ))
      }
    >
      <Loading state={st}>
        {g && (
          <>
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                ['summary', 'Summary'],
                ['snapshots', 'Snapshots'],
                ['backups', 'Backups'],
                ['settings', 'Resources & disks'],
                ['options', 'Options'],
              ]}
            />
            {tab === 'summary' && <GuestSummary g={g} cfg={cfg} base={base} />}
            {tab === 'snapshots' && <GuestSnapshots g={g} base={base} />}
            {tab === 'backups' && <GuestBackups g={g} />}
            {tab === 'settings' && <GuestSettings g={g} cfg={cfg} base={base} reload={st.reload} />}
            {tab === 'options' && <GuestOptions g={g} cfg={cfg} base={base} reload={st.reload} />}
          </>
        )}
      </Loading>
    </Page>
  );
}

function GuestSummary({ g, cfg, base }) {
  const running = g.status === 'running';
  const facts = [
    ['Processor cores', cfg.cores || g.cpus],
    ['Memory', bytes(g.maxmem)],
    g.type === 'lxc' ? ['Swap', cfg.swap != null ? `${cfg.swap} MB` : null] : null,
    ['Disk size', g.maxdisk ? bytes(g.maxdisk) : null],
    ['Starts with the host', Number(cfg.onboot) ? 'Yes' : 'No'],
    ['Runs', OS_WORDS[cfg.ostype] || cfg.ostype],
    ['Host', g.node],
    ['Tags', cfg.tags],
    ['Notes', cfg.description],
  ].filter((x) => x && x[1] != null && x[1] !== '');
  return (
    <>
      <div className="panel guest-top" style={{ marginBottom: 16 }}>
        <div className="guest-state">
          <KindBadge type={g.type} />
          <Status tone={guestTone(g)}>{guestWord(g)}</Status>
          <div className="muted small">{running ? `for ${duration(g.uptime)}` : 'Not using any processor or memory'}</div>
        </div>
        {running && (
          <div className="rings" style={{ padding: 0, gap: 14 }}>
            <Ring label="Processor" value={(g.cpu || 0) * 100} sub={`${g.cpus} cores`} size={112} />
            <Ring label="Memory" value={pct(g.mem, g.maxmem)} sub={`${bytes(g.mem)} / ${bytes(g.maxmem)}`} size={112} />
            {g.type === 'lxc' && g.maxdisk ? <Ring label="Disk" value={pct(g.disk, g.maxdisk)} sub={`${bytes(g.disk)} / ${bytes(g.maxdisk)}`} size={112} /> : null}
          </div>
        )}
        <dl className="guest-facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
      {running && <GuestCharts base={base} />}
    </>
  );
}

function GuestSnapshots({ g, base }) {
  const ui = useUI();
  const st = useLive(() => pve.get(`${base}/snapshot`), [base], 10000);
  const rows = (st.data || []).filter((s) => s.name !== 'current').sort((a, b) => (b.snaptime || 0) - (a.snaptime || 0));
  const name = g.name || g.vmid;

  const create = async () => {
    const fields = [
      { name: 'snapname', label: 'Snapshot name', required: true, value: `before-change-${new Date().toISOString().slice(0, 10)}`, help: 'Letters, numbers, dashes and underscores. Must start with a letter.' },
      { name: 'description', label: 'Note (optional)', placeholder: 'Why you took it' },
    ];
    if (g.type === 'qemu' && g.status === 'running') fields.push({ name: 'vmstate', type: 'checkbox', label: 'Include memory', help: 'Also saves what is running right now, so a rollback resumes exactly here. Slower and larger.' });
    const v = await ui.ask({ title: `Take a snapshot of ${name}`, body: 'A snapshot is a save point. You can roll back to it later if a change goes wrong.', fields, action: 'Take snapshot' });
    if (!v) return;
    const body = { snapname: v.snapname.trim() };
    if (v.description) body.description = v.description;
    if (v.vmstate) body.vmstate = 1;
    await ui.act(async () => waitTask(g.node, await pve.post(`${base}/snapshot`, body)), 'Snapshot taken');
    st.reload();
  };
  const rollback = async (s) => {
    const ok = await ui.confirm({
      title: `Roll back to "${s.name}"?`,
      body: `${name} goes back to exactly how it was on ${when(s.snaptime)}.`,
      warning: 'Everything changed inside it since then is lost.',
      action: 'Roll back',
      danger: true,
    });
    if (!ok) return;
    await ui.act(async () => waitTask(g.node, await pve.post(`${base}/snapshot/${enc(s.name)}/rollback`)), `Rolled back to ${s.name}`);
    st.reload();
  };
  const remove = async (s) => {
    const ok = await ui.confirm({ title: `Delete snapshot "${s.name}"?`, body: 'Only the save point is removed. The machine itself is not touched.', action: 'Delete snapshot', danger: true });
    if (!ok) return;
    await ui.act(async () => waitTask(g.node, await pve.del(`${base}/snapshot/${enc(s.name)}`)), 'Snapshot deleted');
    st.reload();
  };

  return (
    <Section title="Snapshots" hint="Save points stored next to the disk. Fast to take and to roll back, but they are not backups: if the storage dies, they go with it." actions={<Btn kind="primary" onClick={create}>Take snapshot</Btn>}>
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(s) => s.name}
          empty="No snapshots yet"
          emptyHint="Take one before you change something risky."
          cols={[
            { key: 'name', head: 'Name', cls: 'name', cell: (s) => (<>{s.name}{s.description && <span className="sub">{s.description}</span>}</>) },
            { key: 'time', head: 'Taken', cell: (s) => when(s.snaptime) },
            { key: 'ram', head: 'Memory', cell: (s) => (s.vmstate ? 'Included' : '-') },
            { key: 'act', head: '', right: true, cell: (s) => (<div className="row-actions"><Btn sm onClick={() => rollback(s)}>Roll back</Btn><Btn sm kind="danger" onClick={() => remove(s)}>Delete</Btn></div>) },
          ]}
        />
      </Loading>
    </Section>
  );
}

async function backupStores(node) {
  const res = await pve.get('/cluster/resources', { type: 'storage' });
  return res.filter((s) => s.node === node && String(s.content || '').split(',').includes('backup') && s.status === 'available');
}

function GuestBackups({ g }) {
  const ui = useUI();
  const st = useLive(async () => {
    const stores = await backupStores(g.node);
    const lists = await Promise.all(
      stores.map((s) => pve.get(`/nodes/${g.node}/storage/${s.storage}/content`, { content: 'backup', vmid: g.vmid }).then((l) => l.map((x) => ({ ...x, storage: s.storage })), () => []))
    );
    return { stores, backups: lists.flat().sort((a, b) => (b.ctime || 0) - (a.ctime || 0)) };
  }, [g.node, g.vmid], 20000);
  const name = g.name || g.vmid;

  const backup = async () => {
    const stores = (st.data && st.data.stores) || [];
    if (!stores.length) return ui.toast('No storage on this host accepts backups. Add one in Proxmox first.', 'bad');
    const v = await ui.ask({
      title: `Back up ${name} now`,
      body: 'Makes a full copy you can restore from, stored away from the machine itself.',
      fields: [
        { name: 'storage', label: 'Save the backup to', type: 'select', value: stores[0].storage, options: stores.map((s) => [s.storage, `${s.storage} (${bytes(s.maxdisk - s.disk)} free)`]) },
        { name: 'mode', label: 'How', type: 'select', value: 'snapshot', options: [['snapshot', 'Keep it running (recommended)'], ['suspend', 'Pause briefly for a more consistent copy'], ['stop', 'Shut it down, back up, start again (most consistent)']] },
      ],
      action: 'Start backup',
    });
    if (!v) return;
    await ui.act(() => pve.post(`/nodes/${g.node}/vzdump`, { vmid: String(g.vmid), storage: v.storage, mode: v.mode, compress: 'zstd' }), 'Backup started. Follow it under Activity.');
  };

  return (
    <Section title="Backups" hint="Full copies kept on backup storage. Restoring one is done from Proxmox itself for now." actions={<Btn kind="primary" onClick={backup}>Back up now</Btn>}>
      <Loading state={st}>
        <Table
          rows={st.data && st.data.backups}
          rowKey={(b) => b.volid}
          empty="No backups of this one yet"
          cols={[
            { key: 'ctime', head: 'Taken', cls: 'name', cell: (b) => (<>{when(b.ctime)}<span className="sub">{ago(b.ctime)}</span></>) },
            { key: 'storage', head: 'Stored on' },
            { key: 'size', head: 'Size', cls: 'num', right: true, cell: (b) => bytes(b.size) },
            { key: 'notes', head: 'Note', cell: (b) => b.notes || <span className="muted">-</span> },
            { key: 'ver', head: 'Verified', cell: (b) => (b.verification ? <Status tone={b.verification.state === 'ok' ? 'good' : 'bad'}>{b.verification.state === 'ok' ? 'Passed' : 'Failed'}</Status> : <span className="muted">-</span>) },
          ]}
        />
      </Loading>
    </Section>
  );
}

// "local-lvm:vm-101-disk-0,iothread=1,size=16G" -> { storage, volume, size, opts }
function parseDisk(slot, value) {
  const [vol, ...rest] = String(value).split(',');
  const opts = Object.fromEntries(rest.map((kv) => { const k = kv.indexOf('='); return k < 0 ? [kv, true] : [kv.slice(0, k), kv.slice(k + 1)]; }));
  const c = vol.indexOf(':');
  const kind = /^(rootfs)$/.test(slot) ? 'System disk' : /^mp\d+$/.test(slot) ? 'Extra storage' : /^efidisk/.test(slot) ? 'Firmware settings' : /^tpmstate/.test(slot) ? 'Security chip (TPM)' : /^unused/.test(slot) ? 'Detached disk' : 'Disk';
  return { slot, storage: c > 0 ? vol.slice(0, c) : '', volume: c > 0 ? vol.slice(c + 1) : vol, size: opts.size || '', mp: opts.mp || '', kind, cdrom: opts.media === 'cdrom', passthrough: c < 0 || vol.startsWith('/') };
}

function GuestSettings({ g, cfg, base, reload }) {
  const ui = useUI();
  const isCt = g.type === 'lxc';
  const name = g.name || g.vmid;

  const edit = async () => {
    const fields = [
      { name: 'name', label: isCt ? 'Hostname' : 'Name', value: (isCt ? cfg.hostname : cfg.name) || '', required: true },
      { name: 'cores', label: 'Processor cores', type: 'number', min: 1, value: cfg.cores || 1, required: true, help: isCt ? undefined : cfg.sockets > 1 ? `This machine has ${cfg.sockets} processor sockets, so it sees ${cfg.sockets} x this number.` : undefined },
      { name: 'cpulimit', label: 'Processor limit (optional)', type: 'number', min: 0, value: cfg.cpulimit || '', placeholder: 'No limit', help: 'How many cores worth of processor time it may use in total. 0.5 means half of one core. Leave empty for no limit.' },
      { name: 'memory', label: 'Memory (MB)', type: 'number', min: 16, value: parseInt(cfg.memory, 10) || 512, required: true, help: '1024 MB is 1 GB.' },
    ];
    if (isCt) fields.push({ name: 'swap', label: 'Swap (MB)', type: 'number', min: 0, value: cfg.swap ?? 0, help: 'Disk space used as overflow memory. 0 switches it off.' });
    else fields.push({ name: 'balloon', label: 'Minimum memory (MB, optional)', type: 'number', min: 0, value: cfg.balloon || '', placeholder: 'Same as memory', help: 'If set lower than Memory, Proxmox may take memory back from the machine down to this amount when the host runs short.' });
    fields.push({ name: 'onboot', type: 'checkbox', label: 'Start automatically when the host boots', value: !!Number(cfg.onboot) });
    const v = await ui.ask({ title: `Resources for ${name}`, body: isCt ? 'Container changes apply straight away.' : 'Core and memory changes on a running virtual machine apply after its next full shutdown and start.', fields });
    if (!v) return;
    const body = { cores: Number(v.cores), onboot: v.onboot ? 1 : 0 };
    const del = [];
    if (v.cpulimit === '' || Number(v.cpulimit) === 0) { if (cfg.cpulimit) del.push('cpulimit'); } else body.cpulimit = Number(v.cpulimit);
    if (isCt) {
      body.hostname = v.name.trim();
      body.memory = Number(v.memory);
      body.swap = Number(v.swap || 0);
    } else {
      body.name = v.name.trim();
      body.memory = String(v.memory);
      if (v.balloon === '') { if (cfg.balloon != null) del.push('balloon'); } else body.balloon = Math.min(Number(v.balloon), Number(v.memory));
    }
    if (del.length) body.delete = del.join(',');
    await ui.act(() => pve.put(`${base}/config`, body), 'Resources saved');
    reload();
  };

  const disks = Object.entries(cfg).filter(([k]) => /^(rootfs|mp\d+|scsi\d+|virtio\d+|sata\d+|ide\d+|efidisk\d+|tpmstate\d+|unused\d+)$/.test(k)).map(([k, v]) => parseDisk(k, v)).filter((d) => !d.cdrom);
  const growable = (d) => !d.passthrough && !/^(efidisk|tpmstate|unused)/.test(d.slot);

  const grow = async (d) => {
    const v = await ui.ask({
      title: `Make ${d.slot} of ${name} bigger`,
      body: `It is ${d.size || 'an unknown size'} now. Disks can only grow, never shrink, so add what you need rather than a lot extra.`,
      fields: [{ name: 'add', label: 'Add how many GB', type: 'number', min: 1, required: true, value: 8, help: isCt ? 'The container sees the extra space right away.' : 'The virtual machine sees a bigger disk, but the system inside it still has to extend its partition and filesystem to use the new space.' }],
      action: 'Grow disk',
    });
    if (!v) return;
    const add = Math.floor(Number(v.add));
    if (!(add >= 1)) return ui.toast('Enter a whole number of GB, 1 or more.', 'bad');
    const ok = await ui.confirm({ title: `Add ${add} GB to ${d.slot}?`, body: `${d.slot} on ${d.storage} grows from ${d.size || '?'} by ${add} GB.`, warning: 'This cannot be undone: a disk cannot be made smaller again.', action: `Add ${add} GB` });
    if (!ok) return;
    await ui.act(async () => waitTask(g.node, await pve.put(`${base}/resize`, { disk: d.slot, size: `+${add}G` }), 300000), `${d.slot} is now ${add} GB bigger`);
    reload();
  };
  const move = async (d) => {
    let cx;
    try {
      cx = await createContext(ui);
    } catch (e) {
      return ui.toast(e.message, 'bad');
    }
    const targets = cx.diskOptions(isCt ? 'rootdir' : 'images').filter(([st]) => st !== d.storage);
    if (!targets.length) return ui.toast('There is no other storage on this host that can hold this disk.', 'bad');
    const v = await ui.ask({
      title: `Move ${d.slot} of ${name} to other storage`,
      body: `It is on ${d.storage} now. Proxmox copies it to the storage you pick.${!isCt && g.status === 'running' ? ' The virtual machine keeps running while it copies.' : ''}`,
      fields: [
        { name: 'storage', label: 'Move it to', type: 'select', value: targets[0][0], options: targets },
        { name: 'delete', type: 'checkbox', label: 'Remove the original after a successful copy', value: true, help: 'If you leave this off, the old copy stays as a detached disk that still takes up space.' },
      ],
      action: 'Move disk',
    });
    if (!v) return;
    if (isCt && g.status === 'running') return ui.toast('Shut the container down first: its disks can only be moved while it is stopped.', 'bad');
    await ui.act(() => (isCt ? pve.post(`${base}/move_volume`, { volume: d.slot, storage: v.storage, delete: v.delete ? 1 : 0 }) : pve.post(`${base}/move_disk`, { disk: d.slot, storage: v.storage, delete: v.delete ? 1 : 0 })), 'Move started. Follow it under Activity; big disks take a while.');
    setTimeout(reload, 2500);
  };
  const add = async () => {
    let cx;
    try {
      cx = await createContext(ui);
    } catch (e) {
      return ui.toast(e.message, 'bad');
    }
    const targets = cx.diskOptions(isCt ? 'rootdir' : 'images');
    if (!targets.length) return ui.toast('No storage on this host can hold a new disk.', 'bad');
    const fields = [
      { name: 'size', label: 'Size (GB)', type: 'number', min: 1, required: true, value: 32 },
      { name: 'storage', label: 'Keep it on', type: 'select', value: targets[0][0], options: targets },
    ];
    if (isCt) fields.push({ name: 'mp', label: 'Where it appears inside the container', required: true, value: '/mnt/data', help: 'A folder path. The container sees the new space there.' });
    const v = await ui.ask({ title: `Add a disk to ${name}`, body: isCt ? 'Adds extra storage to the container, separate from its system disk.' : 'Adds a second, empty disk. The system inside the virtual machine still has to format it before use.', fields, action: 'Add disk' });
    if (!v) return;
    const size = Math.floor(Number(v.size));
    if (!(size >= 1)) return ui.toast('Enter a whole number of GB, 1 or more.', 'bad');
    const used = new Set(Object.keys(cfg));
    let slot = null;
    for (let n = 0; n < 30 && !slot; n++) if (!used.has(isCt ? `mp${n}` : `scsi${n}`)) slot = isCt ? `mp${n}` : `scsi${n}`;
    if (!slot) return ui.toast('This machine has no free disk slot left.', 'bad');
    if (isCt && !/^\/[\w./-]+$/.test(v.mp.trim())) return ui.toast('The path must start with / and contain no spaces.', 'bad');
    const value = isCt ? `${v.storage}:${size},mp=${v.mp.trim()}` : `${v.storage}:${size},discard=on,iothread=1`;
    await ui.act(() => pve.put(`${base}/config`, { [slot]: value }), `Added a ${size} GB disk as ${slot}`);
    reload();
  };

  const nets = Object.entries(cfg).filter(([k]) => /^net\d+$/.test(k));
  return (
    <>
      <Section title="Processor and memory" actions={<Btn kind="primary" onClick={edit}>Change</Btn>}>
        <Facts
          items={[
            [isCt ? 'Hostname' : 'Name', isCt ? cfg.hostname : cfg.name],
            ['Processor cores', cfg.sockets > 1 ? `${cfg.cores} x ${cfg.sockets} sockets` : cfg.cores],
            ['Processor limit', cfg.cpulimit ? `${cfg.cpulimit} cores worth` : 'None'],
            ['Memory', cfg.memory ? `${parseInt(cfg.memory, 10)} MB` : null],
            isCt ? ['Swap', cfg.swap != null ? `${cfg.swap} MB` : null] : ['Minimum memory', cfg.balloon ? `${cfg.balloon} MB` : 'Same as memory'],
            ['Starts when the host boots', Number(cfg.onboot) ? 'Yes' : 'No'],
          ]}
        />
      </Section>
      <Section title="Disks" hint="Grow a disk when it runs out of room, move it to different storage, or add another one. Disks can never be made smaller." actions={<Btn onClick={add}>Add disk</Btn>}>
        {isCt && g.maxdisk > 0 && g.status === 'running' && (
          <div className="panel" style={{ marginBottom: 12 }}>
            <Meter label="System disk in use" metric="disk" value={pct(g.disk, g.maxdisk)} text={`${bytes(g.disk)} / ${bytes(g.maxdisk)}`} />
          </div>
        )}
        <Table
          rows={disks}
          rowKey={(d) => d.slot}
          empty="No disks"
          onContext={(d, e) => ui.menu(e, [growable(d) && { label: 'Make bigger', onClick: () => grow(d) }, !d.passthrough && !/^unused/.test(d.slot) && { label: 'Move to other storage', onClick: () => move(d) }])}
          cols={[
            { key: 'slot', head: 'Disk', cls: 'name', cell: (d) => (<>{d.kind}<span className="sub">{d.slot}{d.mp ? ` · appears at ${d.mp}` : ''}</span></>) },
            { key: 'size', head: 'Size', cls: 'num', cell: (d) => (d.size ? d.size.replace(/([KMGT])$/, ' $1B') : '-') },
            { key: 'storage', head: 'Stored on', cell: (d) => (d.passthrough ? <span className="muted">Passed through from the host</span> : d.storage) },
            { key: 'vol', head: 'Volume', cls: 'mono', cell: (d) => d.volume },
            {
              key: 'act', head: '', right: true,
              cell: (d) => (
                <div className="row-actions">
                  {growable(d) && <Btn sm onClick={() => grow(d)}>Make bigger</Btn>}
                  {!d.passthrough && !/^unused/.test(d.slot) && <Btn sm onClick={() => move(d)}>Move</Btn>}
                </div>
              ),
            },
          ]}
        />
      </Section>
      <Section title="Network" hint="Shown for reference.">
        <Table rows={nets} rowKey={(d) => d[0]} empty="No network cards" cols={[{ key: 'k', head: 'Card', cls: 'name', cell: (d) => d[0] }, { key: 'v', head: 'Definition', cls: 'mono', cell: (d) => String(d[1]) }]} />
      </Section>
    </>
  );
}

const kv = (str) => Object.fromEntries(String(str || '').split(',').filter(Boolean).map((p) => { const k = p.indexOf('='); return k < 0 ? [p, '1'] : [p.slice(0, k), p.slice(k + 1)]; }));
const yes = (v) => (Number(v) ? 'Yes' : 'No');

function GuestOptions({ g, cfg, base, reload }) {
  const ui = useUI();
  const isCt = g.type === 'lxc';
  const name = g.name || g.vmid;
  const startup = kv(cfg.startup);
  const features = kv(cfg.features);
  const agentOn = /(^1$|enabled=1)/.test(String(cfg.agent || ''));

  const edit = async () => {
    const fields = [
      { name: 'onboot', type: 'checkbox', label: 'Start at boot', value: !!Number(cfg.onboot), help: 'Start this automatically whenever the Proxmox host starts.' },
      { name: 'order', label: 'Start order (optional)', type: 'number', min: 0, value: startup.order && startup.order !== 'any' ? startup.order : '', placeholder: 'Any', help: 'Lower numbers start first and shut down last. Leave empty if the order does not matter.' },
      { name: 'up', label: 'Wait after starting (seconds, optional)', type: 'number', min: 0, value: startup.up || '', placeholder: 'No wait', help: 'How long Proxmox waits after starting this one before starting the next.' },
      { name: 'protection', type: 'checkbox', label: 'Protection', value: !!Number(cfg.protection), help: 'Blocks deleting it or removing its disks until you switch this off again.' },
    ];
    if (isCt) {
      fields.push(
        { name: 'nesting', type: 'checkbox', label: 'Nesting', value: features.nesting === '1', help: 'Needed to run Docker or other containers inside this container.' },
        { name: 'keyctl', type: 'checkbox', label: 'Keyctl', value: features.keyctl === '1', help: 'Needed by Docker in unprivileged containers.' },
        { name: 'fuse', type: 'checkbox', label: 'FUSE', value: features.fuse === '1', help: 'Lets programs inside mount their own filesystems (rclone, AppImage, and similar).' }
      );
    } else {
      fields.push(
        { name: 'agent', type: 'checkbox', label: 'QEMU guest agent', value: agentOn, help: 'Turn on if the guest agent is installed inside the machine. It gives clean shutdowns, IP addresses and consistent backups.' },
        { name: 'ostype', label: 'Operating system type', type: 'select', value: cfg.ostype || 'other', options: Object.entries(OS_WORDS) }
      );
    }
    fields.push(
      { name: 'tags', label: 'Tags (optional)', value: String(cfg.tags || '').replace(/;/g, ', '), placeholder: 'media, test', help: 'Separate with commas.' },
      { name: 'description', label: 'Notes (optional)', value: cfg.description || '' }
    );
    const v = await ui.ask({ title: `Options for ${name}`, body: isCt ? 'Feature changes take effect the next time the container starts.' : 'Guest agent and system type changes take effect after the next full shutdown and start.', fields });
    if (!v) return;
    const body = { onboot: v.onboot ? 1 : 0, protection: v.protection ? 1 : 0 };
    const del = [];
    const st = { ...startup };
    if (v.order === '') delete st.order; else st.order = String(Math.floor(Number(v.order)));
    if (v.up === '') delete st.up; else st.up = String(Math.floor(Number(v.up)));
    const stStr = Object.entries(st).filter(([, x]) => x !== 'any').map(([k, x]) => `${k}=${x}`).join(',');
    if (stStr) body.startup = stStr; else if (cfg.startup) del.push('startup');
    if (isCt) {
      const f = { ...features };
      for (const k of ['nesting', 'keyctl', 'fuse']) { if (v[k]) f[k] = '1'; else delete f[k]; }
      const fStr = Object.entries(f).map(([k, x]) => `${k}=${x}`).join(',');
      if (fStr !== String(cfg.features || '')) { if (fStr) body.features = fStr; else del.push('features'); }
    } else {
      if (v.agent !== agentOn) body.agent = v.agent ? '1' : '0';
      if (v.ostype !== (cfg.ostype || 'other')) body.ostype = v.ostype;
    }
    const tags = v.tags.split(/[,;\s]+/).map((t) => t.trim()).filter(Boolean).join(';');
    if (tags !== String(cfg.tags || '')) { if (tags) body.tags = tags; else del.push('tags'); }
    if ((v.description || '') !== (cfg.description || '')) { if (v.description) body.description = v.description; else del.push('description'); }
    if (del.length) body.delete = del.join(',');
    await ui.act(() => pve.put(`${base}/config`, body), 'Options saved');
    reload();
  };

  const rows = [
    ['Start at boot', yes(cfg.onboot)],
    ['Start and shutdown order', startup.order && startup.order !== 'any' ? `Position ${startup.order}${startup.up ? `, then wait ${startup.up}s` : ''}` : startup.up ? `Any order, then wait ${startup.up}s` : 'Any order'],
    ['Protection', Number(cfg.protection) ? 'On: cannot be deleted' : 'Off'],
    ['Operating system type', OS_WORDS[cfg.ostype] || cfg.ostype || '-'],
    ...(isCt
      ? [
          ['Features', Object.keys(features).length ? Object.entries(features).filter(([, x]) => x === '1').map(([k]) => ({ nesting: 'Nesting', keyctl: 'Keyctl', fuse: 'FUSE', mknod: 'Create device nodes' }[k] || k)).join(', ') || 'None' : 'None'],
          ['Unprivileged container', yes(cfg.unprivileged), 'Fixed when the container was created'],
          ['Architecture', cfg.arch || '-', 'Fixed'],
          ['Console mode', cfg.cmode || 'tty'],
          ['Terminals (TTY count)', cfg.tty != null ? cfg.tty : 2],
        ]
      : [
          ['QEMU guest agent', agentOn ? 'Enabled' : 'Disabled'],
          ['Boot order', cfg.boot ? String(cfg.boot).replace(/^order=/, '').replace(/;/g, ', ') : 'Default'],
          ['Firmware', cfg.bios === 'ovmf' ? 'UEFI (OVMF)' : 'BIOS (SeaBIOS)'],
          ['Machine type', cfg.machine || 'Default (i440fx)'],
          ['Disk controller', cfg.scsihw || 'Default'],
          ['Processor type', cfg.cpu || 'Default'],
        ]),
    ['Tags', cfg.tags ? String(cfg.tags).replace(/;/g, ', ') : 'None'],
    ['Notes', cfg.description || 'None'],
  ];
  return (
    <Section title="Options" hint="How Proxmox treats this machine. The grayed notes mark things that cannot be changed after creation." actions={<Btn kind="primary" onClick={edit}>Change</Btn>}>
      <Table
        rows={rows}
        rowKey={(r) => r[0]}
        cols={[
          { key: 'k', head: 'Option', cls: 'name', width: '34%', cell: (r) => r[0] },
          { key: 'v', head: 'Value', cell: (r) => (<span style={{ whiteSpace: 'pre-wrap' }}>{String(r[1])}{r[2] && <span className="sub">{r[2]}</span>}</span>) },
        ]}
      />
    </Section>
  );
}

/* ---------- Storage ---------- */

const CONTENT_WORDS = { images: 'VM disks', rootdir: 'Container disks', iso: 'Install images (ISO)', vztmpl: 'Container templates', backup: 'Backups', snippets: 'Snippets', import: 'Imports' };

export function Storage() {
  const st = useLive(() => pve.get('/cluster/resources', { type: 'storage' }), [], 15000);
  const rows = (st.data || []).sort((a, b) => a.storage.localeCompare(b.storage));
  return (
    <Page scope="pve" eyebrow="Proxmox" title="Storage" lede="The places Proxmox keeps virtual disks, install images and backups. Choose one to see what is on it.">
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(s) => s.id}
          onRow={(s) => (window.location.hash = `/pve/storage/${s.node}/${s.storage}`)}
          empty="No storage found"
          cols={[
            { key: 'storage', head: 'Name', cls: 'name', cell: (s) => (<>{s.storage}<span className="sub">{s.plugintype}{s.shared ? ' · shared' : ''} · {s.node}</span></>) },
            { key: 'status', head: 'Status', cell: (s) => <Status tone={s.status === 'available' ? 'good' : 'bad'}>{s.status === 'available' ? 'Available' : 'Unavailable'}</Status> },
            { key: 'content', head: 'Holds', cell: (s) => String(s.content || '').split(',').filter(Boolean).map((c) => CONTENT_WORDS[c] || c).join(', ') },
            { key: 'use', head: 'Used', width: 240, cell: (s) => (s.maxdisk ? <Meter compact metric="disk" value={pct(s.disk, s.maxdisk)} text={`${bytes(s.disk)} / ${bytes(s.maxdisk)}`} /> : <span className="muted">-</span>) },
          ]}
        />
      </Loading>
    </Page>
  );
}

export function StorageContent({ node, storage }) {
  const ui = useUI();
  const [type, setType] = useState('all');
  const st = useLive(() => pve.get(`/nodes/${node}/storage/${storage}/content`), [node, storage], 30000);
  const all = (st.data || []).sort((a, b) => (b.ctime || 0) - (a.ctime || 0));
  const types = [...new Set(all.map((x) => x.content))];
  const rows = all.filter((x) => type === 'all' || x.content === type);
  const remove = async (v) => {
    const short = v.volid.split('/').pop();
    const ok = await ui.confirm({ title: 'Delete this file?', body: short, warning: v.content === 'images' || v.content === 'rootdir' ? 'This is a disk that may belong to a virtual machine or container.' : 'There is no undo.', typed: v.content === 'backup' || v.content === 'images' || v.content === 'rootdir' ? 'delete' : undefined, action: 'Delete', danger: true });
    if (!ok) return;
    await ui.act(async () => waitTask(node, await pve.del(`/nodes/${node}/storage/${storage}/content/${enc(v.volid)}`)), 'Deleted');
    st.reload();
  };
  return (
    <Page scope="pve" crumb={<a href="#/pve/storage">Storage</a>} eyebrow={`Storage on ${node}`} title={storage}>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="Type">
          {['all', ...types].map((t) => (
            <button key={t} type="button" aria-pressed={type === t} onClick={() => setType(t)}>
              {t === 'all' ? `Everything ${all.length}` : CONTENT_WORDS[t] || t}
            </button>
          ))}
        </div>
      </div>
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(v) => v.volid}
          empty="Nothing stored here"
          cols={[
            { key: 'volid', head: 'File', cls: 'name', cell: (v) => (<>{v.volid.split(/[:/]/).pop()}<span className="sub">{CONTENT_WORDS[v.content] || v.content}{v.vmid ? ` · ID ${v.vmid}` : ''}{v.notes ? ` · ${v.notes}` : ''}</span></>) },
            { key: 'format', head: 'Format' },
            { key: 'ctime', head: 'Created', cell: (v) => (v.ctime ? when(v.ctime) : '-') },
            { key: 'size', head: 'Size', cls: 'num', right: true, cell: (v) => bytes(v.size) },
            { key: 'act', head: '', right: true, cell: (v) => (v.content === 'images' || v.content === 'rootdir' ? null : <Btn sm kind="danger" onClick={() => remove(v)}>Delete</Btn>) },
          ]}
        />
      </Loading>
    </Page>
  );
}

/* ---------- Backups ---------- */

export function Backups() {
  const ui = useUI();
  const { node, nodes, setPicked } = usePickedNode();
  const jobs = useLive(() => pve.get('/cluster/backup'), [], 30000);
  const recent = useLive(() => (node ? pve.get(`/nodes/${node}/tasks`, { typefilter: 'vzdump', limit: 15, source: 'all' }) : Promise.resolve([])), [node], 15000);
  const toggle = async (j, on) => {
    await ui.act(() => pve.put(`/cluster/backup/${enc(j.id)}`, { enabled: on ? 1 : 0 }), on ? 'Schedule switched on' : 'Schedule switched off');
    jobs.reload();
  };
  return (
    <Page scope="pve" eyebrow="Proxmox" title="Backups" lede="Scheduled backups copy your virtual machines and containers to backup storage, so you can get them back after a mistake or a dead disk." actions={<NodePicker nodes={nodes} value={node} onChange={setPicked} />}>
      <Section title="Schedules" hint="To back up one machine right now, open it and use its Backups tab.">
        <Loading state={jobs}>
          <Table
            rows={jobs.data}
            rowKey={(j) => j.id}
            empty="No backup schedule"
            emptyHint="Nothing is being backed up automatically. Create a schedule in Proxmox under Datacenter, Backup."
            cols={[
              { key: 'what', head: 'Backs up', cls: 'name', cell: (j) => (<>{Number(j.all) ? 'Everything' : j.vmid ? `IDs ${j.vmid}` : j.pool ? `Pool ${j.pool}` : '-'}{j.exclude && <span className="sub">except {j.exclude}</span>}{j.comment && <span className="sub">{j.comment}</span>}</>) },
              { key: 'schedule', head: 'When', cell: (j) => (<>{j.schedule}<span className="sub">{j['next-run'] ? `next ${when(j['next-run'])}` : ''}</span></>) },
              { key: 'storage', head: 'To' },
              { key: 'mode', head: 'How', cell: (j) => ({ snapshot: 'While running', suspend: 'Brief pause', stop: 'Stop and start' }[j.mode] || j.mode) },
              { key: 'keep', head: 'Keeps', cell: (j) => j['prune-backups'] || <span className="muted">storage default</span> },
              { key: 'on', head: 'On', right: true, cell: (j) => <Switch label="Schedule enabled" checked={j.enabled == null || Number(j.enabled) === 1} onChange={(v) => toggle(j, v)} /> },
            ]}
          />
        </Loading>
      </Section>
      <Section title="Recent backup runs">
        <Loading state={recent}>
          <TaskTable node={node} rows={recent.data} empty="No backup has run recently" />
        </Loading>
      </Section>
    </Page>
  );
}

/* ---------- Tasks ---------- */

const TASK_WORDS = {
  resize: 'Grow disk', qmmove: 'Move disk', move_volume: 'Move disk', vzdump: 'Backup', qmstart: 'Start VM', qmstop: 'Stop VM', qmshutdown: 'Shut down VM', qmreboot: 'Restart VM', qmsnapshot: 'Snapshot VM', qmrollback: 'Roll back VM', qmdelsnapshot: 'Delete VM snapshot', qmdestroy: 'Delete VM', qmcreate: 'Create VM', qmrestore: 'Restore VM',
  vzstart: 'Start container', vzstop: 'Stop container', vzshutdown: 'Shut down container', vzreboot: 'Restart container', vzsnapshot: 'Snapshot container', vzrollback: 'Roll back container', vzdelsnapshot: 'Delete container snapshot', vzdestroy: 'Delete container', vzcreate: 'Create container', vzrestore: 'Restore container',
  aptupdate: 'Check for updates', startall: 'Start all at boot', stopall: 'Stop all', vncproxy: 'Console opened', termproxy: 'Console opened', vncshell: 'Shell opened', srvrestart: 'Restart service', imgdel: 'Delete file', download: 'Download', garbage_collection: 'Garbage collection',
};

function taskTone(t) {
  if (!t.endtime) return 'warn';
  return t.status === 'OK' || /^WARNINGS/.test(t.status || '') ? 'good' : 'bad';
}

function TaskLog({ node, upid }) {
  const st = useLive(() => pve.get(`/nodes/${node}/tasks/${enc(upid)}/log`, { limit: 2000 }), [upid], 3000);
  return <Loading state={st}><pre className="log">{(st.data || []).map((l) => l.t).join('\n') || 'No output.'}</pre></Loading>;
}

function TaskTable({ node, rows, empty }) {
  const ui = useUI();
  return (
    <Table
      rows={rows}
      rowKey={(t) => t.upid}
      onRow={(t) => ui.view({ title: `${TASK_WORDS[t.type] || t.type}${t.id ? ` · ${t.id}` : ''}`, content: <TaskLog node={t.node || node} upid={t.upid} /> })}
      empty={empty || 'Nothing has happened yet'}
      cols={[
        { key: 'type', head: 'What', cls: 'name', cell: (t) => (<>{TASK_WORDS[t.type] || t.type}{t.id && <span className="sub">ID {t.id}</span>}</>) },
        { key: 'status', head: 'Result', cell: (t) => <Status tone={taskTone(t)}>{!t.endtime ? 'Running' : taskTone(t) === 'good' ? 'Done' : 'Failed'}</Status> },
        { key: 'detail', head: 'Detail', cell: (t) => (t.endtime && taskTone(t) === 'bad' ? t.status : <span className="muted">-</span>) },
        { key: 'user', head: 'By', cell: (t) => t.user },
        { key: 'start', head: 'Started', cell: (t) => when(t.starttime) },
        { key: 'dur', head: 'Took', cls: 'num', right: true, cell: (t) => (t.endtime ? duration(t.endtime - t.starttime) : '…') },
      ]}
    />
  );
}

export function Tasks() {
  const { node, nodes, setPicked } = usePickedNode();
  const [onlyErr, setOnlyErr] = useState(false);
  const st = useLive(() => (node ? pve.get(`/nodes/${node}/tasks`, { limit: 100, source: 'all', ...(onlyErr ? { errors: 1 } : {}) }) : Promise.resolve([])), [node, onlyErr], 5000);
  return (
    <Page scope="pve" eyebrow="Proxmox" title="Activity" lede="Everything Proxmox has been asked to do, newest first. Choose a line to read its full log." actions={<NodePicker nodes={nodes} value={node} onChange={setPicked} />}>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="Filter">
          <button type="button" aria-pressed={!onlyErr} onClick={() => setOnlyErr(false)}>Everything</button>
          <button type="button" aria-pressed={onlyErr} onClick={() => setOnlyErr(true)}>Failures only</button>
        </div>
      </div>
      <Loading state={st}>
        <TaskTable node={node} rows={st.data} />
      </Loading>
    </Page>
  );
}

function Changelog({ node, name, version }) {
  const st = useLive(() => pve.get(`/nodes/${node}/apt/changelog`, { name, version }), [name], 0);
  return <Loading state={st}><pre className="log">{st.data || 'No changelog available.'}</pre></Loading>;
}

/* ---------- Node ---------- */

export function Node() {
  const ui = useUI();
  const { node, nodes, setPicked } = usePickedNode();
  const st = useLive(() => (node ? pve.get(`/nodes/${node}/status`) : Promise.resolve(null)), [node], 6000);
  const upd = useLive(() => (node ? pve.get(`/nodes/${node}/apt/update`) : Promise.resolve([])), [node], 0);
  const svc = useLive(() => (node ? pve.get(`/nodes/${node}/services`) : Promise.resolve([])), [node], 20000);
  const s = st.data;
  const hist = useLive(() => (node ? pve.get(`/nodes/${node}/rrddata`, { timeframe: 'hour' }) : Promise.resolve([])), [node], 30000);
  const rr = hist.data || [];
  const rt = rr.map((x) => x.time * 1000);

  const check = async () => {
    await ui.act(async () => waitTask(node, await pve.post(`/nodes/${node}/apt/update`)), 'Update list refreshed');
    upd.reload();
  };
  const power = async (command) => {
    const word = command === 'reboot' ? 'Restart' : 'Shut down';
    const ok = await ui.confirm({
      title: `${word} the Proxmox host ${node}?`,
      body: 'Every virtual machine and container on it is shut down first.',
      warning: command === 'shutdown' ? 'You will need physical access (or remote management) to switch it back on.' : 'Everything on this host is unavailable until it is back, usually a few minutes.',
      typed: node,
      action: word,
      danger: true,
    });
    if (ok) await ui.act(() => pve.post(`/nodes/${node}/status`, { command }), `${word} requested`);
  };
  const versions = useLive(() => (node ? pve.get(`/nodes/${node}/apt/versions`).catch(() => []) : Promise.resolve([])), [node], 60000);
  // A newer kernel that is installed but not running means the last update is not finished until a restart.
  const reboot = (() => {
    const list = versions.data || [];
    const runningRaw = (list.find((x) => x.RunningKernel) || {}).RunningKernel;
    if (!runningRaw) return null;
    const running = String(runningRaw).replace(/-pve.*$/, '');
    const num = (v) => v.split(/[.-]/).map(Number);
    const cmp = (a, b) => {
      const x = num(a);
      const y = num(b);
      for (let k = 0; k < Math.max(x.length, y.length); k++) if ((x[k] || 0) !== (y[k] || 0)) return (x[k] || 0) - (y[k] || 0);
      return 0;
    };
    const installed = list.map((x) => /^proxmox-kernel-(\d+\.\d+\.\d+-\d+)-pve/.exec(x.Package)).filter(Boolean).map((m) => m[1]).sort(cmp);
    const newest = installed[installed.length - 1];
    return newest && cmp(newest, running) > 0 ? { running, newest } : null;
  })();
  const status = useContext(StatusCtx);
  const installUpdates = async () => {
    const n = (upd.data || []).length;
    const ok = await ui.confirm({
      title: `Install ${n} update${n === 1 ? '' : 's'} on ${node}?`,
      body: 'This opens the Proxmox upgrade console in a new tab. Sign in to Proxmox if it asks, then press Y and Enter when it asks to continue. Running machines keep running while packages install.',
      warning: (upd.data || []).some((p) => /kernel/.test(p.Package)) ? 'This update includes a new kernel. It only takes effect after you restart the host; Tandem will remind you here.' : undefined,
      action: 'Open upgrade console',
    });
    if (!ok) return;
    window.open(`${status.proxmox.url}/?console=upgrade&node=${encodeURIComponent(node)}&xtermjs=1`, '_blank', 'noopener');
    ui.toast('When the console says it is finished, come back and press Check for updates.');
  };
  const restartSvc = async (x) => {
    const ok = await ui.confirm({ title: `Restart ${x.name}?`, body: x.desc, action: 'Restart service' });
    if (!ok) return;
    await ui.act(async () => waitTask(node, await pve.post(`/nodes/${node}/services/${x.service}/restart`)), `${x.name} restarted`);
    svc.reload();
  };

  return (
    <Page
      scope="pve"
      eyebrow="Proxmox"
      title="Host & updates"
      lede="The physical machine Proxmox runs on."
      actions={<><NodePicker nodes={nodes} value={node} onChange={setPicked} />{status.shell && <Btn kind="primary" onClick={() => ui.view({ title: `Shell: ${node}`, content: <Term params={{ target: 'pve', kind: 'node', node }} /> })}>Open shell</Btn>}<Btn onClick={() => power('reboot')}>Restart host</Btn><Btn kind="danger" onClick={() => power('shutdown')}>Shut down host</Btn></>}
    >
      <Loading state={st}>
        {s && (
          <>
            <div className="panel-grid">
              <div className="panel wide">
                <div className="rings" style={{ padding: 0 }}>
                  <Ring label="Processor" value={(s.cpu || 0) * 100} sub={s.cpuinfo ? `${s.cpuinfo.cpus} threads` : ''} size={118} />
                  <Ring label="Memory" value={pct(s.memory.used, s.memory.total)} sub={`${bytes(s.memory.used)} / ${bytes(s.memory.total)}`} size={118} />
                  <Ring label="System disk" value={pct(s.rootfs.used, s.rootfs.total)} sub={`${bytes(s.rootfs.used)} / ${bytes(s.rootfs.total)}`} size={118} />
                </div>
              </div>
              <div className="panel"><AreaChart title="Processor, last hour" times={rt} max={100} format={(v) => `${v.toFixed(0)}%`} series={[{ name: 'Processor', color: 'var(--m-cpu)', values: rr.map((x) => (x.cpu != null ? x.cpu * 100 : null)) }, { name: 'Waiting on disks', color: 'var(--m-io-w)', values: rr.map((x) => (x.iowait != null ? x.iowait * 100 : null)) }]} /></div>
              <div className="panel"><AreaChart title="Memory, last hour" times={rt} max={s.memory.total} format={bytes} series={[{ name: 'Memory', color: 'var(--m-mem)', values: rr.map((x) => x.memused) }]} /></div>
              <div className="panel"><AreaChart title="Network, last hour" times={rt} format={rate} series={[{ name: 'In', color: 'var(--m-net-in)', values: rr.map((x) => x.netin) }, { name: 'Out', color: 'var(--m-net-out)', values: rr.map((x) => x.netout) }]} /></div>
            </div>
            <Facts
              items={[
                ['Name', node],
                ['Proxmox version', String(s.pveversion || '').split('/')[1] || s.pveversion],
                ['Kernel', s['current-kernel'] && s['current-kernel'].release],
                ['Processor', s.cpuinfo && `${s.cpuinfo.model} (${s.cpuinfo.cpus} threads)`],
                ['Running for', duration(s.uptime)],
                ['Load', s.loadavg && s.loadavg.join('  ')],
              ]}
            />
          </>
        )}
      </Loading>
      <Section
        title="Updates"
        hint="Proxmox installs updates in its own upgrade console, because some updates ask questions. Tandem shows what is waiting and what changed, opens that console for you, and tells you when a restart is needed to finish."
        actions={<><Btn onClick={check}>Check for updates</Btn>{upd.data && upd.data.length > 0 && <Btn kind="primary" onClick={installUpdates}>Install {upd.data.length} update{upd.data.length === 1 ? '' : 's'}</Btn>}</>}
      >
        {reboot && (
          <div className="panel panel-split" style={{ marginBottom: 16 }}>
            <Ring label="to finish" value={100} text="Restart" size={104} tone="warn" />
            <div>
              <h3 style={{ fontSize: 19 }}>A restart is needed to finish an update</h3>
              <p className="muted" style={{ margin: '4px 0 12px' }}>The host is running kernel {reboot.running}, and the newer {reboot.newest} is installed and waiting. Everything on this host is unavailable for a few minutes while it restarts.</p>
              <Btn onClick={() => power('reboot')}>Restart host now</Btn>
            </div>
          </div>
        )}
        <Loading state={upd}>
          <Table
            rows={upd.data}
            rowKey={(p) => p.Package}
            onRow={(p) => ui.view({ title: `What changed in ${p.Package}`, content: <Changelog node={node} name={p.Package} version={p.Version} /> })}
            empty="Up to date"
            emptyHint="No updates are waiting, as of the last check."
            cols={[
              { key: 'Package', head: 'Package', cls: 'name', cell: (p) => (<>{p.Package}<span className="sub">{p.Title}</span></>) },
              { key: 'OldVersion', head: 'Installed', cls: 'mono' },
              { key: 'Version', head: 'Available', cls: 'mono' },
              { key: 'kind', head: '', right: true, cell: (p) => (/kernel/.test(p.Package) ? <span className="tag">Needs a restart</span> : null) },
            ]}
          />
        </Loading>
      </Section>
      <Section title="Services" hint="The background programs that make Proxmox work. You should rarely need to touch these.">
        <Loading state={svc}>
          <Table
            rows={(svc.data || []).filter((x) => x['unit-state'] !== 'not-found' && x['unit-state'] !== 'masked')}
            rowKey={(x) => x.service}
            cols={[
              { key: 'name', head: 'Service', cls: 'name', cell: (x) => (<>{x.name}<span className="sub">{x.desc}</span></>) },
              { key: 'state', head: 'Status', cell: (x) => <Status tone={x.state === 'running' ? 'good' : x['unit-state'] === 'disabled' ? 'off' : 'bad'}>{x.state === 'running' ? 'Running' : x['unit-state'] === 'disabled' ? 'Off' : 'Stopped'}</Status> },
              { key: 'act', head: '', right: true, cell: (x) => (x.state === 'running' ? <Btn sm onClick={() => restartSvc(x)}>Restart</Btn> : null) },
            ]}
          />
        </Loading>
      </Section>
    </Page>
  );
}
