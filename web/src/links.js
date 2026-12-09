import { allServers, pveOf, tn as tnNow } from './api.js';

// Cross-system awareness: which Proxmox storages live on this TrueNAS, and
// which virtual machines and containers keep their disks there. Matching is
// by address: the TrueNAS URL's host plus every address on its interfaces.
// Looks at every Proxmox server Tandem knows. tnFn is the bound call for the
// TrueNAS to ask (default: the one touched last).
export async function nasDependents(truenasUrl, tnFn) {
  const tn = tnFn || tnNow;
  const hosts = allServers('pve');
  const ifaces = await tn('interface.query').catch(() => []);
  const per = await Promise.all(hosts.map((h) => dependentsOn(truenasUrl, ifaces, pveOf(h.id), hosts.length > 1 ? h.name : '', h.id).catch(() => [])));
  return per.flat();
}

async function dependentsOn(truenasUrl, ifaces, pve, hostName, hostId) {

  let host = '';
  try {
    host = new URL(truenasUrl).hostname;
  } catch {}
  const [stores, res] = await Promise.all([pve.get('/storage'), pve.get('/cluster/resources')]);
  const addrs = new Set([host]);
  for (const i of ifaces || []) {
    for (const a of [...(i.aliases || []), ...((i.state && i.state.aliases) || [])]) if (a && a.address) addrs.add(a.address);
  }
  const mine = stores.filter((s) => [s.server, s.portal].some((x) => x && addrs.has(String(x).replace(/:\d+$/, ''))));
  const guests = res.filter((r) => r.type === 'qemu' || r.type === 'lxc');
  return Promise.all(
    mine.map(async (s) => {
      const where = res.find((r) => r.type === 'storage' && r.storage === s.storage && r.status === 'available');
      let ids = new Set();
      if (where) {
        const content = await pve.get(`/nodes/${where.node}/storage/${s.storage}/content`).catch(() => []);
        ids = new Set(content.filter((c) => (c.content === 'images' || c.content === 'rootdir') && c.vmid != null).map((c) => String(c.vmid)));
      }
      return {
        storage: s.storage,
        host: hostName,
        type: s.type,
        source: s.export || s.share || s.datastore || s.target || '',
        holds: String(s.content || '').split(',').filter(Boolean),
        guests: guests.filter((g) => ids.has(String(g.vmid))).map((g) => ({ name: g.name || `ID ${g.vmid}`, running: g.status === 'running', server: hostId, node: g.node, type: g.type, vmid: g.vmid })),
      };
    })
  );
}

// Proxmox nodes that have a newer kernel installed than the one they are running:
// they are up to date on disk, but only use it after a restart.
export async function pendingRestart(pve) {
  const nodes = (await pve.get('/nodes')).filter((n) => n.status === 'online');
  const num = (v) => v.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const newer = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
  const out = await Promise.all(nodes.map(async (n) => {
    try {
      const [st, pk] = await Promise.all([pve.get(`/nodes/${n.node}/status`), pve.get(`/nodes/${n.node}/apt/versions`)]);
      const running = String((st['current-kernel'] || {}).release || '').replace(/-pve$/, '');
      const installed = pk.map((x) => (/^proxmox-kernel-(\d+\.\d+\.\d+-\d+)-pve/.exec(x.Package) || [])[1]).filter(Boolean).sort((a, b) => (newer(a, b) ? -1 : 1))[0];
      return running && installed && newer(installed, running) ? { node: n.node, running, installed } : null;
    } catch {
      return null;
    }
  }));
  return out.filter(Boolean);
}
