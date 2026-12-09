// Copying things from one server to another.
//
// A dataset goes from one TrueNAS to another with TrueNAS's own replication:
// Tandem takes a snapshot, makes sure the two servers trust each other over
// SSH, and starts a one-time replication. The data travels directly between
// the two servers, never through Tandem.

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.:\- /]{0,250}$/;

export function makeTransfer({ servers, demo }) {
  const pick = (id) => {
    const hit = servers.pick('tn', String(id || ''));
    if (!hit || !hit.client || !id) throw new Error('That TrueNAS is not connected.');
    return hit;
  };

  // Make `from` able to reach `to` over SSH, and return the id of that saved connection on `from`.
  // Uses one key pair named "tandem" per server and one connection per destination.
  async function link(from, to) {
    const name = `tandem-${to.spec.id}`;
    const have = (await from.client.call('keychaincredential.query', [[['name', '=', name], ['type', '=', 'SSH_CREDENTIALS']]]))[0];
    if (have) return have.id;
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
    const user = to.spec.username || 'root';
    const made = await from.client.call('keychaincredential.remote_ssh_semiautomatic_setup', [
      { name, url: to.spec.url, verify_ssl: false, token, admin_username: user, username: user, private_key: key.id, connect_timeout: 15, sudo: user !== 'root' },
    ]);
    return made.id;
  }

  // Start copying `dataset` on server `from` to `target` on server `to`.
  async function dataset({ from, to, dataset: source, target, recursive, readonly }) {
    if (!NAME.test(String(source || '')) || !NAME.test(String(target || ''))) throw new Error('That dataset name is not valid.');
    if (!String(target).includes('/')) throw new Error('Choose a pool or dataset on the other server to put the copy in.');
    if (from === to) throw new Error('Choose a different server to copy to.');
    if (demo) return { done: true, demo: true, target };
    const src = pick(from);
    const dst = pick(to);
    const clash = await dst.client.call('pool.dataset.query', [[['id', '=', target]], { extra: { properties: [] } }]);
    if (clash.length) throw new Error(`${target} already exists on ${dst.spec.name}. Choose another name.`);
    // Whichever server can reach the other does the work: sending (push) or fetching (pull).
    let mode = 'PUSH';
    let cred;
    try {
      cred = await link(src, dst);
    } catch (e1) {
      try {
        cred = await link(dst, src);
        mode = 'PULL';
      } catch (e2) {
        throw new Error(`The two servers could not be connected. ${src.spec.name} to ${dst.spec.name}: ${e1.message} ${dst.spec.name} to ${src.spec.name}: ${e2.message}`);
      }
    }
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
    const snapshot = `tandem-${stamp}`;
    await src.client.call('pool.snapshot.create', [{ dataset: source, name: snapshot, recursive: !!recursive }]);
    const runner = mode === 'PUSH' ? src : dst;
    const far = mode === 'PUSH' ? dst : src;
    const r = await runner.client.call('replication.run_onetime', [
      {
        direction: mode, transport: 'SSH', ssh_credentials: cred, sudo: (far.spec.username || 'root') !== 'root',
        source_datasets: [source], target_dataset: target, recursive: !!recursive,
        name_regex: `^${snapshot}$`, retention_policy: 'NONE', readonly: readonly ? 'SET' : 'IGNORE', retries: 2,
      },
    ]);
    const running = r && r.tandem_job_running;
    return { done: !running, job: running ? r.job : null, runOn: runner.spec.id, mode, snapshot, target, from: src.spec.name, to: dst.spec.name };
  }

  return { dataset };
}
