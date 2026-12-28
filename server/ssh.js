import ssh2 from 'ssh2';

// SSH to a Proxmox host as root (or as a user with passwordless sudo), for the
// things its API will not do for an API token: a shell without a login prompt,
// and installing updates.
//
// Tandem gets there by being given that user's password ONCE. It uses it to
// add its own key to that host and then forgets it. From then on it connects
// with the key. The host's identity is remembered the first time and checked
// on every later connection.

const { Client, utils } = ssh2;

export const newKeyPair = (comment) => utils.generateKeyPairSync('ed25519', { comment });

const shQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
export const wrapSudo = (command, username) => (username && username !== 'root' ? `sudo -n bash -c ${shQuote(command)}` : command);

function connect({ host, port = 22, username = 'root', password, privateKey, hostHash, onHostHash, keyHint }) {
  return new Promise((resolve, reject) => {
    const c = new Client();
    let done = false;
    const fail = (e) => { if (!done) { done = true; try { c.end(); } catch {} reject(e); } };
    c.on('ready', () => { if (!done) { done = true; resolve(c); } });
    c.on('error', (e) => fail(new Error(/authentication/i.test(e.message) ? (password ? `The server did not accept that password for ${username} over SSH.` : keyHint || 'The server no longer accepts Tandem\'s key. Set shell access up again.') : /ECONNREFUSED|EHOSTUNREACH|ETIMEDOUT|Timed out/i.test(e.message) ? `Could not reach SSH on ${host} (port ${port}). Is SSH switched on there?` : e.message)));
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

// The start of adding or removing a key: the current keys, without the one marked `mark`. The
// file is written in place, never replaced: on Proxmox root's authorized_keys is a link to the
// list the whole cluster shares, and `sed -i` would swap that link for a private copy.
const keysWithout = (mark) => `f=~/.ssh/authorized_keys; k=$(sed '/ ${mark}$/d' "$f")`;
export const addKeyCmd = (pub, mark) => `mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && ${keysWithout(mark)} && { [ -z "$k" ] || printf '%s\\n' "$k"; printf '%s\\n' '${pub}'; } > "$f"`;
export const dropKeyCmd = (mark) => `${keysWithout(mark)} && { [ -z "$k" ] || printf '%s\\n' "$k"; } > "$f"`;

// Tandem needs root on the host: as root itself, or through sudo that asks no password.
export async function needRoot(target) {
  const user = target.username || 'root';
  const r = await sshExec(target, 'id -u', { timeout: 20000, sudo: true });
  if (r.code === 0 && r.out.trim().split('\n').pop().trim() === '0') return;
  throw new Error(rootProblem(user, r.out));
}
export function rootProblem(user, out) {
  if (user === 'root') return 'Tandem signed in, but not as root.';
  if (/sudo:.*not found|not found.*sudo/i.test(out)) return `Tandem signed in as ${user}, but sudo is not installed there. Proxmox does not come with it: as root, run "apt install sudo", then allow ${user} to use it without a password.`;
  return `Tandem signed in as ${user}, but ${user} cannot use sudo without a password. As root on that server, run: echo '${user} ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/tandem`;
}

// An interactive root shell (through sudo for another user).
// Returns { write, resize, close }; data and end arrive through the callbacks.
export async function sshShell(target, { cols = 100, rows = 30, onData, onEnd }) {
  const c = await connect(target);
  return new Promise((resolve, reject) => {
    const pty = { term: 'xterm-256color', cols, rows };
    const open = (cb) => (target.username && target.username !== 'root' ? c.exec('sudo -n -i', { pty }, cb) : c.shell(pty, cb));
    open((err, stream) => {
      if (err) { c.end(); return reject(err); }
      stream.on('data', (d) => onData(d));
      stream.stderr.on('data', (d) => onData(d));
      stream.on('close', () => { c.end(); onEnd(); });
      c.on('close', () => onEnd());
      resolve({ write: (d) => stream.write(d), resize: (co, ro) => stream.setWindow(ro, co, 0, 0), close: () => { try { c.end(); } catch {} } });
    });
  });
}
