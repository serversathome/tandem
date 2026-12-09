import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { pveOf, tnOf } from '../api.js';
import { StatusCtx } from '../ctx.js';
import { useLive } from '../hooks.js';
import { ago } from '../format.js';
import { nasDependents } from '../links.js';
import { Btn, Loading, Page, Section, Status, Table } from '../ui.jsx';

const INTERNAL = /(^|\/)(\.system|\.ix-virt|ix-apps|ix-applications)(\/|$)/;
const settle = (list, fn) => Promise.all(list.map((s) => fn(s).then((data) => ({ s, data }), (e) => ({ s, error: e.message }))));
const Tag = ({ s }) => <span className={`tag kind-${s.kind}`}>{s.name}</span>;

/* ---------- everything, at a glance: updates and what is not protected ---------- */
export function Fleet() {
  const status = useContext(StatusCtx);
  const hosts = status.servers.filter((x) => x.kind === 'pve' && !x.problem);
  const nas = status.servers.filter((x) => x.kind === 'tn' && !x.problem);
  const go = (s, path) => { status.select(s.kind, s.id); window.location.hash = path; };

  // What each server could update to, and what would feel a restart.
  const upd = useLive(async () => {
    const p = await settle(hosts, async (s) => {
      const api = pveOf(s.id);
      const [ver, nodes] = await Promise.all([api.get('/version'), api.get('/nodes')]);
      const counts = await Promise.all(nodes.filter((n) => n.status === 'online').map((n) => api.get(`/nodes/${n.node}/apt/update`).then((l) => l.length, () => null)));
      return { version: ver.version, packages: counts.every((c) => c == null) ? null : counts.reduce((a, c) => a + (c || 0), 0), nodes: nodes.length };
    });
    const t = await settle(nas, async (s) => {
      const tn = tnOf(s.id);
      const [info, st, apps, deps] = await Promise.all([tn('system.info'), tn('update.status').catch(() => null), tn('app.query').catch(() => []), hosts.length ? nasDependents(s.url, tn).catch(() => []) : []]);
      const nv = st && st.status && st.status.new_version;
      return { version: info.version, next: nv ? nv.version : null, apps: apps.filter((a) => a.upgrade_available).length, running: deps.flatMap((d) => d.guests.filter((g) => g.running).map((g) => g.name)) };
    });
    return [...p, ...t];
  }, [], 120000);

  // What has no safety net.
  const prot = useLive(async () => {
    const guests = await settle(hosts, async (s) => {
      const api = pveOf(s.id);
      const res = await api.get('/cluster/resources');
      const stores = res.filter((r) => r.type === 'storage' && r.status === 'available' && String(r.content || '').split(',').includes('backup'));
      const seen = new Set();
      const last = {};
      for (const st of stores) {
        if (st.shared && seen.has(st.storage)) continue;
        seen.add(st.storage);
        const list = await api.get(`/nodes/${st.node}/storage/${st.storage}/content`, { content: 'backup' }).catch(() => []);
        for (const b of list) if (b.vmid != null) last[b.vmid] = Math.max(last[b.vmid] || 0, b.ctime || 0);
      }
      return res.filter((r) => (r.type === 'qemu' || r.type === 'lxc') && !r.template).map((g) => ({ g, last: last[g.vmid] || 0 }));
    });
    const sets = await settle(nas, async (s) => {
      const tn = tnOf(s.id);
      const [ds, snaps, repl, cloud] = await Promise.all([
        tn('pool.dataset.query', [], { extra: { flat: true, properties: [] } }),
        tn('pool.snapshottask.query').catch(() => []), tn('replication.query').catch(() => []), tn('cloudsync.query').catch(() => []),
      ]);
      const under = (d, root, rec) => d === root || (rec && d.startsWith(root + '/'));
      // a schedule on a dataset inside this one counts as partly covered, so only fully bare ones are listed
      const touched = (d, roots) => roots.some((r) => under(d, r.root, r.rec) || r.root.startsWith(d + '/'));
      const snapRoots = snaps.filter((t) => t.enabled).map((t) => ({ root: t.dataset, rec: t.recursive }));
      const copyRoots = [...repl.filter((t) => t.enabled).flatMap((t) => t.source_datasets.map((d) => ({ root: d, rec: t.recursive !== false }))), ...cloud.filter((t) => t.enabled && t.direction === 'PUSH' && t.path).map((t) => ({ root: String(t.path).replace(/^\/mnt\//, ''), rec: true }))];
      return ds.filter((d) => d.id.split('/').length === 2 && !INTERNAL.test(d.id)).map((d) => ({ id: d.id, snaps: touched(d.id, snapRoots), copy: touched(d.id, copyRoots) }));
    });
    return { guests, sets };
  }, [], 300000);

  const week = Date.now() / 1000 - 7 * 86400;
  const bareGuests = prot.data ? prot.data.guests.flatMap((x) => (x.data || []).filter((r) => r.last < week).map((r) => ({ ...r, s: x.s }))) : [];
  const bareSets = prot.data ? prot.data.sets.flatMap((x) => (x.data || []).filter((r) => !r.snaps || !r.copy).map((r) => ({ ...r, s: x.s }))) : [];

  return (
    <Page title="Health & updates" lede="Every server in one list: what can be updated, what a restart would interrupt, and what has no backup.">
      <Section title="Updates" hint="Choose a server to update it on its own page. Restart a TrueNAS only when the machines that keep their disks on it can pause." actions={<Btn onClick={upd.reload}>Check again</Btn>}>
        <Loading state={upd}>
          <Table
            rows={upd.data || []}
            rowKey={(r) => r.s.id}
            onRow={(r) => go(r.s, r.s.kind === 'pve' ? '/pve/node' : '/tn/system')}
            empty="No servers yet"
            cols={[
              { key: 'server', head: 'Server', sort: (r) => r.s.name, cell: (r) => <Tag s={r.s} /> },
              { key: 'kind', head: 'Kind', sort: (r) => r.s.kind, cell: (r) => (r.s.kind === 'pve' ? `Proxmox${r.data && r.data.nodes > 1 ? ` (${r.data.nodes} nodes)` : ''}` : 'TrueNAS') },
              { key: 'version', head: 'Version', cls: 'mono', sort: (r) => (r.data ? r.data.version : ''), cell: (r) => (r.data ? r.data.version : '-') },
              {
                key: 'upd', head: 'System update', sort: (r) => (r.error ? -1 : r.s.kind === 'pve' ? r.data.packages || 0 : r.data.next ? 1 : 0),
                cell: (r) => (r.error ? <Status tone="bad"><span style={{ whiteSpace: 'normal' }}>{r.error}</span></Status>
                  : r.s.kind === 'pve' ? (r.data.packages == null ? <span className="muted">Not checked yet</span> : r.data.packages > 0 ? <Status tone="warn">{r.data.packages} package{r.data.packages === 1 ? '' : 's'}</Status> : <Status tone="good">Up to date</Status>)
                  : r.data.next ? <Status tone="warn">{r.data.next} available</Status> : <Status tone="good">Up to date</Status>),
              },
              { key: 'apps', head: 'App updates', sort: (r) => (r.data && r.data.apps) || 0, cell: (r) => (r.s.kind === 'tn' && r.data ? (r.data.apps ? `${r.data.apps} app${r.data.apps === 1 ? '' : 's'}` : <span className="muted">None</span>) : '-') },
              { key: 'deps', head: 'A restart would pause', cell: (r) => (r.s.kind === 'tn' && r.data ? (r.data.running.length ? <Status tone="warn"><span style={{ whiteSpace: 'normal' }}>{r.data.running.length} running machine{r.data.running.length === 1 ? '' : 's'}: {r.data.running.slice(0, 4).join(', ')}{r.data.running.length > 4 ? '…' : ''}</span></Status> : <span className="muted">Nothing on Proxmox</span>) : r.s.kind === 'pve' ? <span className="muted">Its own machines</span> : '-') },
              { key: 'act', head: '', right: true, cell: (r) => <Btn sm onClick={() => go(r.s, r.s.kind === 'pve' ? '/pve/node' : '/tn/system')}>Open</Btn> },
            ]}
          />
        </Loading>
      </Section>

      {hosts.length > 0 && (
        <Section title="Machines with no recent backup" hint="Virtual machines and containers with no backup in the last 7 days, on any backup storage of their server.">
          <Loading state={prot}>
            <Table
              rows={bareGuests}
              rowKey={(r) => `${r.s.id}/${r.g.id}`}
              onRow={(r) => go(r.s, `/pve/guest/${r.g.node}/${r.g.type}/${r.g.vmid}`)}
              empty="Every machine has a backup from the last week"
              cols={[
                { key: 'name', head: 'Machine', cls: 'name', sort: (r) => r.g.name, cell: (r) => (<>{r.g.name || '(unnamed)'}<span className="sub">ID {r.g.vmid} · {r.g.type === 'qemu' ? 'virtual machine' : 'container'}</span></>) },
                { key: 'server', head: 'Server', sort: (r) => r.s.name, cell: (r) => <Tag s={r.s} /> },
                { key: 'state', head: 'Status', sort: (r) => r.g.status, cell: (r) => (r.g.status === 'running' ? 'Running' : 'Stopped') },
                { key: 'last', head: 'Last backup', sort: (r) => r.last, cell: (r) => (r.last ? <Status tone="warn">{ago(r.last * 1000)}</Status> : <Status tone="bad">Never</Status>) },
              ]}
            />
          </Loading>
        </Section>
      )}

      {nas.length > 0 && (
        <Section title="Datasets with no safety net" hint="Top-level datasets that have no snapshot schedule, or no copy leaving the server (replication or cloud sync). A snapshot protects against mistakes; only a copy elsewhere protects against losing the server.">
          <Loading state={prot}>
            <Table
              rows={bareSets}
              rowKey={(r) => `${r.s.id}/${r.id}`}
              onRow={(r) => go(r.s, '/tn/protection')}
              empty="Every dataset has snapshots and a copy elsewhere"
              cols={[
                { key: 'id', head: 'Dataset', cls: 'name' },
                { key: 'server', head: 'Server', sort: (r) => r.s.name, cell: (r) => <Tag s={r.s} /> },
                { key: 'snaps', head: 'Snapshot schedule', sort: (r) => (r.snaps ? 1 : 0), cell: (r) => (r.snaps ? <Status tone="good">Yes</Status> : <Status tone="warn">None</Status>) },
                { key: 'copy', head: 'Copy elsewhere', sort: (r) => (r.copy ? 1 : 0), cell: (r) => (r.copy ? <Status tone="good">Yes</Status> : <Status tone="bad">None</Status>) },
              ]}
            />
          </Loading>
        </Section>
      )}
    </Page>
  );
}

/* ---------- find anything on any server ---------- */
export function SearchAll({ close }) {
  const status = useContext(StatusCtx);
  const [q, setQ] = useState('');
  const [items, setItems] = useState(null);
  const box = useRef(null);
  useEffect(() => {
    if (box.current) box.current.focus();
    (async () => {
      const servers = status.servers.filter((x) => !x.problem);
      const out = [];
      await Promise.all(servers.map(async (s) => {
        try {
          if (s.kind === 'pve') {
            const res = await pveOf(s.id).get('/cluster/resources');
            res.filter((r) => r.type === 'qemu' || r.type === 'lxc').forEach((g) => out.push({ s, kind: g.type === 'qemu' ? 'Virtual machine' : 'Container', name: g.name || `ID ${g.vmid}`, sub: `ID ${g.vmid} · ${g.status}`, path: `/pve/guest/${g.node}/${g.type}/${g.vmid}` }));
            res.filter((r) => r.type === 'storage').forEach((x) => out.push({ s, kind: 'Storage', name: x.storage, sub: `on ${x.node}`, path: `/pve/storage/${x.node}/${x.storage}` }));
          } else {
            const tn = tnOf(s.id);
            const [ds, apps, smb, nfs] = await Promise.all([tn('pool.dataset.query', [], { extra: { flat: true, properties: [] } }).catch(() => []), tn('app.query').catch(() => []), tn('sharing.smb.query').catch(() => []), tn('sharing.nfs.query').catch(() => [])]);
            ds.filter((d) => !INTERNAL.test(d.id)).forEach((d) => out.push({ s, kind: d.id.includes('/') ? 'Dataset' : 'Pool', name: d.id, sub: '', path: `/tn/snapshots/${d.id}` }));
            apps.forEach((a) => out.push({ s, kind: 'App', name: (a.metadata && a.metadata.title) || a.name, sub: String(a.state).toLowerCase(), path: '/tn/apps' }));
            smb.forEach((x) => out.push({ s, kind: 'Share (SMB)', name: x.name, sub: x.path, path: '/tn/shares' }));
            nfs.forEach((x) => out.push({ s, kind: 'Share (NFS)', name: x.path, sub: '', path: '/tn/shares' }));
          }
        } catch {}
      }));
      setItems(out.sort((a, b) => a.name.localeCompare(b.name)));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const hits = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!items || !t) return [];
    return items.filter((i) => `${i.name} ${i.sub} ${i.kind} ${i.s.name}`.toLowerCase().includes(t)).slice(0, 40);
  }, [q, items]);
  const open = (i) => { status.select(i.s.kind, i.s.id); window.location.hash = i.path; close(true); };
  return (
    <>
      <div className="dlg-body">
        <h2>Find anything</h2>
        <input ref={box} className="search find-box" type="search" value={q} placeholder="A machine, dataset, app, share or storage, on any server" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) open(hits[0]); }} />
        <div className="find-list">
          {!items ? <p className="muted">Looking through your servers…</p> : !q.trim() ? <p className="muted">{items.length.toLocaleString()} things on {status.servers.length} server{status.servers.length === 1 ? '' : 's'}. Start typing.</p> : hits.length === 0 ? <p className="muted">Nothing matches.</p> : hits.map((i, k) => (
            <button key={k} type="button" className="find-hit" onClick={() => open(i)}>
              <span className="find-kind">{i.kind}</span>
              <span className="find-name"><b>{i.name}</b>{i.sub ? <i>{i.sub}</i> : null}</span>
              <Tag s={i.s} />
            </button>
          ))}
        </div>
      </div>
      <div className="dlg-foot"><button type="button" className="btn" onClick={() => close(false)}>Close</button></div>
    </>
  );
}
