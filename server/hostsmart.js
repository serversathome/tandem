import { sshExec } from './ssh.js';
import { DISK_RE, digest } from './smartdigest.js';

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
    const r = await sshExec(target(id), cmd, { timeout: 90000 });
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
    const r = await sshExec(target(id), `smartctl -t ${t} /dev/${disk} 2>&1`, { timeout: 30000 });
    cache.delete(id);
    if (!/has begun|Self-test has started|test has begun/i.test(r.out)) throw new Error(r.out.trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 220) || 'The disk did not start the test');
    const eta = /Please wait (\d+) minutes/.exec(r.out);
    return { started: true, minutes: eta ? Number(eta[1]) : null };
  }
  return { list, test };
}
