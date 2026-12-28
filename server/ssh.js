import ssh2 from 'ssh2';

// SSH to a Proxmox host as root, for the things its API will not do for an API
// token: a shell without a login prompt, and installing updates.
//
// Tandem gets there by being given the host's root password ONCE. It uses it to
// add its own key to that host and then forgets it. From then on it connects
// with the key. The host's identity is remembered the first time and checked
// on every later connection.

const { Client, utils } = ssh2;

export const newKeyPair = (comment) => utils.generateKeyPairSync('ed25519', { comment });

const shQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
export const wrapSudo = (command, username) => (username && username !== 'root' ? `sudo -n bash -c ${shQuote(command)}` : command);

function connect({ host, port = 22, username = 'root', password, privateKey, hostHash, onHostHash }) {
  return new Promise((resolve, reject) => {
    const c = new Client();
    let done = false;
    const fail = (e) => { if (!done) { done = true; try { c.end(); } catch {} reject(e); } };
    c.on('ready', () => { if (!done) { done = true; resolve(c); } });
    c.on('error', (e) => fail(new Error(/authentication/i.test(e.message) ? (password ? `The server did not accept that password for ${username} over SSH.` : 'The server no longer accepts Tandem\'s key. Set shell access up again.') : /ECONNREFUSED|EHOSTUNREACH|ETIMEDOUT|Timed out/i.test(e.message) ? `Could not reach SSH on ${host} (port ${port}). Is SSH switched on there?` : e.message)));
    c.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => finish(prompts.map(() => password || '')));
    c.connect({
      host, port, username, password, privateKey, tryKeyboard: !!password, readyTimeout: 15000, keepaliveInterval: 20000,
      hostHash: 'sha256',
      hostVerifier: (hash) => {
        if (hostHash) return hash === hostHash;
        if (onHostHash) onHostHash(hash);
        return true;
      },
    });
  });
}

// Run one command and collect what it prints. onData gets it as it arrives.
// When sudo is true and the SSH user is not root, wraps the command in `sudo -n bash -c ...`.
export async function sshExec(target, command, { timeout = 120000, onData, sudo = false } = {}) {
  const c = await connect(target);
  const run = sudo ? wrapSudo(command, target && target.username) : command;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { try { c.end(); } catch {} reject(new Error('The command took too long.')); }, timeout);
    c.exec(run, (err, stream) => {
      if (err) { clearTimeout(timer); c.end(); return reject(err); }
      let out = '';
      const take = (d) => { const t = d.toString('utf8'); out = (out + t).slice(-400000); if (onData) onData(t); };
      stream.on('data', take);
      stream.stderr.on('data', take);
      stream.on('close', (code) => { clearTimeout(timer); c.end(); resolve({ code, out }); });
    });
  });
}

// An interactive shell. Returns { write, resize, close }; data and end arrive through the callbacks.
export async function sshShell(target, { cols = 100, rows = 30, onData, onEnd }) {
  const c = await connect(target);
  return new Promise((resolve, reject) => {
    c.shell({ term: 'xterm-256color', cols, rows }, (err, stream) => {
      if (err) { c.end(); return reject(err); }
      stream.on('data', (d) => onData(d));
      stream.stderr.on('data', (d) => onData(d));
      stream.on('close', () => { c.end(); onEnd(); });
      c.on('close', () => onEnd());
      resolve({ write: (d) => stream.write(d), resize: (co, ro) => stream.setWindow(ro, co, 0, 0), close: () => { try { c.end(); } catch {} } });
    });
  });
}
