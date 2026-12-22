import { sshExec } from './ssh.js';

// The processor temperature of a server on its own hardware. Virtual machines and containers
// have no sensor of their own (a container would show its host's), so they give null.
//  - TrueNAS records it every second: read over its API, reduced to the hottest core per minute.
//  - Proxmox VE and Backup Server have no API for it: the kernel's sensors are read over
//    Tandem's shell access with one fixed, read-only command.

const VM_MAKER = /qemu|vmware|virtualbox|innotek|xen|bochs|kvm|parallels|openstack|microsoft corporation|google compute|amazon ec2|digitalocean/i;
const VM_PRODUCT = /virtual|standard pc|kvm|vmware|hvm domu|bhyve/i;
export const isVirtual = (i) => VM_MAKER.test(String((i && i.system_manufacturer) || '')) ? !/surface/i.test(String(i.system_product || '')) : VM_PRODUCT.test(String((i && i.system_product) || ''));

export const SENSOR_CMD =
  'v=$(systemd-detect-virt 2>/dev/null); echo "TANDEM_VIRT ${v:-unknown}"; for h in /sys/class/hwmon/hwmon*; do n=$(cat $h/name 2>/dev/null); case "$n" in coretemp|k10temp|zenpower|cpu_thermal) for t in $h/temp*_input; do x=$(cat $t 2>/dev/null) || continue; b=${t%_input}; echo "TANDEM_T $n|$(cat ${b}_label 2>/dev/null)|$x|$(cat ${b}_crit 2>/dev/null)"; done;; esac; done; true';

const sane = (v) => Number.isFinite(v) && v > 0 && v < 130;

// The text SENSOR_CMD prints -> { now, limit } in whole degrees Celsius, or null.
export function parseSensors(text) {
  const virt = (/^TANDEM_VIRT (\S+)/m.exec(text) || [])[1];
  if (virt !== 'none') return null;
  const all = [...String(text).matchAll(/^TANDEM_T ([^|\n]*)\|([^|\n]*)\|(-?\d+)\|(\d*)/gm)]
    .map((m) => ({ label: m[2].trim(), now: Number(m[3]) / 1000, crit: m[4] ? Number(m[4]) / 1000 : null }))
    .filter((x) => sane(x.now));
  if (!all.length) return null;
  // The reading for the whole chip: Intel's "Package id", AMD's real die temperature. Tctl is a
  // fan-control figure that reads too high on some older Threadrippers, which also give Tdie.
  const whole = all.filter((x) => /^Package id/i.test(x.label));
  const die = all.filter((x) => /^Tdie$/i.test(x.label));
  const ctl = all.filter((x) => /^Tctl$/i.test(x.label));
  const use = whole.length ? whole : die.length ? die : ctl.length ? ctl : all;
  const top = use.reduce((a, b) => (b.now > a.now ? b : a)); // two processors: the hotter one
  return { now: Math.round(top.now), limit: top.crit && top.crit >= 60 && top.crit < 130 ? Math.round(top.crit) : null };
}

// TrueNAS's per-second table -> the hottest core of each minute, and now.
export function digestCputemp(graph) {
  const cols = (graph && graph.legend ? graph.legend : []).map((n, k) => [n, k]).filter(([n]) => /^cpu\d*$/.test(n));
  const cores = cols.filter(([n]) => n !== 'cpu');
  const use = (cores.length ? cores : cols).map(([, k]) => k);
  const hot = (row) => {
    const v = use.map((k) => Number(row[k])).filter(sane);
    return v.length ? Math.max(...v) : null;
  };
  const min = new Map();
  let now = null;
  for (const row of (graph && Array.isArray(graph.data) ? graph.data : [])) {
    const v = Array.isArray(row) ? hot(row) : null;
    if (v == null) continue;
    now = v;
    const m = Math.floor(row[0] / 60) * 60000;
    min.set(m, Math.max(min.get(m) || 0, v));
  }
  if (now == null) return null;
  return { now: Math.round(now), limit: null, times: [...min.keys()], values: [...min.values()].map(Math.round) };
}

export function makeCpuTemp({ servers, demo }) {
  const cache = new Map(); // server id -> { t, data }
  const virtual = new Map(); // TrueNAS id -> true or false; hardware does not change under it
  async function read(id, kind) {
    if (demo) {
      if (id === 'demo-pbs2') return null; // the off-site one is a virtual machine
      const base = { 'demo-pve': 54, 'demo-pve2': 47, 'demo-nas': 43, 'demo-nas2': 38 }[id] || 41;
      const wave = (t) => Math.round(base + 3 * Math.sin(t / 420000) + 2 * Math.sin(t / 97000));
      if (kind !== 'tn') return { now: wave(Date.now()), limit: 100 };
      const m = Math.floor(Date.now() / 60000) * 60000;
      const times = Array.from({ length: 60 }, (_, k) => m - (59 - k) * 60000);
      return { now: wave(Date.now()), limit: null, times, values: times.map(wave) };
    }
    if (kind === 'tn') {
      const hit = servers.pick('tn', id);
      if (!virtual.has(id)) virtual.set(id, isVirtual(await hit.client.call('system.info')));
      if (virtual.get(id)) return null;
      const g = await hit.client.call('reporting.netdata_get_data', [[{ name: 'cputemp' }], { unit: 'HOUR' }]);
      return digestCputemp(Array.isArray(g) ? g[0] : null);
    }
    const target = servers.sshTarget(id);
    if (!target) return null;
    return parseSensors((await sshExec(target, SENSOR_CMD, { timeout: 15000 })).out);
  }
  return async function cpuTemp(id, kind) {
    const hit = cache.get(id);
    if (hit && Date.now() - hit.t < (kind === 'tn' ? 25000 : 8000)) return hit.data;
    const data = await read(id, kind).catch(() => null); // no sensor, no permission, not reachable: the card simply leaves it out
    cache.set(id, { t: Date.now(), data });
    return data;
  };
}
