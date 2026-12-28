// Copying things from one server to another.
//
// A dataset goes from one TrueNAS to another (or to another pool of the same one,
// with no SSH) using TrueNAS's own replication:
// Tandem takes a snapshot, makes sure the two servers trust each other over
// SSH, and starts a one-time replication. The data travels directly between
// the two servers, never through Tandem.

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.:\- /]{0,250}$/;

// what the person chose in the wizard, as connect() understands it
const WANT = (d) => (d === 'push' || d === 'pull' ? d : 'auto');
const sshUser = (spec) => (spec && (spec.sshUsername || spec.username)) || 'root';
const sshPort = (spec) => (spec && Number(spec.sshPort)) || 22;

export function makeTransfer({ servers, demo }) {
  const pick = (id) => {
    const hit = servers.pick('tn', String(id || ''));
    if (!hit || !hit.client || !id) throw new Error('That TrueNAS is not connected.');
    return hit;
  };

  // Make `from` able to reach `to` over SSH, and return the id of that saved connection on `from`.
  // Uses one key pair named "tandem" per server and one connection per destination.
  // The connection `from` already has to `to`, if any.
  async function linked(from, to) {
    const have = (await from.client.call('keychaincredential.query', [[['name', '=', `tandem-${to.spec.id}`], ['type', '=', 'SSH_CREDENTIALS']]]))[0];
    return have ? have.id : null;
  }
  async function link(from, to) {
    const name = `tandem-${to.spec.id}`;
    const have = await linked(from, to);
    if (have) return have;
    let key = (await from.client.call('keychaincredential.query', [[['name', '=', 'tandem'], ['type', '=', 'SSH_KEY_PAIR']]]))[0];
    if (!key) {
      const pair = await from.client.call('keychaincredential.generate_ssh_key_pair', []);
      key = await from.client.call('keychaincredential.create', [{ name: 'tandem', type: 'SSH_KEY_PAIR', attributes: { private_key: pair.private_key, public_key: pair.public_key } }]);
    }
    // The receiving side must accept SSH connections.
    const ssh = (await to.client.call('service.query', [[['service', '=', 'ssh']]]))[0];
    if (ssh && ssh.state !== 'RUNNING') {
      await to.client.call('service.update', [ssh.id, { enable: true }]);
      await to.client.call('service.control', ['START', 'ssh', {}]);
    }
    // A short-lived login for `from` to introduce itself to `to` with. Not tied to Tandem's own address.
    const token = await to.client.call('auth.generate_token', [300, {}, false, false]);
    const user = sshUser(to.spec);
    const port = sshPort(to.spec);
    const made = await from.client.call('keychaincredential.remote_ssh_semiautomatic_setup', [
      {
        name, url: to.spec.url, verify_ssl: false, token, admin_username: user, username: user,
        ...(to.spec.sshPassword ? { password: to.spec.sshPassword } : {}),
        private_key: key.id, connect_timeout: 15, sudo: user !== 'root',
      },
    ]);
    if (port !== 22 && made && made.id) {
      await from.client.call('keychaincredential.update', [made.id, { attributes: { ...(made.attributes || {}), port } }]).catch(() => {});
    }
    return made.id;
  }

  // Decide which server opens the connection, and get that saved connection.
  // PUSH: the sending server connects out. PULL: the receiving server fetches.
  // `want` is the person's choice: 'push', 'pull', or 'auto' (whichever can connect).
  async function connect(src, dst, want = 'auto') {
    if (want === 'push' || want === 'pull') {
      const [opener, other] = want === 'push' ? [src, dst] : [dst, src];
      try {
        return { mode: want === 'push' ? 'PUSH' : 'PULL', cred: (await linked(opener, other)) || (await link(opener, other)) };
      } catch (e) {
        throw new Error(`${opener.spec.name} could not connect to ${other.spec.name}: ${e.message} ${want === 'pull' ? `Pull needs ${dst.spec.name} to reach ${src.spec.name} over SSH.` : `Push needs ${src.spec.name} to reach ${dst.spec.name} over SSH.`} Choose Automatic to let Tandem use the direction that works.`);
      }
    }
    // A connection that already exists, in either direction, is used as it is. Trying the
    // other direction again would only knock on a door that is known to be shut, and some
    // routers answer repeated failed attempts by blocking the two servers from each other.
    let mode = 'PUSH';
    let cred = await linked(src, dst);
    if (!cred) {
      cred = await linked(dst, src);
      if (cred) mode = 'PULL';
    }
    if (!cred) try {
      cred = await link(src, dst);
    } catch (e1) {
      try {
        cred = await link(dst, src);
        mode = 'PULL';
      } catch (e2) {
        throw new Error(`The two servers could not be connected. ${src.spec.name} to ${dst.spec.name}: ${e1.message} ${dst.spec.name} to ${src.spec.name}: ${e2.message}`);
      }
    }
    return { mode, cred };
  }

  // Start copying `dataset` on server `from` to `target` on server `to`.
  async function dataset({ from, to, dataset: source, target, recursive, readonly, direction }) {
    if (!NAME.test(String(source || '')) || !NAME.test(String(target || ''))) throw new Error('That dataset name is not valid.');
    if (!String(target).includes('/')) throw new Error('Choose a pool or dataset to put the copy in.');
    // The same server: a copy onto another pool (or elsewhere on this one), with no SSH involved.
    const local = from === to;
    if (local && (target === source || String(target).startsWith(source + '/'))) throw new Error('The copy cannot go inside the dataset it is a copy of. Choose another place.');
    if (demo) {
      // The demo's sample servers have no real disks: just make the copy appear.
      await pick(to).client.call('pool.dataset.create', [{ name: target }]).catch(() => {});
      return { done: true, demo: true, target, snapshot: 'demo', mode: from === to ? 'LOCAL' : WANT(direction) === 'pull' ? 'PULL' : 'PUSH', from: pick(from).spec.name, to: pick(to).spec.name };
    }
    const src = pick(from);
    const dst = local ? src : pick(to);
    const clash = await dst.client.call('pool.dataset.query', [[['id', '=', target]], { extra: { properties: [] } }]);
    if (clash.length) throw new Error(`${target} already exists on ${dst.spec.name}. Choose another name.`);
    // Whichever server can reach the other does the work: sending (push) or fetching (pull).
    const { mode, cred } = local ? { mode: 'PUSH', cred: null } : await connect(src, dst, WANT(direction));
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
    const snapshot = `tandem-${stamp}`;
    await src.client.call('pool.snapshot.create', [{ dataset: source, name: snapshot, recursive: !!recursive }]);
    const runner = mode === 'PUSH' ? src : dst;
    const far = mode === 'PUSH' ? dst : src;
    const r = await runner.client.call('replication.run_onetime', [
      {
        direction: mode, ...(local ? { transport: 'LOCAL' } : { transport: 'SSH', ssh_credentials: cred, sudo: sshUser(far.spec) !== 'root' }),
        source_datasets: [source], target_dataset: target, recursive: !!recursive,
        name_regex: `^${snapshot}$`, retention_policy: 'NONE', readonly: readonly ? 'SET' : 'IGNORE', retries: 2,
      },
    ]);
    const running = r && r.tandem_job_running;
    return { done: !running, job: running ? r.job : null, runOn: runner.spec.id, mode, snapshot, target, from: src.spec.name, to: dst.spec.name };
  }

  // The switched-on snapshot schedules that already cover `source` itself, and whose names
  // Tandem can reproduce for the first run. One that skips child datasets does not count
  // when the children are wanted too.
  async function existingSchedules(client, source, recursive) {
    const all = await client.call('pool.snapshottask.query', [[['dataset', '=', source]]]).catch(() => []);
    return all.filter((t) => t.dataset === source && t.enabled !== false && (!recursive || t.recursive) && typeof t.naming_schema === 'string' && !/%(?![YmdHMS])/.test(t.naming_schema));
  }

  // Keep `dataset` on server `from` backed up to `target` on server `to`, on a schedule.
  // This makes ordinary TrueNAS tasks (a snapshot schedule on the sending server and a
  // replication task), so they show up, and can be changed or removed, in TrueNAS itself too.
  async function backup({ from, to, dataset: source, target, recursive, every, hour, weekday, keepValue, keepUnit, direction }) {
    if (!NAME.test(String(source || '')) || !NAME.test(String(target || ''))) throw new Error('That dataset name is not valid.');
    if (!String(target).includes('/')) throw new Error('Choose a pool or dataset to keep the backup in.');
    // The same server: a backup onto another pool, which TrueNAS does as a local replication.
    const local = from === to;
    if (local && (target === source || String(target).startsWith(source + '/'))) throw new Error('The backup cannot go inside the dataset it is a backup of. Choose another place.');
    const h = Math.max(0, Math.min(23, Number(hour) || 0));
    const wd = Math.max(0, Math.min(6, Number(weekday) || 0));
    const units = ['HOUR', 'DAY', 'WEEK', 'MONTH', 'YEAR'];
    const lifetime_unit = units.includes(keepUnit) ? keepUnit : 'WEEK';
    const lifetime_value = Math.max(1, Math.min(999, Number(keepValue) || 2));
    if (demo) {
      // The demo: make the copy and the two tasks appear on the sample servers.
      const s0 = pick(from).client;
      await pick(to).client.call('pool.dataset.create', [{ name: target }]).catch(() => {});
      const had = (await existingSchedules(s0, source, recursive))[0];
      const st = had || await s0.call('pool.snapshottask.create', [{ dataset: source, recursive: !!recursive, lifetime_value, lifetime_unit, schedule: every === 'hour' ? { hour: '*' } : { hour: String(h), dow: every === 'week' ? String(wd) : '*' } }]).catch(() => null);
      const dmode = local ? 'PUSH' : WANT(direction) === 'pull' ? 'PULL' : 'PUSH';
      await pick(dmode === 'PULL' ? to : from).client.call('replication.create', [{ name: `Tandem backup: ${source} to ${local ? '' : pick(to).spec.name + ' '}${target}`, transport: local ? 'LOCAL' : 'SSH', direction: dmode, ssh_credentials: local ? null : { id: 0, name: `tandem-${dmode === 'PULL' ? from : to}` }, source_datasets: [source], target_dataset: target }]).catch(() => {});
      return { done: true, demo: true, target, snapshotTask: st && st.id, reused: !!had, mode: local ? 'LOCAL' : dmode, from: pick(from).spec.name, to: pick(to).spec.name };
    }
    const src = pick(from);
    const dst = local ? src : pick(to);
    const clash = await dst.client.call('pool.dataset.query', [[['id', '=', target]], { extra: { properties: [] } }]);
    if (clash.length) throw new Error(`${target} already exists on ${dst.spec.name}. Choose another name.`);
    const { mode, cred } = local ? { mode: 'PUSH', cred: null } : await connect(src, dst, WANT(direction));
    const schedule = every === 'hour' ? { minute: '0', hour: '*', dom: '*', month: '*', dow: '*' } : { minute: '0', hour: String(h), dom: '*', month: '*', dow: every === 'week' ? String(wd) : '*' };
    // A dataset that already has a snapshot schedule keeps it: the backup follows that one
    // (or those) instead of adding a second set of snapshots beside it.
    const had = await existingSchedules(src.client, source, recursive);
    const reused = had.length > 0;
    const schema = reused ? had[0].naming_schema : 'tandem-backup-%Y-%m-%d_%H-%M';
    const snapTask = reused ? had[0] : await src.client.call('pool.snapshottask.create', [{ dataset: source, recursive: !!recursive, lifetime_value, lifetime_unit, naming_schema: schema, schedule, allow_empty: true, enabled: true }]);
    const feeds = reused ? had.map((t) => t.id) : [snapTask.id];
    const fetchAt = reused ? { ...schedule, ...had[0].schedule } : schedule;
    const runner = mode === 'PUSH' ? src : dst;
    const far = mode === 'PUSH' ? dst : src;
    const common = {
      name: `Tandem backup: ${source} to ${local ? '' : dst.spec.name + ' '}${target}`.slice(0, 120),
      ...(local ? { transport: 'LOCAL' } : { transport: 'SSH', ssh_credentials: cred, sudo: sshUser(far.spec) !== 'root' }),
      source_datasets: [source], target_dataset: target, recursive: !!recursive, auto: true, retention_policy: 'SOURCE', readonly: 'SET', retries: 5, enabled: true,
    };
    let task;
    try {
      task = mode === 'PUSH'
        ? await src.client.call('replication.create', [{ ...common, direction: 'PUSH', periodic_snapshot_tasks: feeds }])
        // The receiving server fetches a little after each snapshot is due.
        : await dst.client.call('replication.create', [{ ...common, direction: 'PULL', naming_schema: [...new Set(reused ? had.map((t) => t.naming_schema) : [schema])], schedule: { minute: '15', hour: fetchAt.hour, dom: fetchAt.dom || '*', month: fetchAt.month || '*', dow: fetchAt.dow || '*' } }]);
    } catch (e) {
      if (!reused) await src.client.call('pool.snapshottask.delete', [snapTask.id]).catch(() => {});
      throw e;
    }
    // First backup straight away, from a snapshot taken now.
    const p = (n) => String(n).padStart(2, '0');
    const now = new Date();
    // named the way the schedule names its own, so the task recognizes it
    const first = schema.replace(/%Y/g, now.getUTCFullYear()).replace(/%m/g, p(now.getUTCMonth() + 1)).replace(/%d/g, p(now.getUTCDate())).replace(/%H/g, p(now.getUTCHours())).replace(/%M/g, p(now.getUTCMinutes())).replace(/%S/g, p(now.getUTCSeconds()));
    await src.client.call('pool.snapshot.create', [{ dataset: source, name: first, recursive: !!recursive }]);
    const r = await runner.client.call('replication.run', [task.id]);
    const running = r && r.tandem_job_running;
    return { done: !running, job: running ? r.job : null, runOn: runner.spec.id, mode, target, snapshotTask: snapTask.id, replication: task.id, from: src.spec.name, to: dst.spec.name, reused };
  }

  // Move a virtual machine or container to another Proxmox node.
  // Same server (a cluster): Proxmox's ordinary migration between its nodes.
  // Another server: Proxmox's "remote migration", which the sending node performs by
  // connecting to the other server's API. Tandem supplies that server's address, token and
  // certificate fingerprint, since it already holds them. Proxmox marks this as experimental.
  async function guest({ from, to, node, kind, vmid, targetNode, targetStorage, targetBridge, targetVmid, live, keep }) {
    const word = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,60}$/;
    if (!['qemu', 'lxc'].includes(kind) || !/^\d{1,9}$/.test(String(vmid)) || !word.test(String(node || ''))) throw new Error('That machine could not be identified.');
    if (targetStorage && !word.test(targetStorage)) throw new Error('That storage name is not valid.');
    if (targetBridge && !word.test(targetBridge)) throw new Error('That network name is not valid.');
    if (targetNode && !word.test(targetNode)) throw new Error('That node name is not valid.');
    if (demo) return { done: true, demo: true };
    const src = servers.pick('pve', String(from || ''));
    if (!src || !src.client || !from) throw new Error('That Proxmox server is not connected.');
    const base = `/nodes/${node}/${kind}/${vmid}`;
    if (!to || to === from) {
      if (!targetNode || targetNode === node) throw new Error('Choose another node to move it to.');
      const body = { target: targetNode };
      // the two kinds spell this differently
      if (targetStorage) body[kind === 'qemu' ? 'targetstorage' : 'target-storage'] = targetStorage;
      if (live) body[kind === 'qemu' ? 'online' : 'restart'] = 1;
      // without this Proxmox refuses a running machine whose disks are on the node itself
      if (live && kind === 'qemu') body['with-local-disks'] = 1;
      const upid = await src.client.request('POST', `${base}/migrate`, body);
      return { upid, node, server: from, how: 'cluster' };
    }
    const dst = servers.pick('pve', String(to));
    if (!dst || !dst.client) throw new Error('The other Proxmox server is not connected.');
    if (!targetStorage || !targetBridge) throw new Error('Choose where its disks and its network go on the other server.');
    if (targetVmid != null && !/^\d{1,9}$/.test(String(targetVmid))) throw new Error('That ID is not valid.');
    const dnode = targetNode || ((await dst.client.request('GET', '/nodes')).find((n) => n.status === 'online') || {}).node;
    if (!dnode) throw new Error('No node of the other server is online.');
    const certs = await dst.client.request('GET', `/nodes/${dnode}/certificates/info`);
    const cert = certs.find((c) => c.filename === 'pveproxy-ssl.pem') || certs.find((c) => c.filename === 'pve-ssl.pem');
    if (!cert || !cert.fingerprint) throw new Error('Could not read the other server\'s certificate.');
    const u = new URL(dst.spec.url);
    const endpoint = `apitoken=PVEAPIToken=${dst.spec.token},host=${u.hostname},port=${u.port || 8006},fingerprint=${cert.fingerprint}`;
    const body = { 'target-endpoint': endpoint, 'target-storage': targetStorage, 'target-bridge': targetBridge, delete: keep ? 0 : 1 };
    if (targetVmid != null) body['target-vmid'] = Number(targetVmid);
    if (live) body[kind === 'qemu' ? 'online' : 'restart'] = 1;
    const upid = await src.client.request('POST', `${base}/remote_migrate`, body);
    return { upid, node, server: from, how: 'remote', targetNode: dnode };
  }

  // Copy an ordinary folder (not a whole dataset) to another TrueNAS, with rsync over
  // the same SSH connection replication uses. It is a one-off: Tandem makes a TrueNAS
  // rsync task, runs it once, and the task is removed when the window is closed.
  async function folder({ from, to, path: source, target }) {
    const PATH = /^\/mnt\/[A-Za-z0-9][A-Za-z0-9_.:\- /]{0,400}$/;
    const clean = (p) => String(p || '').replace(/\/+$/, '');
    source = clean(source);
    target = clean(target);
    if (!PATH.test(source) || !PATH.test(target) || source.includes('..') || target.includes('..')) throw new Error('That folder is not valid.');
    if (from === to) throw new Error('Choose a different server to copy to.');
    if (demo) {
      await pick(to).client.call('filesystem.mkdir', [target]).catch(() => {});
      return { done: true, demo: true, target };
    }
    const src = pick(from);
    const dst = pick(to);
    const { mode, cred } = await connect(src, dst);
    const runner = mode === 'PUSH' ? src : dst;
    const far = mode === 'PUSH' ? dst : src;
    // The folder has to exist on the receiving side. When the sending server writes into it
    // as an ordinary (non-root) user, that user must own it, or it could not write there.
    const farUser = far.spec.username || 'root';
    await dst.client.call('filesystem.mkdir', [{ path: target }]).catch(() => {});
    let ownedBy = null;
    if (mode === 'PUSH' && farUser !== 'root') {
      await dst.client.call('filesystem.chown', [{ path: target, user: farUser, options: {} }]);
      ownedBy = farUser;
    }
    // rsync copies the folder's contents into the target folder. It runs as root on the
    // server doing the work, so every file can be read (or, when fetching, written as it was).
    const task = await runner.client.call('rsynctask.create', [{
      path: `${mode === 'PUSH' ? source : target}/`, remotepath: `${mode === 'PUSH' ? target : source}/`, direction: mode, mode: 'SSH', ssh_credentials: cred,
      user: 'root', desc: `Tandem copy: ${source} to ${dst.spec.name}`, recursive: true, archive: ownedBy == null, times: true, compress: true,
      delete: false, enabled: false, validate_rpath: false,
    }]);
    let r;
    try {
      r = await runner.client.call('rsynctask.run', [task.id]);
    } catch (e) {
      await runner.client.call('rsynctask.delete', [task.id]).catch(() => {});
      throw e;
    }
    const running = r && r.tandem_job_running;
    if (!running) await runner.client.call('rsynctask.delete', [task.id]).catch(() => {});
    return { done: !running, job: running ? r.job : null, runOn: runner.spec.id, task: running ? task.id : null, mode, target, from: src.spec.name, to: dst.spec.name, ownedBy };
  }

  // Pull newer images for the compose stack a container belongs to, and recreate what changed.
  async function compose({ server, id }) {
    if (demo) return { log: 'Pulling\nfake/image Pulled\nContainer recreated\n(this is the demo: nothing was really updated)' };
    const hit = pick(server);
    const docker = servers.docker(String(server));
    if (!docker) throw new Error('Docker is not reachable on that server.');
    const c = await docker.ops.inspect({ id: String(id || '') });
    const labels = (c && c.Config && c.Config.Labels) || {};
    const project = labels['com.docker.compose.project'];
    const dir = labels['com.docker.compose.project.working_dir'];
    const files = String(labels['com.docker.compose.project.config_files'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!project || !dir || !files.length) throw new Error('That container was not started from a compose file, so there is nothing for Tandem to pull and recreate it from.');
    return hit.client.composeUpdate({ project, dir, files });
  }

  return { dataset, backup, guest, folder, compose };
}
