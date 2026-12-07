import React, { useContext } from 'react';
import { pve, tn } from '../api.js';
import { StatusCtx } from '../ctx.js';
import { useLive } from '../hooks.js';
import { ago, bytes, duration, pct } from '../format.js';
import { Loading, Meter, Page, Section, Status, Table } from '../ui.jsx';
import { nasDependents } from '../links.js';
import { ALERT_TONE } from './tn.jsx';

function Attention({ items, allClear }) {
  if (!items.length) {
    return (
      <ul className="list">
        <li><Status tone="good">{allClear}</Status></li>
      </ul>
    );
  }
  return (
    <ul className="list">
      {items.map((it, i) => (
        <li key={i}>
          <span className="grow">
            <Status tone={it.tone}><span style={{ whiteSpace: 'normal' }}>{it.text}</span></Status>
          </span>
          {it.href && <a className="btn sm" href={it.href}>{it.cta || 'Look'}</a>}
        </li>
      ))}
    </ul>
  );
}

function ProxmoxHost() {
  const st = useLive(async () => {
    const [res, tasks] = await Promise.all([pve.get('/cluster/resources'), pve.get('/cluster/tasks').catch(() => [])]);
    const nodes = res.filter((r) => r.type === 'node');
    const first = nodes[0];
    const detail = first && first.status === 'online' ? await pve.get(`/nodes/${first.node}/status`).catch(() => null) : null;
    return { res, tasks, nodes, detail };
  }, [], 6000);
  const d = st.data;

  let body = null;
  if (d) {
    const guests = d.res.filter((r) => (r.type === 'qemu' || r.type === 'lxc') && !r.template);
    const running = guests.filter((g) => g.status === 'running');
    const stores = d.res.filter((r) => r.type === 'storage' && r.maxdisk).sort((a, b) => a.storage.localeCompare(b.storage));
    const seen = new Set();
    const uniqueStores = stores.filter((s) => (s.shared ? !seen.has(s.storage) && seen.add(s.storage) : true));
    const cpu = d.nodes.reduce((a, n) => a + (n.cpu || 0) * (n.maxcpu || 0), 0);
    const maxcpu = d.nodes.reduce((a, n) => a + (n.maxcpu || 0), 0);
    const mem = d.nodes.reduce((a, n) => a + (n.mem || 0), 0);
    const maxmem = d.nodes.reduce((a, n) => a + (n.maxmem || 0), 0);
    const dayAgo = Date.now() / 1000 - 86400;
    const failed = d.tasks.filter((t) => t.endtime && t.endtime > dayAgo && t.status && t.status !== 'OK' && !/^WARNINGS/.test(t.status));
    const attention = [
      ...d.nodes.filter((n) => n.status !== 'online').map((n) => ({ tone: 'bad', text: `Host ${n.node} is offline` })),
      ...d.res.filter((r) => r.type === 'storage' && r.status !== 'available').map((s) => ({ tone: 'bad', text: `Storage ${s.storage} is unavailable`, href: '#/pve/storage' })),
      ...uniqueStores.filter((s) => pct(s.disk, s.maxdisk) >= 85).map((s) => ({ tone: 'warn', text: `Storage ${s.storage} is ${pct(s.disk, s.maxdisk).toFixed(0)}% full`, href: '#/pve/storage' })),
      ...(failed.length ? [{ tone: 'bad', text: `${failed.length} task${failed.length === 1 ? '' : 's'} failed in the last 24 hours`, href: '#/pve/tasks', cta: 'See which' }] : []),
    ];
    const first = d.nodes[0];
    body = (
      <>
        <div className="host-head">
          <div>
            <div className="eyebrow pve">Proxmox</div>
            <h2>{d.nodes.length === 1 ? first.node : `${d.nodes.length} hosts`}</h2>
            <div className="host-meta">
              {d.detail ? `${String(d.detail.pveversion || '').replace('pve-manager/', 'version ').split('/')[0]} · up ${duration(d.detail.uptime)}` : ''}
            </div>
          </div>
          <Status tone={d.nodes.every((n) => n.status === 'online') ? 'good' : 'bad'}>{d.nodes.every((n) => n.status === 'online') ? 'Online' : 'Problem'}</Status>
        </div>
        <div className="host-meters">
          <Meter label="Processor" value={maxcpu ? (cpu / maxcpu) * 100 : 0} />
          <Meter label="Memory" value={pct(mem, maxmem)} text={`${bytes(mem)} / ${bytes(maxmem)}`} />
        </div>
        <div className="figures">
          <div className="figure"><b>{running.length}</b><span>running</span></div>
          <div className="figure"><b>{guests.length - running.length}</b><span>stopped</span></div>
          <div className="figure"><b>{guests.length}</b><span>VMs and containers</span></div>
        </div>
        <div className="subhead">Needs attention</div>
        <Attention items={attention} allClear="Nothing needs you right now" />
        <div className="subhead">Storage</div>
        <ul className="list">
          {uniqueStores.map((s) => (
            <li key={s.id}>
              <span style={{ width: 130, fontWeight: 600 }}>{s.storage}</span>
              <span className="grow"><Meter compact value={pct(s.disk, s.maxdisk)} text={`${bytes(s.disk)} / ${bytes(s.maxdisk)}`} /></span>
            </li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <div className="host pve-scope">
      <Loading state={st}>{body}</Loading>
    </div>
  );
}

function TrueNASHost() {
  const st = useLive(async () => {
    const [info, pools, alerts, rt, apps] = await Promise.all([
      tn('system.info'),
      tn('pool.query'),
      tn('alert.list').catch(() => []),
      tn('tandem.realtime').catch(() => null),
      tn('app.query').catch(() => []),
    ]);
    return { info, pools, alerts, rt, apps };
  }, [], 6000);
  const d = st.data;

  let body = null;
  if (d) {
    const rt = d.rt || {};
    const cpuPct = rt.cpu && rt.cpu.cpu ? rt.cpu.cpu.usage : null;
    const m = rt.memory || {};
    const memTotal = m.physical_memory_total || d.info.physmem;
    const memAvail = m.physical_memory_available;
    const active = d.alerts.filter((a) => !a.dismissed);
    const healthy = d.pools.every((p) => p.status === 'ONLINE' && p.healthy);
    const attention = [
      ...d.pools.filter((p) => !(p.status === 'ONLINE' && p.healthy)).map((p) => ({ tone: 'bad', text: `Pool ${p.name} is ${String(p.status).toLowerCase()}`, href: '#/tn/storage' })),
      ...d.pools.filter((p) => pct(p.allocated, p.size) >= 80 && !active.some((a) => String(a.formatted).includes(`"${p.name}"`) && /space|usage|full/i.test(a.formatted))).map((p) => ({ tone: 'warn', text: `Pool ${p.name} is ${pct(p.allocated, p.size).toFixed(0)}% full. ZFS slows down above 80%.`, href: '#/tn/storage' })),
      ...active.slice(0, 4).map((a) => ({ tone: ALERT_TONE[a.level] || 'off', text: String(a.formatted).split('\n')[0].slice(0, 160), href: '#/tn/alerts' })),
      ...(active.length > 4 ? [{ tone: 'off', text: `and ${active.length - 4} more alerts`, href: '#/tn/alerts', cta: 'See all' }] : []),
    ];
    body = (
      <>
        <div className="host-head">
          <div>
            <div className="eyebrow tn">TrueNAS</div>
            <h2>{d.info.hostname}</h2>
            <div className="host-meta">version {d.info.version} · up {duration(d.info.uptime_seconds)}</div>
          </div>
          <Status tone={healthy ? 'good' : 'bad'}>{healthy ? 'Healthy' : 'Problem'}</Status>
        </div>
        <div className="host-meters">
          {cpuPct != null ? <Meter label="Processor" value={cpuPct} /> : <Meter label="Load" value={pct(d.info.loadavg ? d.info.loadavg[0] : 0, d.info.cores)} text={d.info.loadavg ? d.info.loadavg[0].toFixed(2) : '-'} />}
          {memAvail != null ? <Meter label="Memory" value={pct(memTotal - memAvail, memTotal)} text={`${bytes(memTotal - memAvail)} / ${bytes(memTotal)}`} /> : <div><div className="meter-top"><span className="lbl">Memory</span></div>{bytes(memTotal)}</div>}
        </div>
        <div className="figures">
          <div className="figure"><b>{d.pools.length}</b><span>pool{d.pools.length === 1 ? '' : 's'}</span></div>
          <div className="figure"><b>{active.length}</b><span>active alert{active.length === 1 ? '' : 's'}</span></div>
          <div className="figure"><b>{d.apps.filter((a) => a.state === 'RUNNING').length}</b><span>apps running</span></div>
        </div>
        <div className="subhead">Needs attention</div>
        <Attention items={attention} allClear="Nothing needs you right now" />
        <div className="subhead">Pools</div>
        <ul className="list">
          {d.pools.map((p) => (
            <li key={p.name}>
              <span style={{ width: 130, fontWeight: 600 }}>{p.name}</span>
              <span className="grow"><Meter compact value={pct(p.allocated, p.size)} text={`${bytes(p.allocated)} / ${bytes(p.size)}`} /></span>
            </li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <div className="host tn-scope">
      <Loading state={st}>{body}</Loading>
    </div>
  );
}

const HOLDS = { images: 'VM disks', rootdir: 'container disks', backup: 'backups', iso: 'install images', vztmpl: 'templates', snippets: 'snippets', import: 'imports' };

function Dependencies({ url }) {
  const st = useLive(() => nasDependents(url), [url], 60000);
  if (!st.data || st.data.length === 0) return null;
  return (
    <Section title="How they depend on each other" hint="Proxmox storage that lives on this TrueNAS. If TrueNAS restarts or stops sharing, these are what feel it.">
      <Table
        rows={st.data}
        rowKey={(d) => d.storage}
        cols={[
          { key: 'storage', head: 'Proxmox storage', cls: 'name', cell: (d) => (<>{d.storage}<span className="sub">{String(d.type).toUpperCase()}{d.source ? ` · ${d.source}` : ''}</span></>) },
          { key: 'holds', head: 'Holds', cell: (d) => d.holds.map((h) => HOLDS[h] || h).join(', ') },
          { key: 'guests', head: 'Machines with disks here', cell: (d) => (d.guests.length ? d.guests.map((g) => g.name).join(', ') : <span className="muted">None</span>) },
          { key: 'impact', head: 'If TrueNAS goes down', cell: (d) => (d.guests.some((g) => g.running) ? <Status tone="warn">{d.guests.filter((g) => g.running).length} running machine{d.guests.filter((g) => g.running).length === 1 ? '' : 's'} would freeze</Status> : d.holds.includes('backup') ? <Status tone="off">Backups to it would fail</Status> : <Status tone="off">Nothing running is affected</Status>) },
        ]}
      />
    </Section>
  );
}

export default function Overview() {
  const status = useContext(StatusCtx);
  const none = !status.proxmox.configured && !status.truenas.configured;
  return (
    <Page title="Overview" lede="How your servers are doing right now, and anything that needs you.">
      {none ? (
        <div className="empty">
          <strong>No servers connected yet</strong>
          Set PROXMOX_URL and PROXMOX_API_TOKEN, and TRUENAS_URL and TRUENAS_API_KEY, in the container's environment, then restart it. Or set DEMO_MODE=true to look around with sample data.
        </div>
      ) : (
        <div className="hosts">
          {status.proxmox.configured && <ProxmoxHost />}
          {status.truenas.configured && <TrueNASHost />}
        </div>
      )}
      {status.proxmox.configured && status.truenas.configured && <Dependencies url={status.truenas.url} />}
    </Page>
  );
}
