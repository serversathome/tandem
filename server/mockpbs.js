// Sample Proxmox Backup Server for the demo: one datastore that is doing fine, with one
// verify failure and one aborted clean-up, so the page has something to point at.
const GB = 1024 ** 3;
const now = () => Math.floor(Date.now() / 1000);

export function makeMockPbs() {
  const store = 'backups';
  const guests = [['vm', '100', 'home-assistant'], ['vm', '101', 'windows-11'], ['vm', '102', 'docker-host'], ['ct', '110', 'pihole'], ['ct', '111', 'nginx-proxy'], ['ct', '112', 'jellyfin'], ['ct', '113', 'paperless'], ['ct', '114', 'old-wiki']];
  const snaps = [];
  guests.forEach(([type, id, name], g) => {
    for (let d = 6; d >= 0; d--) {
      const t = now() - d * 86400 - 3600 * 5 - g * 300;
      const state = d === 0 ? null : id === '113' && d === 2 ? 'failed' : 'ok';
      snaps.push({ 'backup-type': type, 'backup-id': id, 'backup-time': t, comment: name, owner: 'pve@pbs', protected: id === '100' && d === 6, size: (type === 'vm' ? 32 : 6) * GB * (1 + g / 10), ...(state ? { verification: { state, upid: 'UPID:pbs:demo' } } : {}) });
    }
  });
  const upid = (type, id) => `UPID:pbs:0000:0000:0000:${now().toString(16)}:${type}:${id}:root@pam:`;
  const gc = { 'disk-bytes': 410 * GB, 'index-data-bytes': 3900 * GB, 'disk-chunks': 181000, 'index-file-count': 168, 'pending-bytes': 7.4 * GB, 'pending-chunks': 4100, 'removed-bytes': 12.6 * GB, 'removed-chunks': 6900, 'removed-bad': 0, 'still-bad': 0, schedule: 'daily', store, duration: 240, 'last-run-endtime': now() - 3600 * 9, 'last-run-state': 'OK', 'next-run': now() + 3600 * 15, upid: upid('garbage_collection', store) };
  const usage = { store, total: 2000 * GB, used: 428 * GB, avail: 1572 * GB, 'backend-type': 'filesystem', 'estimated-full-date': now() + 86400 * 610, history: Array.from({ length: 60 }, (_, k) => 0.19 + k * 0.0004), 'gc-status': gc };
  const tasks = [
    { upid: upid('verificationjob', 'backups:v-weekly'), worker_type: 'verificationjob', worker_id: 'backups:v-weekly', user: 'root@pam', starttime: now() - 3600 * 30, endtime: now() - 3600 * 29, status: 'verification failed - please check the log for details', node: 'localhost' },
    { upid: upid('backup', 'backups:ct-113'), worker_type: 'backup', worker_id: 'backups:ct/113', user: 'pve@pbs', starttime: now() - 3600 * 5, endtime: now() - 3600 * 5 + 90, status: 'OK', node: 'localhost' },
    { upid: upid('prunejob', store), worker_type: 'prunejob', worker_id: store, user: 'root@pam', starttime: now() - 3600 * 9, endtime: now() - 3600 * 9 + 20, status: 'OK', node: 'localhost' },
    { upid: upid('garbage_collection', store), worker_type: 'garbage_collection', worker_id: store, user: 'root@pam', starttime: now() - 3600 * 9, endtime: now() - 3600 * 9 + 240, status: 'OK', node: 'localhost' },
  ];
  const routes = {
    '/version': () => ({ version: '4.2', release: '15', repoid: 'demo' }),
    '/admin/datastore': () => [{ store, comment: 'On the backup NAS', 'backend-type': 'filesystem', 'mount-status': 'nonremovable' }],
    '/status/datastore-usage': () => [usage],
    [`/admin/datastore/${store}/status`]: () => ({ total: usage.total, used: usage.used, avail: usage.avail, 'backend-type': 'filesystem' }),
    [`/admin/datastore/${store}/gc`]: () => gc,
    [`/config/datastore/${store}`]: () => ({ name: store, path: '/mnt/datastore/backups', 'gc-schedule': 'daily', comment: 'On the backup NAS' }),
    [`/admin/datastore/${store}/snapshots`]: () => snaps,
    [`/admin/datastore/${store}/groups`]: () => guests.map(([type, id]) => ({ 'backup-type': type, 'backup-id': id, 'backup-count': 7, 'last-backup': now() - 3600 * 5, owner: 'pve@pbs' })),
    '/admin/verify': () => [{ id: 'v-weekly', store, schedule: 'sat 05:00', 'ignore-verified': true, 'outdated-after': 30, 'last-run-endtime': now() - 3600 * 29, 'last-run-state': 'verification failed - please check the log for details', 'next-run': now() + 86400 * 5 }],
    '/admin/prune': () => [{ id: 'daily-prune', store, schedule: 'daily', 'keep-daily': 7, 'keep-weekly': 4, 'keep-monthly': 6, 'last-run-endtime': now() - 3600 * 9, 'last-run-state': 'OK', 'next-run': now() + 3600 * 15 }],
    '/admin/sync': () => [],
    '/admin/gc': () => [gc],
    '/nodes/localhost/status': () => ({ cpu: 0.03, uptime: 86400 * 41, memory: { total: 8 * GB, used: 1.4 * GB, free: 6.6 * GB }, root: { total: 32 * GB, used: 5 * GB, avail: 27 * GB }, kversion: 'Linux 6.17.2-1-pve', cpuinfo: { cpus: 4, model: 'Intel(R) N100' } }),
    '/nodes/localhost/apt/update': () => [{ Package: 'proxmox-backup-server', Version: '4.2.1-1', OldVersion: '4.2.0-1' }, { Package: 'libssl3t64', Version: '3.5.5', OldVersion: '3.5.4' }],
    '/nodes/localhost/tasks': (q) => (q && Number(q.errors) ? tasks.filter((t) => t.status !== 'OK') : tasks),
  };
  return {
    request: async (method, path, query) => {
      if (method !== 'GET' || !routes[path]) throw Object.assign(new Error(`demo: ${method} ${path} is not simulated`), { status: 501 });
      return routes[path](query);
    },
  };
}
