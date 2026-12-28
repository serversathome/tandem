import { sshExec } from './ssh.js';
import { DISK_RE, digest } from './smartdigest.js';

export const parseVmSwap = (text) => Object.fromEntries([...String(text).matchAll(/^TANDEM_SWAP \S*\/(\d+)\.scope\/memory\.swap\.current (\d+)$/gm)].map((m) => [m[1], Number(m[2])]));

// Disk health on a Proxmox VE or backup server host through Tandem's SSH key: the full
// smartctl report (with the self-test history the Proxmox API leaves out), and starting a
// short or long self-test. Without shell access the pages fall back to the Proxmox API.
export function makeHostSmart({ servers, demo }) {
  const cache = new Map(); // server id -> { t, data }
  const target = (id) => {
    const t = servers.sshTarget(String(id || ''));
    if (!t) throw new Error('Tandem needs shell access to this server for this. Set it up on the Servers page.');
    return t;
  };
  async function list(id, force) {
    const hit = cache.get(id);
    if (!force && hit && Date.now() - hit.t < 180000) return hit.data;
    if (demo) return [];
    // every whole disk the kernel knows, then smartctl for each
    const cmd = "for d in $(lsblk -dno NAME,TYPE | awk '$2==\"disk\"{print $1}'); do printf '\\nTANDEM_DISK %s\\n' $d; smartctl -x --json=c /dev/$d 2>&1; done; printf '\\nTANDEM_END\\n'";
    const r = await sshExec(target(id), cmd, { timeout: 90000, sudo: true });
    const text = r.out;
    const from = text.indexOf('\nTANDEM_DISK');
    const parts = (from >= 0 ? text.slice(from) : '').split('\nTANDEM_END')[0].split(/\nTANDEM_DISK (\S+)\n/);
    const data = [];
    for (let k = 1; k < parts.length; k += 2) if (DISK_RE.test(parts[k])) data.push(digest(parts[k], parts[k + 1] || ''));
    cache.set(id, { t: Date.now(), data });
    return data;
  }
  async function test(id, disk, kind) {
    if (!DISK_RE.test(String(disk))) throw new Error('Bad disk name');
    if (demo) return { started: true, minutes: kind === 'long' ? 480 : 2, demo: true };
    const t = kind === 'long' ? 'long' : 'short';
    const r = await sshExec(target(id), `smartctl -t ${t} /dev/${disk} 2>&1`, { timeout: 30000, sudo: true });
    cache.delete(id);
    if (!/has begun|Self-test has started|test has begun/i.test(r.out)) throw new Error(r.out.trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 220) || 'The disk did not start the test');
    const eta = /Please wait (\d+) minutes/.exec(r.out);
    return { started: true, minutes: eta ? Number(eta[1]) : null };
  }
  // The ZFS cache (ARC) size and its ceiling, for the memory ring. A backup server's API does not
  // report it, so it is read over SSH: one fixed, read-only command. null without ZFS or shell.
  const arcCache = new Map();
  async function arc(id) {
    const hit = arcCache.get(id);
    if (hit && Date.now() - hit.t < 30000) return hit.data;
    let data = null;
    if (demo) data = id === 'demo-pbs' ? { size: 0.9 * 1024 ** 3, max: 4 * 1024 ** 3 } : null; // the demo's on-hardware backup server keeps its datastore on ZFS
    else if (servers.sshTarget(String(id || ''))) {
      const r = await sshExec(target(id), "awk '$1==\"size\"||$1==\"c_max\"{print $1, $3}' /proc/spl/kstat/zfs/arcstats 2>/dev/null; true", { timeout: 15000 }).catch(() => null);
      const m = r && Object.fromEntries((r.out.match(/^(size|c_max) \d+$/gm) || []).map((l) => l.split(' ')).map(([k, v]) => [k, Number(v)]));
      if (m && m.size != null) data = { size: m.size, max: m.c_max || null };
    }
    arcCache.set(id, { t: Date.now(), data });
    return data;
  }
  // How much of each virtual machine's memory the host has moved to its swap. Proxmox reports
  // swap for containers only; the kernel keeps the figure for every machine's process group.
  async function vmSwap(id) {
    if (demo) return id === 'demo-pve2' ? { 100: 96 * 1024 ** 2 } : { 100: 212 * 1024 ** 2, 101: 1.1 * 1024 ** 3, 102: 0 };
    if (!servers.sshTarget(String(id || ''))) return null;
    const r = await sshExec(target(id), 'for f in /sys/fs/cgroup/qemu.slice/[0-9]*.scope/memory.swap.current; do [ -r "$f" ] && echo "TANDEM_SWAP $f $(cat "$f")"; done; true', { timeout: 15000 });
    return parseVmSwap(r.out);
  }
  return { list, test, arc, vmSwap };
}
