// Secrets in TrueNAS answers never reach a browser: only the harmless fields are passed on.

// TrueNAS 25.10+ keeps a cloud credential's secrets (client_secret, token, secret_access_key...)
// inside `provider`, next to its `type`: only the type is passed on.
const providerName = (p) => (p && typeof p === 'object' ? { type: p.type } : p);
const bare = (c) => (c && typeof c === 'object' ? { id: c.id, name: c.name, type: c.type, provider: providerName(c.provider) } : c);

// Fields that hold a secret wherever they appear: mail.config's `pass` and OAuth tokens,
// ups.config's `monpwd`, job arguments, and so on. The page never shows one, and every save
// sends only the fields it changed, so leaving them out cannot wipe them on the server.
const SECRET = /^(pass|passwd|password|secret|client_secret|token|access_token|refresh_token|private_key|secret_access_key|encryption_password|encryption_salt|encryption_key|monpwd|bindpw|api_key|apikey|oauth|cipassword|sshkeys)$/i;
function hide(v, depth = 0) {
  if (!v || typeof v !== 'object' || depth > 12) return v;
  if (Array.isArray(v)) return v.map((x) => hide(x, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) if (!SECRET.test(k)) out[k] = hide(x, depth + 1);
  return out;
}

function specific(method, data) {
  // Saved credentials hold private keys and cloud passwords: the page only needs id and name.
  if (/^(keychaincredential|cloudsync\.credentials)\.(query|get_instance|create|update)$/.test(method)) {
    return Array.isArray(data) ? data.map(bare) : bare(data);
  }
  // ...tasks carry a full copy of the credential they use, and cloud sync its encryption password.
  if (/^(cloudsync|replication|rsynctask)\.(query|get_instance|create|update)$/.test(method)) {
    const task = (t) => {
      if (!t || typeof t !== 'object') return t;
      const { encryption_password, encryption_salt, ...rest } = t;
      return { ...rest, ...(t.credentials ? { credentials: bare(t.credentials) } : {}), ...(t.ssh_credentials ? { ssh_credentials: bare(t.ssh_credentials) } : {}) };
    };
    return Array.isArray(data) ? data.map(task) : task(data);
  }
  // users come with password hashes, SSH keys and API key ids
  if (!/^user\.(query|get_instance)$/.test(method)) return data;
  const safe = (u) => (u && typeof u === 'object' ? { id: u.id, uid: u.uid, username: u.username, full_name: u.full_name, builtin: u.builtin, local: u.local, locked: u.locked, smb: u.smb, home: u.home, shell: u.shell, group: u.group && { id: u.group.id, bsdgrp_gid: u.group.bsdgrp_gid, bsdgrp_group: u.group.bsdgrp_group }, groups: u.groups } : u);
  return Array.isArray(data) ? data.map(safe) : safe(data);
}

// `read` marks a read-only method: its answer also loses every secret-named field. Write answers
// keep the rest, since some (a new API key) exist to be shown once.
export function scrub(method, data, read = false) {
  const d = specific(method, data);
  return read ? hide(d) : d;
}

// Every secret-named field removed, for any answer (Proxmox guest configs hold `cipassword`).
export const hideSecrets = (v) => hide(v);
