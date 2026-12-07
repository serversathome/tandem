import React, { useContext, useState } from 'react';
import { StatusCtx } from '../ctx.js';
import { nasDependents } from '../links.js';
import { tn } from '../api.js';
import { useLive } from '../hooks.js';
import { ago, bytes, duration, pct, toDate, when } from '../format.js';
import { Btn, Facts, Loading, Meter, Page, Search, Section, Status, Switch, Table, useUI } from '../ui.jsx';

import { AreaChart, DriveBays, Ring, SERIES, StackBar } from '../charts.jsx';
import Term from '../Term.jsx';

const rate = (v) => `${bytes(v)}/s`;

/* ---------- helpers ---------- */

const parsed = (p) => (p && typeof p === 'object' ? (p.parsed != null ? p.parsed : p.value) : p);

// Datasets TrueNAS manages for itself. Hidden so beginners do not break them.
const INTERNAL = /(^|\/)(\.system|\.ix-virt|ix-apps|ix-applications)(\/|$)/;

export function cronWords(s) {
  if (!s) return '-';
  const { minute = '*', hour = '*', dom = '*', month = '*', dow = '*' } = s;
  const hm = /^\d+$/.test(hour) && /^\d+$/.test(minute) ? `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` : null;
  const DAYS = { 0: 'Sunday', 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday', 5: 'Friday', 6: 'Saturday', 7: 'Sunday', sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };
  if (dom === '*' && month === '*') {
    if (dow === '*' && hm) return `Every day at ${hm}`;
    if (dow === '*' && hour === '*' && /^\d+$/.test(minute)) return `Every hour at :${String(minute).padStart(2, '0')}`;
    if (hm && DAYS[String(dow).toLowerCase()]) return `Every ${DAYS[String(dow).toLowerCase()]} at ${hm}`;
  }
  if (month === '*' && dow === '*' && /^\d+$/.test(dom) && hm) return `Day ${dom} of every month at ${hm}`;
  return `${minute} ${hour} ${dom} ${month} ${dow}`;
}

const JOB_TONE = { SUCCESS: 'good', FINISHED: 'good', RUNNING: 'warn', WAITING: 'warn', PENDING: 'off', HOLD: 'off', FAILED: 'bad', ERROR: 'bad', ABORTED: 'bad' };
const JOB_WORD = { SUCCESS: 'Succeeded', FINISHED: 'Succeeded', RUNNING: 'Running', WAITING: 'Waiting', PENDING: 'Not run yet', HOLD: 'On hold', FAILED: 'Failed', ERROR: 'Failed', ABORTED: 'Stopped' };
function JobState({ state }) {
  if (!state) return <Status tone="off">Not run yet</Status>;
  return <Status tone={JOB_TONE[state] || 'off'}>{JOB_WORD[state] || state}</Status>;
}

/* ---------- Pools & disks ---------- */

function poolTone(p) {
  if (p.status === 'ONLINE' && p.healthy) return 'good';
  if (p.status === 'DEGRADED' || p.status === 'ONLINE') return 'warn';
  return 'bad';
}
const POOL_WORD = { ONLINE: 'Healthy', DEGRADED: 'Degraded', FAULTED: 'Failed', OFFLINE: 'Offline', UNAVAIL: 'Unavailable', REMOVED: 'Removed' };
const VDEV_WORD = { MIRROR: 'Mirror', RAIDZ1: 'RAIDZ1 (survives 1 disk failing)', RAIDZ2: 'RAIDZ2 (survives 2 disks failing)', RAIDZ3: 'RAIDZ3 (survives 3 disks failing)', STRIPE: 'Stripe (no protection)', DISK: 'Single disk (no protection)', DRAID1: 'dRAID1', DRAID2: 'dRAID2' };

function scrubLine(scan) {
  if (!scan || scan.function !== 'SCRUB') return 'Never checked';
  if (scan.state === 'SCANNING') return `Checking now, ${Math.min(100, scan.percentage || 0).toFixed(0)}% done`;
  if (scan.state === 'FINISHED') return `Last checked ${ago(scan.end_time)}, ${scan.errors || 0} errors`;
  return `Check ${String(scan.state).toLowerCase()}`;
}

function leafDisks(vdev) {
  if (!vdev) return [];
  if (vdev.type === 'DISK' || !vdev.children || vdev.children.length === 0) return [vdev];
  return vdev.children.flatMap(leafDisks);
}

export function Pools() {
  const ui = useUI();
  const pools = useLive(() => tn('pool.query'), [], 10000);
  const disks = useLive(async () => {
    const [list, temps] = await Promise.all([tn('disk.query', [], { extra: { pools: true } }), tn('disk.temperatures', []).catch(() => ({}))]);
    return list.map((d) => ({ ...d, temp: temps ? temps[d.name] : null })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [], 30000);

  const dsets = useLive(() => tn('pool.dataset.query', [], { extra: { flat: true, retrieve_children: false, properties: ['used'] } }), [], 60000);
  const diskMap = Object.fromEntries((disks.data || []).map((d) => [d.name, d]));
  const breakdown = (pool) => {
    const kids = (dsets.data || []).filter((d) => d.id.startsWith(pool.name + '/') && d.id.split('/').length === 2).map((d) => ({ label: d.id.split('/')[1], value: parsed(d.used) || 0 })).sort((a, b) => b.value - a.value);
    const shown = kids.slice(0, 6).map((k, i) => ({ ...k, color: SERIES[i] }));
    const rest = kids.slice(6).reduce((a, k) => a + k.value, 0);
    if (rest > 0) shown.push({ label: `${kids.length - 6} more`, value: rest, color: 'var(--muted)' });
    return shown;
  };
  const bays = (pool) =>
    ['data', 'special', 'cache', 'log', 'spare', 'dedup'].flatMap((kind) =>
      ((pool.topology && pool.topology[kind]) || []).map((v) => ({
        title: `${kind === 'data' ? '' : kind + ': '}${VDEV_WORD[v.type] || v.type}`,
        disks: leafDisks(v).map((l) => {
          const name = l.disk || l.name;
          const info = diskMap[name] || {};
          return { name, status: l.status, model: info.model, temp: info.temp, size: info.size ? bytes(info.size, 0) : '' };
        }),
      }))
    );

  const scrub = async (p) => {
    const running = p.scan && p.scan.state === 'SCANNING';
    const ok = await ui.confirm(
      running
        ? { title: `Stop the check on ${p.name}?`, body: 'You can start it again later. Nothing is harmed by stopping.', action: 'Stop check' }
        : { title: `Check ${p.name} for errors now?`, body: 'A scrub reads every block in the pool and repairs anything damaged. It can take hours and makes the disks busy, so things may feel slower until it finishes.', action: 'Start check' }
    );
    if (!ok) return;
    await ui.act(() => tn('pool.scrub.scrub', p.name, running ? 'STOP' : 'START'), running ? 'Check stopped' : 'Check started');
    pools.reload();
  };

  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Pools & disks" lede="A pool is a group of disks working together as one big, protected space. Everything you store lives in a pool.">
      <Loading state={pools}>
        {(pools.data || []).map((p) => {
          const vdevs = (p.topology && p.topology.data) || [];
          return (
            <Section
              key={p.name}
              title={p.name}
              actions={<Btn onClick={() => scrub(p)}>{p.scan && p.scan.state === 'SCANNING' ? 'Stop check' : 'Check for errors'}</Btn>}
            >
              <div className="panel panel-split">
                <Ring label="used" value={pct(p.allocated, p.size)} sub={`${bytes(p.allocated)} / ${bytes(p.size)}`} size={140} />
                <div>
                  <div style={{ display: 'flex', gap: '8px 28px', flexWrap: 'wrap', marginBottom: 16 }}>
                    <Status tone={poolTone(p)}>{p.status === 'ONLINE' && !p.healthy ? 'Needs attention' : POOL_WORD[p.status] || p.status}</Status>
                    <span className="muted">{scrubLine(p.scan)}</span>
                  </div>
                  <div className="panel-title">What is using the space</div>
                  <StackBar segments={breakdown(p)} total={p.size} format={bytes} />
                </div>
              </div>
              <div className="panel">
                <div className="panel-title">Drives in this pool</div>
                <DriveBays groups={bays(p)} />
              </div>
              <div style={{ height: 16 }} />
              <Table
                rows={vdevs}
                rowKey={(v) => v.guid || v.name}
                empty="No disk groups reported"
                cols={[
                  { key: 'type', head: 'Disk group', cls: 'name', cell: (v) => VDEV_WORD[v.type] || v.type },
                  { key: 'disks', head: 'Disks', cell: (v) => leafDisks(v).map((d) => d.disk || d.name).join(', ') },
                  { key: 'status', head: 'Status', cell: (v) => <Status tone={v.status === 'ONLINE' ? 'good' : v.status === 'DEGRADED' ? 'warn' : 'bad'}>{POOL_WORD[v.status] || v.status}</Status> },
                  { key: 'err', head: 'Errors (read / write / checksum)', cls: 'num', cell: (v) => (v.stats ? `${v.stats.read_errors} / ${v.stats.write_errors} / ${v.stats.checksum_errors}` : '-') },
                ]}
              />
            </Section>
          );
        })}
        {pools.data && pools.data.length === 0 && <div className="empty"><strong>No pools yet</strong>Create one in TrueNAS under Storage.</div>}
      </Loading>

      <Section title="Disks" hint="Every drive TrueNAS can see. Temperatures above about 50 °C for long periods shorten a drive's life.">
        <Loading state={disks}>
          <Table
            rows={disks.data}
            rowKey={(d) => d.identifier || d.name}
            empty="No disks found"
            cols={[
              { key: 'name', head: 'Disk', cls: 'name', cell: (d) => (<>{d.name}<span className="sub">{d.model || 'Unknown model'}</span></>) },
              { key: 'serial', head: 'Serial', cls: 'mono' },
              { key: 'type', head: 'Kind', cell: (d) => d.type || '-' },
              { key: 'pool', head: 'Pool', cell: (d) => d.pool || <span className="muted">Not in a pool</span> },
              { key: 'size', head: 'Size', cls: 'num', right: true, cell: (d) => bytes(d.size) },
              { key: 'temp', head: 'Temp', cls: 'num', right: true, cell: (d) => (d.temp != null ? <span style={d.temp >= 50 ? { color: 'var(--bad)', fontWeight: 600 } : undefined}>{d.temp} °C</span> : '-') },
            ]}
          />
        </Loading>
      </Section>
    </Page>
  );
}

/* ---------- Datasets ---------- */

const DatasetIcon = () => (
  <span className="kind-icon ds" aria-hidden="true">
    <svg viewBox="0 0 20 20" width="16" height="16"><path d="M10 2.5l7 3.5-7 3.5L3 6z" fill="currentColor" /><path d="M3 10l7 3.5 7-3.5M3 14l7 3.5 7-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" /></svg>
  </span>
);
const FolderIcon = () => (
  <span className="kind-icon dir" aria-hidden="true">
    <svg viewBox="0 0 20 20" width="16" height="16"><path d="M2.5 5.5a1.5 1.5 0 011.5-1.5h3.6l1.8 2H16a1.5 1.5 0 011.5 1.5v7A1.5 1.5 0 0116 16H4a1.5 1.5 0 01-1.5-1.5z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>
  </span>
);
const FileIcon = () => (
  <span className="kind-icon file" aria-hidden="true">
    <svg viewBox="0 0 20 20" width="16" height="16"><path d="M5.5 2.5h6l3.5 3.5v10a1.5 1.5 0 01-1.5 1.5h-8A1.5 1.5 0 014 16V4a1.5 1.5 0 011.5-1.5z M11.5 2.5V6H15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>
  </span>
);
const filesHref = (path) => `#/tn/files${path.split('/').map(encodeURIComponent).join('/')}`;

// Ask for a folder name and create it inside `parent` (an absolute path).
async function newFolder(ui, parent) {
  const v = await ui.ask({
    title: `New folder inside ${parent.replace(/^\/mnt\//, '')}`,
    body: 'An ordinary folder. It lives inside its dataset and shares that dataset\'s snapshots and space.',
    fields: [{ name: 'name', label: 'Folder name', required: true, placeholder: 'Holiday 2026' }],
    action: 'Create folder',
  });
  if (!v) return false;
  const name = v.name.trim();
  if (!name || name === '.' || name === '..' || /[/\0]/.test(name)) {
    ui.toast('A folder name cannot be empty or contain a slash.', 'bad');
    return false;
  }
  return ui.act(() => tn('filesystem.mkdir', { path: `${parent}/${name}` }), `Folder "${name}" created`);
}

export function Datasets() {
  const ui = useUI();
  const [showInternal, setShowInternal] = useState(false);
  const st = useLive(() => tn('pool.dataset.query', [], { extra: { flat: true, retrieve_children: false, properties: ['used', 'available', 'compression', 'readonly', 'mountpoint'] } }), [], 20000);
  const rows = (st.data || []).filter((d) => showInternal || !INTERNAL.test(d.id)).sort((a, b) => a.id.localeCompare(b.id));

  // Plain folders are loaded only when their parent is opened. `counts` says how
  // many sub-folders a path has, so the arrow only appears where it leads somewhere.
  const [open, setOpen] = useState(() => new Set());
  const [dirs, setDirs] = useState({});
  const [counts, setCounts] = useState({});
  const mounts = rows.map((d) => parsed(d.mountpoint)).filter(Boolean);
  const mountKey = mounts.join('|');
  React.useEffect(() => {
    if (!mounts.length) return;
    tn('tandem.dircounts', mounts).then((c) => setCounts((old) => ({ ...old, ...c })), () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mountKey]);

  const load = async (path) => {
    try {
      const list = (await tn('filesystem.listdir', path, [['type', '=', 'DIRECTORY']], { order_by: ['name'], limit: 500 })).filter((e) => !e.is_mountpoint && !e.is_ctldir);
      setDirs((d) => ({ ...d, [path]: list }));
      setCounts((c) => ({ ...c, [path]: list.length }));
      if (list.length) tn('tandem.dircounts', list.map((e) => e.path)).then((c) => setCounts((old) => ({ ...old, ...c })), () => {});
    } catch (e) {
      ui.toast(`Could not read ${path}: ${e.message}`, 'bad');
      setDirs((d) => ({ ...d, [path]: [] }));
    }
  };
  const toggle = (path) => {
    const opening = !open.has(path);
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    if (opening && !dirs[path]) load(path);
  };
  const addFolder = async (parent) => {
    if (await newFolder(ui, parent)) {
      await load(parent);
      setOpen((prev) => new Set(prev).add(parent));
    }
  };

  const create = async (parent) => {
    const v = await ui.ask({
      title: `New dataset inside ${parent.id}`,
      body: 'A dataset is like a folder with superpowers: it can have its own snapshots, space limits and sharing.',
      fields: [{ name: 'name', label: 'Name', required: true, placeholder: 'photos', help: 'No spaces or slashes.' }],
      action: 'Create dataset',
    });
    if (!v) return;
    const name = v.name.trim();
    if (/[\s/@]/.test(name)) return ui.toast('The name cannot contain spaces, slashes or @.', 'bad');
    await ui.act(() => tn('pool.dataset.create', { name: `${parent.id}/${name}` }), `Created ${parent.id}/${name}`);
    st.reload();
  };
  const snapshot = async (d) => {
    const v = await ui.ask({
      title: `Take a snapshot of ${d.id}`,
      body: 'A snapshot freezes how this dataset looks right now. It takes no extra space until things change.',
      fields: [
        { name: 'name', label: 'Snapshot name', required: true, value: `manual-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}` },
        { name: 'recursive', type: 'checkbox', label: 'Include the datasets inside it', value: false },
      ],
      action: 'Take snapshot',
    });
    if (!v) return;
    await ui.act(() => tn('pool.snapshot.create', { dataset: d.id, name: v.name.trim(), recursive: !!v.recursive }), 'Snapshot taken');
  };
  const remove = async (d) => {
    const ok = await ui.confirm({
      title: `Delete ${d.id}?`,
      body: 'This deletes the dataset, everything stored in it, every dataset inside it, and all of their snapshots.',
      warning: 'There is no undo and no recycle bin. Shares pointing at it stop working.',
      typed: d.id,
      action: 'Delete forever',
      danger: true,
    });
    if (!ok) return;
    await ui.act(() => tn('pool.dataset.delete', d.id, { recursive: true }), `${d.id} deleted`);
    st.reload();
  };

  const tree = [];
  const addDirs = (path, depth) => {
    if (!open.has(path)) return;
    const list = dirs[path];
    if (!list) return tree.push({ kind: 'note', key: `${path}/…`, depth, text: 'Looking inside…' });
    for (const e of list) {
      tree.push({ kind: 'dir', key: e.path, path: e.path, name: e.name, depth });
      addDirs(e.path, depth + 1);
    }
  };
  for (const d of rows) {
    const depth = d.id.split('/').length - 1;
    const mount = parsed(d.mountpoint);
    tree.push({ kind: 'dataset', key: d.id, d, depth, mount });
    if (mount) addDirs(mount, depth + 1);
  }
  const Twist = ({ path }) =>
    counts[path] > 0 ? (
      <button
        type="button"
        className={`twist ${open.has(path) ? 'open' : ''}`}
        aria-label={open.has(path) ? 'Hide folders' : 'Show folders'}
        aria-expanded={open.has(path)}
        onClick={(e) => {
          e.stopPropagation();
          toggle(path);
        }}
      >
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
    ) : (
      <span className="twist-gap" />
    );
  const menuFor = (r) =>
    r.kind === 'dataset'
      ? [
          { label: 'See snapshots', onClick: () => (window.location.hash = `/tn/snapshots/${r.d.id}`) },
          r.mount && { label: 'Browse files', onClick: () => (window.location.href = filesHref(r.mount)) },
          '-',
          { label: 'Take snapshot', onClick: () => snapshot(r.d) },
          r.d.type !== 'VOLUME' && { label: 'New dataset inside', onClick: () => create(r.d) },
          r.mount && { label: 'New folder inside', onClick: () => addFolder(r.mount) },
          r.d.id.includes('/') && '-',
          r.d.id.includes('/') && { label: 'Delete dataset', danger: true, onClick: () => remove(r.d) },
        ]
      : r.kind === 'dir'
        ? [
            { label: 'Browse files', onClick: () => (window.location.href = filesHref(r.path)) },
            { label: 'New folder inside', onClick: () => addFolder(r.path) },
          ]
        : [];

  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Datasets & snapshots" lede="Datasets organize what is stored in a pool. Use an arrow to see the folders inside, choose a dataset to see its snapshots, or right-click anything for more.">
      <div className="kind-legend">
        <div className="legend-item"><DatasetIcon /><p><b>Dataset</b> has its own snapshots, space limits, compression and sharing.</p></div>
        <div className="legend-item"><FolderIcon /><p><b>Folder</b> is an ordinary directory inside a dataset. It shares that dataset's snapshots and space.</p></div>
      </div>
      <div className="toolbar">
        <span className="muted small">{rows.length} datasets</span>
        <label className="small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={showInternal} onChange={(e) => setShowInternal(e.target.checked)} /> Show datasets TrueNAS manages itself
        </label>
      </div>
      <Loading state={st}>
        <Table
          rows={tree}
          rowKey={(r) => r.key}
          rowClass={(r) => `row-${r.kind}`}
          onContext={(r, e) => ui.menu(e, menuFor(r))}
          onRow={(r) => (r.kind === 'dataset' ? (window.location.hash = `/tn/snapshots/${r.d.id}`) : r.kind === 'dir' ? (window.location.href = filesHref(r.path)) : null)}
          empty="No datasets"
          cols={[
            {
              key: 'name', head: 'Name', cls: 'name',
              cell: (r) => (
                <span className="tree-cell" style={{ paddingLeft: r.depth * 22 }}>
                  {r.kind === 'note' ? (
                    <span className="muted small" style={{ marginLeft: 26, fontWeight: 400 }}>{r.text}</span>
                  ) : r.kind === 'dataset' ? (
                    <>
                      {r.mount ? <Twist path={r.mount} /> : <span className="twist-gap" />}
                      <DatasetIcon />
                      <span>{r.depth === 0 ? r.d.id : r.d.id.split('/').pop()}</span>
                    </>
                  ) : (
                    <>
                      <Twist path={r.path} />
                      <FolderIcon />
                      <span>{r.name}</span>
                    </>
                  )}
                </span>
              ),
            },
            { key: 'kind', head: 'Kind', cell: (r) => (r.kind === 'dataset' ? <span className="tag kind-ds">{r.depth === 0 ? 'Pool' : r.d.type === 'VOLUME' ? 'Volume' : 'Dataset'}</span> : r.kind === 'dir' ? <span className="tag kind-dir">Folder</span> : null) },
            { key: 'used', head: 'Used', cls: 'num', right: true, cell: (r) => (r.kind === 'dataset' ? bytes(parsed(r.d.used)) : r.kind === 'dir' ? <span className="muted" title="A folder's size is part of its dataset">part of dataset</span> : null) },
            { key: 'avail', head: 'Free', cls: 'num', right: true, cell: (r) => (r.kind === 'dataset' ? bytes(parsed(r.d.available)) : null) },
            { key: 'comp', head: 'Compression', cell: (r) => (r.kind === 'dataset' ? String(parsed(r.d.compression) || '-').toLowerCase() : null) },
            {
              key: 'act', head: '', right: true,
              cell: (r) =>
                r.kind === 'dataset' ? (
                  <div className="row-actions">
                    <Btn sm onClick={() => snapshot(r.d)}>Snapshot</Btn>
                    <Btn sm onClick={(e) => ui.menu(e, [r.d.type !== 'VOLUME' && { label: 'New dataset inside', onClick: () => create(r.d) }, r.mount && { label: 'New folder inside', onClick: () => addFolder(r.mount) }])}>Add inside</Btn>
                    {r.d.id.includes('/') && <Btn sm kind="danger" onClick={() => remove(r.d)}>Delete</Btn>}
                  </div>
                ) : r.kind === 'dir' ? (
                  <div className="row-actions">
                    <Btn sm onClick={() => addFolder(r.path)}>Add folder inside</Btn>
                  </div>
                ) : null,
            },
          ]}
        />
      </Loading>
    </Page>
  );
}

/* ---------- File browser ---------- */

export function Files({ path }) {
  const ui = useUI();
  const here = '/' + String(path || '').replace(/^\/+|\/+$/g, '');
  const atRoot = here === '/' || here === '/mnt';
  const [q, setQ] = useState('');
  const st = useLive(async () => {
    if (atRoot) {
      const pools = await tn('pool.query');
      return pools.map((p) => ({ name: p.name, path: `/mnt/${p.name}`, type: 'DIRECTORY', is_mountpoint: true, size: null }));
    }
    return tn('filesystem.listdir', here, [], { order_by: ['name'], limit: 2000 });
  }, [here], 0);
  const all = (st.data || []).filter((e) => !e.is_ctldir);
  const rank = (e) => (e.type === 'DIRECTORY' ? (e.is_mountpoint ? 0 : 1) : 2);
  const rows = all.filter((e) => !q || e.name.toLowerCase().includes(q.toLowerCase())).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const parts = here.split('/').filter(Boolean);
  const add = async () => {
    if (await newFolder(ui, here)) st.reload();
  };
  const menuFor = (e) =>
    e.type === 'DIRECTORY'
      ? [
          { label: 'Open', onClick: () => (window.location.href = filesHref(e.path)) },
          { label: 'New folder inside', onClick: async () => { if (await newFolder(ui, e.path)) st.reload(); } },
          e.is_mountpoint && { label: 'See snapshots of this dataset', onClick: () => (window.location.hash = `/tn/snapshots/${e.path.replace(/^\/mnt\//, '')}`) },
        ]
      : [{ label: 'Copy its path', onClick: () => navigator.clipboard && navigator.clipboard.writeText(e.path).then(() => ui.toast('Path copied')) }];
  return (
    <Page
      scope="tn"
      eyebrow="TrueNAS"
      title="Files"
      lede="Look through what is stored on TrueNAS. Datasets and ordinary folders are marked so you can tell them apart."
      actions={!atRoot && <Btn kind="primary" onClick={add}>New folder here</Btn>}
    >
      <div className="crumbs">
        <a href="#/tn/files">All pools</a>
        {parts.slice(1).map((p, i) => {
          const full = '/' + parts.slice(0, i + 2).join('/');
          const last = i === parts.length - 2;
          return (
            <React.Fragment key={full}>
              <span className="sep">/</span>
              {last ? <b>{p}</b> : <a href={filesHref(full)}>{p}</a>}
            </React.Fragment>
          );
        })}
      </div>
      <div className="toolbar">
        <span className="muted small">{all.filter((e) => e.type === 'DIRECTORY').length} folders, {all.filter((e) => e.type !== 'DIRECTORY').length} files{all.length >= 2000 ? ' (first 2000 shown)' : ''}</span>
        <Search value={q} onChange={setQ} placeholder="Filter this folder" />
      </div>
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(e) => e.path}
          rowClass={(e) => (e.type === 'DIRECTORY' ? (e.is_mountpoint ? 'row-dataset' : 'row-dir') : 'row-file')}
          onRow={(e) => (e.type === 'DIRECTORY' ? (window.location.href = filesHref(e.path)) : null)}
          onContext={(e, ev) => ui.menu(ev, menuFor(e))}
          empty={q ? 'Nothing matches' : 'This folder is empty'}
          cols={[
            { key: 'name', head: 'Name', cls: 'name', cell: (e) => (<span className="tree-cell">{e.type === 'DIRECTORY' ? (e.is_mountpoint ? <DatasetIcon /> : <FolderIcon />) : <FileIcon />}<span>{e.name}</span></span>) },
            { key: 'kind', head: 'Kind', cell: (e) => (e.type === 'DIRECTORY' ? (e.is_mountpoint ? <span className="tag kind-ds">{atRoot ? 'Pool' : 'Dataset'}</span> : <span className="tag kind-dir">Folder</span>) : e.type === 'SYMLINK' ? 'Shortcut' : 'File') },
            { key: 'size', head: 'Size', cls: 'num', right: true, cell: (e) => (e.type === 'FILE' ? bytes(e.size) : '') },
          ]}
        />
      </Loading>
    </Page>
  );
}

export function Snapshots({ dataset }) {
  const ui = useUI();
  const st = useLive(() => tn('pool.snapshot.query', [['dataset', '=', dataset]], { order_by: ['-createtxg'] }), [dataset], 20000);
  const created = (s) => (s.properties && s.properties.creation ? parsed(s.properties.creation) : null);
  const rollback = async (s) => {
    const ok = await ui.confirm({
      title: `Roll ${dataset} back to "${s.snapshot_name}"?`,
      body: 'The dataset returns to exactly how it was when this snapshot was taken.',
      warning: 'Everything changed since then is lost, and any newer snapshots of this dataset are destroyed.',
      typed: s.snapshot_name,
      action: 'Roll back',
      danger: true,
    });
    if (!ok) return;
    await ui.act(() => tn('pool.snapshot.rollback', s.id, { recursive: true }), 'Rolled back');
    st.reload();
  };
  const remove = async (s) => {
    const ok = await ui.confirm({ title: `Delete snapshot "${s.snapshot_name}"?`, body: 'Only the save point is removed. Your current files are not touched.', action: 'Delete snapshot', danger: true });
    if (!ok) return;
    await ui.act(() => tn('pool.snapshot.delete', s.id), 'Snapshot deleted');
    st.reload();
  };
  const create = async () => {
    const v = await ui.ask({ title: `Take a snapshot of ${dataset}`, fields: [{ name: 'name', label: 'Snapshot name', required: true, value: `manual-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}` }], action: 'Take snapshot' });
    if (!v) return;
    await ui.act(() => tn('pool.snapshot.create', { dataset, name: v.name.trim() }), 'Snapshot taken');
    st.reload();
  };
  return (
    <Page scope="tn" crumb={<a href="#/tn/datasets">Datasets & snapshots</a>} eyebrow="Snapshots of" title={dataset} actions={<Btn kind="primary" onClick={create}>Take snapshot</Btn>}>
      <Loading state={st}>
        <Table
          rows={st.data}
          rowKey={(s) => s.id}
          empty="No snapshots of this dataset"
          emptyHint="Take one by hand, or set up a schedule under Data protection in TrueNAS."
          cols={[
            { key: 'name', head: 'Snapshot', cls: 'name', cell: (s) => s.snapshot_name || s.name },
            { key: 'created', head: 'Taken', cell: (s) => (created(s) ? (<>{when(created(s))}<span className="sub">{ago(created(s))}</span></>) : '-') },
            { key: 'used', head: 'Space it holds', cls: 'num', right: true, cell: (s) => (s.properties && s.properties.used ? bytes(parsed(s.properties.used)) : '-') },
            { key: 'act', head: '', right: true, cell: (s) => (<div className="row-actions"><Btn sm onClick={() => rollback(s)}>Roll back</Btn><Btn sm kind="danger" onClick={() => remove(s)}>Delete</Btn></div>) },
          ]}
        />
      </Loading>
    </Page>
  );
}

/* ---------- Shares ---------- */

export function Shares() {
  const ui = useUI();
  const smb = useLive(() => tn('sharing.smb.query'), [], 20000);
  const nfs = useLive(() => tn('sharing.nfs.query'), [], 20000);

  const toggle = async (kind, s, on) => {
    await ui.act(() => tn(`sharing.${kind}.update`, s.id, { enabled: on }), on ? 'Share switched on' : 'Share switched off');
    (kind === 'smb' ? smb : nfs).reload();
  };
  const remove = async (kind, s) => {
    const ok = await ui.confirm({ title: `Stop sharing ${s.name || s.path}?`, body: 'The share is removed. The files themselves stay exactly where they are.', action: 'Remove share', danger: true });
    if (!ok) return;
    await ui.act(() => tn(`sharing.${kind}.delete`, s.id), 'Share removed');
    (kind === 'smb' ? smb : nfs).reload();
  };
  const pickPath = async () => {
    const ds = await tn('pool.dataset.query', [], { extra: { flat: true, retrieve_children: false, properties: ['mountpoint'] } });
    return ds.filter((d) => d.type === 'FILESYSTEM' && !INTERNAL.test(d.id) && parsed(d.mountpoint)).map((d) => [parsed(d.mountpoint), d.id]);
  };
  const addSmb = async () => {
    const paths = await pickPath().catch(() => []);
    if (!paths.length) return ui.toast('Create a dataset first, then share it.', 'bad');
    const v = await ui.ask({
      title: 'Share a dataset with Windows and Mac',
      body: 'SMB is the kind of share Windows, macOS and most phones understand.',
      fields: [
        { name: 'path', label: 'Dataset to share', type: 'select', value: paths[0][0], options: paths },
        { name: 'name', label: 'Share name', required: true, placeholder: 'photos', help: 'What people see when they browse to the server.' },
        { name: 'readonly', type: 'checkbox', label: 'Read-only (people can open files but not change them)', value: false },
      ],
      action: 'Create share',
    });
    if (!v) return;
    await ui.act(() => tn('sharing.smb.create', { path: v.path, name: v.name.trim(), readonly: !!v.readonly }), 'Share created. Make sure the SMB service is running under Services.');
    smb.reload();
  };
  const addNfs = async () => {
    const paths = await pickPath().catch(() => []);
    if (!paths.length) return ui.toast('Create a dataset first, then share it.', 'bad');
    const v = await ui.ask({
      title: 'Share a dataset with Linux machines',
      body: 'NFS is the kind of share Linux servers and hypervisors like Proxmox use.',
      fields: [
        { name: 'path', label: 'Dataset to share', type: 'select', value: paths[0][0], options: paths },
        { name: 'networks', label: 'Allowed network (optional)', placeholder: '192.168.1.0/24', help: 'Leave empty to allow any machine that can reach TrueNAS.' },
        { name: 'ro', type: 'checkbox', label: 'Read-only', value: false },
      ],
      action: 'Create share',
    });
    if (!v) return;
    const data = { path: v.path, ro: !!v.ro };
    if (v.networks && v.networks.trim()) data.networks = [v.networks.trim()];
    await ui.act(() => tn('sharing.nfs.create', data), 'Share created. Make sure the NFS service is running under Services.');
    nfs.reload();
  };

  const actions = (kind) => ({ key: 'act', head: '', right: true, cell: (s) => (<div className="row-actions" style={{ alignItems: 'center' }}><Switch label="Share enabled" checked={s.enabled} onChange={(v) => toggle(kind, s, v)} /><Btn sm kind="danger" onClick={() => remove(kind, s)}>Remove</Btn></div>) });

  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Shares" lede="Shares make a dataset reachable from other computers on your network.">
      <Section title="Windows and Mac shares (SMB)" actions={<Btn kind="primary" onClick={addSmb}>Add SMB share</Btn>}>
        <Loading state={smb}>
          <Table
            rows={smb.data}
            rowKey={(s) => s.id}
            empty="No SMB shares"
            cols={[
              { key: 'name', head: 'Name', cls: 'name', cell: (s) => (<>{s.name}{s.comment && <span className="sub">{s.comment}</span>}</>) },
              { key: 'path', head: 'Folder', cls: 'mono' },
              { key: 'ro', head: 'Access', cell: (s) => (s.readonly || s.ro ? 'Read-only' : 'Read and write') },
              actions('smb'),
            ]}
          />
        </Loading>
      </Section>
      <Section title="Linux shares (NFS)" actions={<Btn kind="primary" onClick={addNfs}>Add NFS share</Btn>}>
        <Loading state={nfs}>
          <Table
            rows={nfs.data}
            rowKey={(s) => s.id}
            empty="No NFS shares"
            cols={[
              { key: 'path', head: 'Folder', cls: 'name mono', cell: (s) => (<>{s.path}{s.comment && <span className="sub">{s.comment}</span>}</>) },
              { key: 'who', head: 'Allowed', cell: (s) => [...(s.networks || []), ...(s.hosts || [])].join(', ') || 'Any machine' },
              { key: 'ro', head: 'Access', cell: (s) => (s.ro ? 'Read-only' : 'Read and write') },
              actions('nfs'),
            ]}
          />
        </Loading>
      </Section>
    </Page>
  );
}

/* ---------- Data protection ---------- */

export function Protection() {
  const ui = useUI();
  const snap = useLive(() => tn('pool.snapshottask.query'), [], 20000);
  const repl = useLive(() => tn('replication.query'), [], 20000);
  const cloud = useLive(() => tn('cloudsync.query'), [], 20000);
  const scrub = useLive(() => tn('pool.scrub.query'), [], 60000);

  const run = async (method, id, label, st, ...extra) => {
    const ok = await ui.confirm({ title: `Run "${label}" now?`, body: 'It runs once, right away, in addition to its normal schedule.', action: 'Run now' });
    if (!ok) return;
    await ui.act(() => tn(method, id, ...extra), 'Started. Follow it under System, Recent jobs.');
    setTimeout(st.reload, 1500);
  };
  const toggle = async (method, t, on, st) => {
    await ui.act(() => tn(method, t.id, { enabled: on }), on ? 'Switched on' : 'Switched off');
    st.reload();
  };
  const sw = (method, st) => ({ key: 'on', head: 'On', right: true, cell: (t) => <Switch label="Enabled" checked={t.enabled} onChange={(v) => toggle(method, t, v, st)} /> });

  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Data protection" lede="The automatic jobs that keep your data safe: save points, copies to other disks, and copies to the cloud. A healthy setup has all three.">
      <Section title="Snapshot schedules" hint="Automatic save points of a dataset, kept for a set time.">
        <Loading state={snap}>
          <Table
            rows={snap.data}
            rowKey={(t) => t.id}
            empty="No snapshot schedules"
            emptyHint="Nothing is being snapshotted automatically."
            cols={[
              { key: 'dataset', head: 'Dataset', cls: 'name', cell: (t) => (<>{t.dataset}{t.recursive && <span className="sub">and everything inside it</span>}</>) },
              { key: 'schedule', head: 'When', cell: (t) => cronWords(t.schedule) },
              { key: 'keep', head: 'Kept for', cell: (t) => `${t.lifetime_value} ${String(t.lifetime_unit).toLowerCase()}${t.lifetime_value === 1 ? '' : 's'}` },
              { key: 'state', head: 'Last run', cell: (t) => <JobState state={t.state && t.state.state} /> },
              { key: 'run', head: '', right: true, cell: (t) => <Btn sm onClick={() => run('pool.snapshottask.run', t.id, t.dataset, snap)}>Run now</Btn> },
              sw('pool.snapshottask.update', snap),
            ]}
          />
        </Loading>
      </Section>

      <Section title="Replication" hint="Copies snapshots to another pool or another TrueNAS, so a dead pool does not take your data with it.">
        <Loading state={repl}>
          <Table
            rows={repl.data}
            rowKey={(t) => t.id}
            empty="No replication"
            emptyHint="Your snapshots only exist on the pool they protect."
            cols={[
              { key: 'name', head: 'Name', cls: 'name', cell: (t) => (<>{t.name}<span className="sub">{(t.source_datasets || []).join(', ')} → {t.target_dataset}</span></>) },
              { key: 'where', head: 'To', cell: (t) => (t.transport === 'LOCAL' ? 'This TrueNAS' : 'Another system') },
              { key: 'state', head: 'Last run', cell: (t) => (<><JobState state={t.state && t.state.state} />{t.state && t.state.datetime && <span className="sub">{ago(t.state.datetime)}</span>}{t.state && t.state.error && <span className="sub" style={{ color: 'var(--bad)' }}>{t.state.error}</span>}</>) },
              { key: 'run', head: '', right: true, cell: (t) => <Btn sm onClick={() => run('replication.run', t.id, t.name, repl)}>Run now</Btn> },
              sw('replication.update', repl),
            ]}
          />
        </Loading>
      </Section>

      <Section title="Cloud sync" hint="Copies a folder to or from a cloud provider. This is your off-site copy.">
        <Loading state={cloud}>
          <Table
            rows={cloud.data}
            rowKey={(t) => t.id}
            empty="No cloud sync"
            emptyHint="Nothing is copied off-site by TrueNAS."
            cols={[
              { key: 'desc', head: 'Name', cls: 'name', cell: (t) => (<>{t.description || `Task ${t.id}`}<span className="sub">{t.path}</span></>) },
              { key: 'dir', head: 'Direction', cell: (t) => `${t.direction === 'PUSH' ? 'Upload to' : 'Download from'} ${(t.credentials && t.credentials.name) || 'cloud'}` },
              { key: 'schedule', head: 'When', cell: (t) => cronWords(t.schedule) },
              { key: 'state', head: 'Last run', cell: (t) => (<><JobState state={t.job && t.job.state} />{t.job && t.job.time_finished && <span className="sub">{ago(t.job.time_finished)}</span>}</>) },
              { key: 'run', head: '', right: true, cell: (t) => <Btn sm onClick={() => run('cloudsync.sync', t.id, t.description || `Task ${t.id}`, cloud)}>Run now</Btn> },
              sw('cloudsync.update', cloud),
            ]}
          />
        </Loading>
      </Section>

      <Section title="Scheduled error checks (scrubs)" hint="Regularly reads every block of a pool to catch and repair silent damage.">
        <Loading state={scrub}>
          <Table
            rows={scrub.data}
            rowKey={(t) => t.id}
            empty="No scheduled scrubs"
            cols={[
              { key: 'pool', head: 'Pool', cls: 'name', cell: (t) => t.pool_name },
              { key: 'schedule', head: 'Checks whether one is due', cell: (t) => cronWords(t.schedule) },
              { key: 'th', head: 'Runs at most every', cell: (t) => `${t.threshold} days` },
              sw('pool.scrub.update', scrub),
            ]}
          />
        </Loading>
      </Section>
    </Page>
  );
}

/* ---------- Apps ---------- */

const APP_TONE = { RUNNING: 'good', ACTIVE: 'good', DEPLOYING: 'warn', STOPPING: 'warn', STOPPED: 'off', CRASHED: 'bad' };

export function Apps() {
  const ui = useUI();
  const st = useLive(() => tn('app.query'), [], 8000);
  const power = async (a, start) => {
    await ui.act(() => tn(start ? 'app.start' : 'app.stop', a.name), `${a.name} ${start ? 'starting' : 'stopping'}`);
    setTimeout(st.reload, 1500);
  };
  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Catalog apps" lede="Apps installed from the TrueNAS catalog. Containers you run yourself (Dockge, compose, Portainer) are under Docker apps.">
      <Loading state={st}>
        <Table
          rows={st.data}
          rowKey={(a) => a.name}
          empty="No apps installed"
          emptyHint="Apps you install from the TrueNAS catalog show up here. Containers you run yourself with Docker Compose are not TrueNAS apps and are not listed."
          cols={[
            { key: 'name', head: 'App', cls: 'name', cell: (a) => (<>{(a.metadata && a.metadata.title) || a.name}<span className="sub">{a.name}</span></>) },
            { key: 'state', head: 'Status', cell: (a) => <Status tone={APP_TONE[a.state] || 'off'}>{String(a.state || '').charAt(0) + String(a.state || '').slice(1).toLowerCase()}</Status> },
            { key: 'ver', head: 'Version', cls: 'mono', cell: (a) => a.human_version || a.version || '-' },
            { key: 'upd', head: 'Update', cell: (a) => (a.upgrade_available ? <span className="tag">Update available</span> : <span className="muted">Up to date</span>) },
            { key: 'act', head: '', right: true, cell: (a) => (a.state === 'STOPPED' || a.state === 'CRASHED' ? <Btn sm kind="primary" onClick={() => power(a, true)}>Start</Btn> : <Btn sm onClick={() => power(a, false)}>Stop</Btn>) },
          ]}
        />
      </Loading>
    </Page>
  );
}

/* ---------- Services ---------- */

const SERVICE_WORDS = {
  cifs: ['SMB', 'File sharing for Windows, Mac and phones'],
  nfs: ['NFS', 'File sharing for Linux machines'],
  ssh: ['SSH', 'Remote command line access'],
  iscsitarget: ['iSCSI', 'Block storage for other servers'],
  ftp: ['FTP', 'Old-style file transfer'],
  snmp: ['SNMP', 'Monitoring by network tools'],
  ups: ['UPS', 'Talks to a battery backup'],
  smartd: ['S.M.A.R.T.', 'Disk health monitoring'],
  nvmet: ['NVMe-oF', 'NVMe storage for other servers'],
};

export function Services() {
  const ui = useUI();
  const st = useLive(() => tn('service.query'), [], 10000);
  const rows = (st.data || []).sort((a, b) => a.service.localeCompare(b.service));
  const name = (s) => (SERVICE_WORDS[s.service] ? SERVICE_WORDS[s.service][0] : s.service);
  const power = async (s, start) => {
    if (!start) {
      const ok = await ui.confirm({ title: `Stop ${name(s)}?`, body: 'Anything using it is cut off until you start it again.', action: 'Stop service', danger: true });
      if (!ok) return;
    }
    await ui.act(() => tn('service.control', start ? 'START' : 'STOP', s.service, {}), `${name(s)} ${start ? 'started' : 'stopped'}`);
    st.reload();
  };
  const auto = async (s, on) => {
    await ui.act(() => tn('service.update', s.id, { enable: on }), on ? `${name(s)} will start with TrueNAS` : `${name(s)} will not start with TrueNAS`);
    st.reload();
  };
  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Services" lede="The ways TrueNAS talks to the rest of your network. Only run what you use.">
      <Loading state={st}>
        <Table
          rows={rows}
          rowKey={(s) => s.id}
          cols={[
            { key: 'service', head: 'Service', cls: 'name', cell: (s) => (<>{name(s)}<span className="sub">{SERVICE_WORDS[s.service] ? SERVICE_WORDS[s.service][1] : ''}</span></>) },
            { key: 'state', head: 'Status', cell: (s) => <Status tone={s.state === 'RUNNING' ? 'good' : 'off'}>{s.state === 'RUNNING' ? 'Running' : 'Stopped'}</Status> },
            { key: 'auto', head: 'Start with TrueNAS', cell: (s) => <Switch label="Start automatically" checked={s.enable} onChange={(v) => auto(s, v)} /> },
            { key: 'act', head: '', right: true, cell: (s) => (s.state === 'RUNNING' ? <Btn sm onClick={() => power(s, false)}>Stop</Btn> : <Btn sm kind="primary" onClick={() => power(s, true)}>Start</Btn>) },
          ]}
        />
      </Loading>
    </Page>
  );
}

/* ---------- Alerts ---------- */

export const ALERT_TONE = { INFO: 'off', NOTICE: 'off', WARNING: 'warn', ERROR: 'bad', CRITICAL: 'bad', ALERT: 'bad', EMERGENCY: 'bad' };

export function Alerts() {
  const ui = useUI();
  const st = useLive(() => tn('alert.list'), [], 15000);
  const rows = (st.data || []).sort((a, b) => (toDate(b.datetime) || 0) - (toDate(a.datetime) || 0));
  const active = rows.filter((a) => !a.dismissed);
  const dismissed = rows.filter((a) => a.dismissed);
  const set = async (a, dismiss) => {
    await ui.act(() => tn(dismiss ? 'alert.dismiss' : 'alert.restore', a.uuid), dismiss ? 'Alert dismissed' : 'Alert restored');
    st.reload();
  };
  const cols = (dismiss) => [
    { key: 'level', head: 'Level', width: 120, cell: (a) => <Status tone={ALERT_TONE[a.level] || 'off'}>{String(a.level).charAt(0) + String(a.level).slice(1).toLowerCase()}</Status> },
    { key: 'text', head: 'What TrueNAS says', cell: (a) => <span style={{ whiteSpace: 'pre-wrap' }}>{a.formatted}</span> },
    { key: 'when', head: 'Since', cell: (a) => ago(a.datetime) },
    { key: 'act', head: '', right: true, cell: (a) => <Btn sm onClick={() => set(a, dismiss)}>{dismiss ? 'Dismiss' : 'Restore'}</Btn> },
  ];
  return (
    <Page scope="tn" eyebrow="TrueNAS" title="Alerts" lede="Things TrueNAS wants you to know about. Dismissing an alert hides it; it does not fix the cause.">
      <Loading state={st}>
        <Table rows={active} rowKey={(a) => a.uuid} empty="All clear" emptyHint="TrueNAS has nothing to report." cols={cols(true)} />
        {dismissed.length > 0 && (
          <Section title="Dismissed">
            <Table rows={dismissed} rowKey={(a) => a.uuid} cols={cols(false)} />
          </Section>
        )}
      </Loading>
    </Page>
  );
}

/* ---------- System ---------- */

export function System() {
  const ui = useUI();
  const info = useLive(() => tn('system.info'), [], 15000);
  const upd = useLive(() => tn('update.status').catch(() => null), [], 0);
  const jobs = useLive(() => tn('core.get_jobs', [], { order_by: ['-id'], limit: 30 }), [], 5000);
  const hist = useLive(() => tn('tandem.history'), [], 4000);
  const h = hist.data || [];
  const ht = h.map((x) => x.t);
  const lastH = h[h.length - 1] || {};
  const i = info.data;
  const newV = upd.data && upd.data.status && upd.data.status.new_version;

  const status = useContext(StatusCtx);
  const prof = useLive(async () => {
    const [choices, cfg] = await Promise.all([tn('update.profile_choices'), tn('update.config')]);
    return { choices, cfg };
  }, [], 0);
  const setProfile = async (id, p) => {
    if (prof.data && prof.data.cfg.profile === id) return;
    const ok = await ui.confirm({
      title: `Switch to the ${p.name} update profile?`,
      body: p.description,
      warning: id !== 'GENERAL' ? 'This profile offers newer, less tested versions. You cannot easily go back down to an older version once you have installed one.' : undefined,
      action: 'Use this profile',
    });
    if (!ok) return;
    await ui.act(() => tn('update.update', { profile: id }), `Update profile is now ${p.name}`);
    prof.reload();
    upd.reload();
  };
  const showNotes = (v) =>
    ui.view({
      title: `What is new in ${v.version}`,
      content: (
        <>
          {v.release_notes ? <div className="notes">{String(v.release_notes).replace(/<[^>]+>/g, '')}</div> : <p className="muted" style={{ marginTop: 8 }}>TrueNAS did not include the notes for this version, but they are published online.</p>}
          {v.release_notes_url && <p style={{ marginTop: 14 }}><a className="btn" href={v.release_notes_url} target="_blank" rel="noreferrer noopener">Open the full release notes</a></p>}
        </>
      ),
    });
  const updJob = (jobs.data || []).find((j) => (j.method === 'update.run' || j.method === 'update.download') && (j.state === 'RUNNING' || j.state === 'WAITING'));
  const install = async (v) => {
    let hit = [];
    if (status.proxmox.configured) {
      const deps = await nasDependents(status.truenas.url).catch(() => []);
      hit = [...new Set(deps.flatMap((d) => d.guests.filter((g) => g.running).map((g) => g.name)))];
    }
    const ok = await ui.confirm({
      title: `Install TrueNAS ${v.version}?`,
      body: 'TrueNAS downloads the update, installs it and then restarts. Expect 10 to 20 minutes during which shares and apps are unavailable.',
      warning: `${hit.length ? `These running Proxmox machines keep their disks on this TrueNAS and will freeze during the restart: ${hit.join(', ')}. ` : ''}Do not switch the machine off while it updates.`,
      typed: i ? i.hostname : undefined,
      action: 'Install and restart',
      danger: true,
    });
    if (!ok) return;
    await ui.act(() => tn('update.run', { reboot: true }), 'Update started');
    jobs.reload();
  };
  const power = async (method, word) => {
    let hit = [];
    if (status.proxmox.configured) {
      const deps = await nasDependents(status.truenas.url).catch(() => []);
      hit = [...new Set(deps.flatMap((d) => d.guests.filter((g) => g.running).map((g) => g.name)))];
    }
    const warnings = [];
    if (hit.length) warnings.push(`These running Proxmox machines keep their disks on this TrueNAS and will freeze until it is back: ${hit.join(', ')}.`);
    if (method === 'system.shutdown') warnings.push('You will need physical access (or remote management) to switch it back on.');
    const ok = await ui.confirm({
      title: `${word} TrueNAS${i ? ` (${i.hostname})` : ''}?`,
      body: 'Shares, apps and anything stored here are unavailable while it is down.',
      warning: warnings.join(' ') || undefined,
      typed: i ? i.hostname : undefined,
      action: word,
      danger: true,
    });
    if (ok) await ui.act(() => tn(method, 'Requested from Tandem'), `${word} requested`);
  };

  return (
    <Page
      scope="tn"
      eyebrow="TrueNAS"
      title="System & updates"
      lede="The TrueNAS machine itself."
      actions={<>{status.shell && <Btn kind="primary" onClick={() => ui.view({ title: `Shell: ${i ? i.hostname : 'TrueNAS'}`, content: <Term params={{ target: 'tn' }} /> })}>Open shell</Btn>}<Btn onClick={() => power('system.reboot', 'Restart')}>Restart</Btn><Btn kind="danger" onClick={() => power('system.shutdown', 'Shut down')}>Shut down</Btn></>}
    >
      <div className="panel-grid">
        <div className="panel wide">
          <div className="rings" style={{ padding: 0 }}>
            <Ring label="Processor" value={lastH.cpu || 0} sub={i ? `${i.cores} threads` : ''} size={118} />
            <Ring label="Memory" value={pct(lastH.mem, lastH.memTotal)} sub={lastH.memTotal ? `${bytes(lastH.mem)} / ${bytes(lastH.memTotal)}` : ''} size={118} />
            <Ring label="ZFS cache" value={pct(lastH.arc, lastH.memTotal)} sub={lastH.arc != null ? `${bytes(lastH.arc)} (given back when needed)` : ''} size={118} tone="scope" />
          </div>
        </div>
        <div className="panel"><AreaChart title="Processor, live" times={ht} max={100} format={(v) => `${v.toFixed(0)}%`} series={[{ name: 'Processor', color: 'var(--m-cpu)', values: h.map((x) => x.cpu) }]} /></div>
        <div className="panel"><AreaChart title="Network, live" times={ht} format={rate} series={[{ name: 'In', color: 'var(--m-net-in)', values: h.map((x) => x.rx) }, { name: 'Out', color: 'var(--m-net-out)', values: h.map((x) => x.tx) }]} /></div>
        <div className="panel"><AreaChart title="Disk activity, live" times={ht} format={rate} series={[{ name: 'Read', color: 'var(--m-io-r)', values: h.map((x) => x.dr) }, { name: 'Write', color: 'var(--m-io-w)', values: h.map((x) => x.dw) }]} /></div>
      </div>
      <Loading state={info}>
        {i && (
          <Facts
            items={[
              ['Name', i.hostname],
              ['Version', i.version],
              ['Hardware', [i.system_manufacturer, i.system_product].filter(Boolean).join(' ')],
              ['Processor', i.model && `${i.model} (${i.cores} threads)`],
              ['Memory', bytes(i.physmem)],
              ['Error-correcting memory', i.ecc_memory == null ? null : i.ecc_memory ? 'Yes' : 'No'],
              ['Running for', duration(i.uptime_seconds)],
              ['Time zone', i.timezone],
            ]}
          />
        )}
      </Loading>
      <Section title="Updates" hint="Installing an update downloads it, applies it and restarts TrueNAS. Your data and settings are kept, and the previous version stays available as a boot environment you can go back to." actions={<Btn onClick={upd.reload}>Check again</Btn>}>
        <Loading state={upd}>
          {updJob ? (
            <div className="panel">
              <div className="panel-title">Installing the update</div>
              <Meter label={(updJob.progress && updJob.progress.description) || 'Working'} value={(updJob.progress && updJob.progress.percent) || 0} />
              <p className="muted small" style={{ marginTop: 10 }}>Leave this running. TrueNAS restarts by itself when it is done, and this page reconnects a few minutes later.</p>
            </div>
          ) : upd.data == null ? (
            <div className="empty"><strong>Could not check</strong>This TrueNAS version reports updates in a way Tandem does not understand yet.</div>
          ) : upd.data.code === 'ERROR' ? (
            <div className="empty"><strong>TrueNAS could not check for updates</strong>{upd.data.error ? String(upd.data.error.reason || upd.data.error.errname || JSON.stringify(upd.data.error)) : 'Check its internet connection.'}</div>
          ) : newV ? (
            <div className="panel panel-split">
              <Ring label="available" value={100} text="New" size={104} tone="warn" />
              <div>
                <h3 style={{ fontSize: 20 }}>Version {newV.version} is available</h3>
                <p className="muted" style={{ margin: '4px 0 14px' }}>You are on {i ? i.version : 'the current version'}.{newV.release_notes_url ? ' Read what changed before you install.' : ''}</p>
                <div className="page-actions">
                  <Btn kind="primary" onClick={() => install(newV)}>Download and install</Btn>
                  <Btn onClick={() => showNotes(newV)}>Read the release notes</Btn>
                </div>
              </div>
            </div>
          ) : (
            <div className="empty"><strong>Up to date</strong>{i ? `Version ${i.version} is the newest on your update profile.` : 'No newer version on your update profile.'}</div>
          )}
        </Loading>
        {prof.data && (
          <div className="panel" style={{ marginTop: 16 }}>
            <div className="panel-title">Update profile</div>
            <p className="muted small">How adventurous TrueNAS is about the versions it offers you. Most people should stay on General.</p>
            <div className="profile-list" role="radiogroup" aria-label="Update profile">
              {Object.entries(prof.data.choices).filter(([, p]) => p.available !== false).reverse().map(([id, p]) => (
                <label key={id} className={`profile ${prof.data.cfg.profile === id ? 'on' : ''}`}>
                  <input type="radio" name="profile" checked={prof.data.cfg.profile === id} onChange={() => setProfile(id, p)} />
                  <span>
                    <b>{p.name} {p.footnote && <span className="muted" style={{ fontWeight: 400 }}>{p.footnote}</span>}</b>
                    <span>{p.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        )}
      </Section>
      <Section title="Recent jobs" hint="Longer-running work TrueNAS has done or is doing, newest first.">
        <Loading state={jobs}>
          <Table
            rows={jobs.data}
            rowKey={(j) => j.id}
            empty="No jobs yet"
            cols={[
              { key: 'method', head: 'Job', cls: 'name mono', cell: (j) => (<>{j.method}{j.progress && j.progress.description && j.state === 'RUNNING' && <span className="sub">{j.progress.description}</span>}{j.error && <span className="sub" style={{ color: 'var(--bad)' }}>{String(j.error).slice(0, 200)}</span>}</>) },
              { key: 'state', head: 'Result', cell: (j) => (j.state === 'RUNNING' && j.progress && j.progress.percent != null ? <Meter compact value={j.progress.percent} /> : <JobState state={j.state} />) },
              { key: 'start', head: 'Started', cell: (j) => when(j.time_started) },
              { key: 'dur', head: 'Took', cls: 'num', right: true, cell: (j) => (j.time_finished && j.time_started ? duration((toDate(j.time_finished) - toDate(j.time_started)) / 1000) : '…') },
            ]}
          />
        </Loading>
      </Section>
    </Page>
  );
}
