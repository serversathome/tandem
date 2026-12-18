// Optional sign-in (LOGIN=true). Off by default: Tandem was built to sit behind a VPN or a
// reverse proxy, and many installs keep it that way. When it is on:
// - users live in <data>/users.json (scrypt password hashes, mode 600)
// - a signed-in browser holds an HttpOnly session cookie (30 days, renewed while used)
// - roles: "admin" may do everything, "viewer" sees everything and changes nothing
//   (exactly what READ_ONLY=true gives everyone, and no shells)
// - optional two-factor codes (TOTP, any authenticator app), per user
// - optional sign-in through a reverse proxy (Authelia, Authentik...): LOGIN_PROXY_HEADER names
//   the header carrying the user name, trusted only from the addresses in LOGIN_PROXY_FROM
// The first admin is created from the browser, but only within SETUP_MINUTES of the start, so an
// install that has been running for days cannot be claimed by whoever finds it first.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SESSION_DAYS = 30;
const SETUP_MINUTES = 15;
const LOCK_AFTER = 5; // wrong passwords for one user ...
const LOCK_MINUTES = 15; // ... locks it for this long
const IP_LIMIT = 30; // wrong passwords from one address in LOCK_MINUTES
const COOKIE = 'tandem_session';
const NAME = /^[a-z0-9][a-z0-9._@-]{0,63}$/i;

const now = () => Date.now();
const b64u = (buf) => buf.toString('base64url');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---- passwords ----
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(pw), salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${b64u(salt)}$${b64u(key)}`;
}
function checkPassword(pw, stored) {
  const [kind, N, r, p, salt, key] = String(stored || '').split('$');
  if (kind !== 'scrypt') return false;
  const want = Buffer.from(key, 'base64url');
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'base64url'), want.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
// a dummy hash, so a wrong user name costs as much time as a wrong password
const DUMMY = hashPassword(crypto.randomBytes(12).toString('hex'));
export function passwordProblem(pw) {
  const s = String(pw || '');
  if (s.length < 10) return 'Use at least 10 characters.';
  if (s.length > 200) return 'That is longer than Tandem accepts (200 characters).';
  return null;
}

// ---- two-factor codes (RFC 6238: 6 digits, 30 seconds, SHA-1, as every authenticator app expects) ----
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function unbase32(s) {
  let bits = 0, val = 0;
  const out = [];
  for (const ch of String(s).replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(ch);
    if (i < 0) continue;
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export function totp(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, '0');
}
// The step a code belongs to (one step of clock drift either way), or null. A step at or before
// `after` is refused, so a code cannot be used twice.
function codeStep(secret, code, after = -1) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const cur = Math.floor(now() / 30000);
  for (const s of [cur - 1, cur, cur + 1]) if (s > after && crypto.timingSafeEqual(Buffer.from(totp(secret, s)), Buffer.from(c))) return s;
  return null;
}

// ---- addresses (for the proxy allowlist) ----
function ipv4(ip) {
  const m = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(String(ip || ''));
  return m ? m.slice(1).reduce((a, x) => (a << 8) + Number(x), 0) >>> 0 : null;
}
function inList(ip, list) {
  for (const entry of list) {
    if (entry === ip || entry === String(ip).replace(/^::ffff:/, '')) return true;
    const [net, bitsStr] = entry.split('/');
    const a = ipv4(ip), b = ipv4(net), bits = Number(bitsStr);
    if (a != null && b != null && bits >= 0 && bits <= 32) {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      if ((a & mask) === (b & mask)) return true;
    }
  }
  return false;
}

export function makeAuth({ dataDir, enabled, demo, proxyHeader, proxyFrom, proxyViewers }) {
  const on = !demo && (enabled || !!proxyHeader);
  const file = path.join(dataDir, 'users.json');
  const started = now();
  let db = { users: [], sessions: {} };
  if (on) {
    try { db = { users: [], sessions: {}, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  }
  // The public demo: nobody signs in, everyone is the admin "demo", and the Account page works on
  // sample users kept in memory (gone at the demo's next reset), so visitors can see the options.
  const DEMO_USER = 'demo';
  if (demo) {
    db.users = [
      { name: DEMO_USER, role: 'admin', hash: hashPassword(crypto.randomBytes(12).toString('hex')), created: now() - 40 * 86400000, lastSeen: now() },
      { name: 'alex', role: 'admin', hash: hashPassword(crypto.randomBytes(12).toString('hex')), totp: base32(crypto.randomBytes(20)), created: now() - 30 * 86400000, lastSeen: now() - 2 * 86400000 },
      { name: 'family', role: 'viewer', hash: hashPassword(crypto.randomBytes(12).toString('hex')), created: now() - 12 * 86400000, lastSeen: now() - 5 * 3600000 },
    ];
  }
  const save = () => {
    if (!on) return;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(db), { mode: 0o600 });
    } catch (e) {
      console.error(`auth: could not save ${file}: ${e.message}`);
    }
  };
  const failures = new Map(); // "u:name" / "ip:addr" -> [times]
  const recent = (k) => (failures.get(k) || []).filter((t) => now() - t < LOCK_MINUTES * 60000);
  const fail = (k) => failures.set(k, [...recent(k), now()]);
  const find = (name) => db.users.find((u) => u.name.toLowerCase() === String(name || '').toLowerCase());
  const pub = (u) => ({ name: u.name, role: u.role, totp: !!u.totp, created: u.created, lastSeen: u.lastSeen || null, proxy: !!u.proxy });
  const admins = () => db.users.filter((u) => u.role === 'admin').length;

  // pending sign-ins that still need a two-factor code
  const pending = new Map(); // token -> { name, until }

  function cookieOf(req) {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{20,})`).exec(String(req.headers.cookie || ''));
    return m ? m[1] : null;
  }
  const secure = (req, tls) => tls || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  function setCookie(res, req, tls, value, days) {
    const parts = [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.round(days * 86400)}`];
    if (secure(req, tls)) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }
  function newSession(res, req, tls, name) {
    const token = b64u(crypto.randomBytes(32));
    db.sessions[sha(token)] = { name, until: now() + SESSION_DAYS * 86400000, ip: req.socket.remoteAddress, at: now() };
    // drop expired sessions while we are here
    for (const [k, s] of Object.entries(db.sessions)) if (s.until < now()) delete db.sessions[k];
    const u = find(name);
    if (u) u.lastSeen = now();
    save();
    setCookie(res, req, tls, token, SESSION_DAYS);
  }

  // Who is asking: { name, role } or null. Proxy sign-in first, then the session cookie.
  function user(req) {
    if (demo) return { name: DEMO_USER, role: 'admin', demo: true };
    if (!on) return null;
    if (proxyHeader && inList(req.socket.remoteAddress, proxyFrom)) {
      const n = String(req.headers[proxyHeader.toLowerCase()] || '').trim();
      if (n && NAME.test(n)) return { name: n, role: proxyViewers.includes(n.toLowerCase()) ? 'viewer' : (find(n) || {}).role || 'admin', proxy: true };
    }
    const tok = cookieOf(req);
    if (!tok) return null;
    const s = db.sessions[sha(tok)];
    if (!s || s.until < now()) return null;
    const u = find(s.name);
    if (!u) return null;
    // renew a session that is being used, at most once an hour
    if (now() - (s.at || 0) > 3600000) { s.at = now(); s.until = now() + SESSION_DAYS * 86400000; u.lastSeen = now(); save(); }
    return { name: u.name, role: u.role };
  }

  return {
    on,
    user,
    // what the sign-in page needs to know, safe to show to anyone
    state(req) {
      const u = user(req);
      const setupOpen = on && db.users.length === 0 && now() - started < SETUP_MINUTES * 60000;
      return { login: on, user: u, setup: on && db.users.length === 0, setupOpen, setupMinutes: SETUP_MINUTES, proxy: !!proxyHeader };
    },
    setup(req, res, tls, { name, password }) {
      if (!on) throw new Error('Sign-in is switched off.');
      if (db.users.length) throw new Error('An admin already exists. Sign in instead.');
      if (now() - started > SETUP_MINUTES * 60000) throw new Error(`The first admin can only be created in the first ${SETUP_MINUTES} minutes after Tandem starts. Restart the Tandem container, then try again.`);
      if (!NAME.test(String(name || ''))) throw new Error('Use a user name of letters, numbers, dots, dashes or @.');
      const bad = passwordProblem(password);
      if (bad) throw new Error(bad);
      db.users.push({ name: String(name), role: 'admin', hash: hashPassword(password), created: now() });
      newSession(res, req, tls, String(name));
      return { user: { name: String(name), role: 'admin' } };
    },
    login(req, res, tls, { name, password, code, token }) {
      if (!on) throw new Error('Sign-in is switched off.');
      const ip = req.socket.remoteAddress;
      // the second step: a two-factor code for a sign-in whose password was right
      if (token) {
        const p = pending.get(token);
        if (!p || p.until < now()) { pending.delete(token); throw new Error('That sign-in took too long. Start again.'); }
        const u = find(p.name);
        const step = u && u.totp ? codeStep(u.totp, code, u.lastStep) : null;
        if (step == null) {
          fail(`u:${p.name.toLowerCase()}`); fail(`ip:${ip}`);
          if (recent(`u:${p.name.toLowerCase()}`).length >= LOCK_AFTER) pending.delete(token);
          throw new Error('That code is not right. Codes change every 30 seconds.');
        }
        pending.delete(token);
        u.lastStep = step;
        newSession(res, req, tls, u.name);
        return { user: { name: u.name, role: u.role } };
      }
      if (recent(`ip:${ip}`).length >= IP_LIMIT) throw new Error(`Too many wrong passwords from this address. Wait ${LOCK_MINUTES} minutes.`);
      const key = `u:${String(name || '').toLowerCase()}`;
      if (recent(key).length >= LOCK_AFTER) throw new Error(`This account is locked for ${LOCK_MINUTES} minutes after ${LOCK_AFTER} wrong passwords.`);
      const u = find(name);
      const ok = checkPassword(password, u ? u.hash : DUMMY) && !!u && !u.proxy;
      if (!ok) {
        fail(key); fail(`ip:${ip}`);
        console.log(JSON.stringify({ t: new Date().toISOString(), audit: 'login', user: String(name || '').slice(0, 64), outcome: 'wrong password', from: ip }));
        throw new Error('That user name and password do not match.');
      }
      failures.delete(key);
      if (u.totp) {
        const t = b64u(crypto.randomBytes(24));
        pending.set(t, { name: u.name, until: now() + 5 * 60000 });
        return { needCode: true, token: t };
      }
      newSession(res, req, tls, u.name);
      return { user: { name: u.name, role: u.role } };
    },
    logout(req, res, tls) {
      const tok = cookieOf(req);
      if (tok) { delete db.sessions[sha(tok)]; save(); }
      setCookie(res, req, tls, '', 0);
      return { ok: true };
    },
    // ---- the signed-in user's own account ----
    changePassword(me, { current, password }) {
      const u = find(me.name);
      if (!u || u.proxy) throw new Error('This account signs in through your reverse proxy.');
      if (demo) return { ok: true, demo: true }; // the demo has no real password to change
      if (!checkPassword(current, u.hash)) throw new Error('Your current password is not right.');
      const bad = passwordProblem(password);
      if (bad) throw new Error(bad);
      u.hash = hashPassword(password);
      // every other session of this user ends
      for (const [k, s] of Object.entries(db.sessions)) if (s.name === u.name) delete db.sessions[k];
      save();
      return { ok: true, signedOut: true };
    },
    totpStart(me) {
      const u = find(me.name);
      if (!u || u.proxy) throw new Error('This account signs in through your reverse proxy.');
      const secret = base32(crypto.randomBytes(20));
      u.totpPending = { secret, until: now() + 10 * 60000 };
      save();
      return { secret, uri: `otpauth://totp/${encodeURIComponent(`Tandem:${u.name}`)}?secret=${secret}&issuer=Tandem` };
    },
    totpConfirm(me, { code }) {
      const u = find(me.name);
      if (!u || !u.totpPending || u.totpPending.until < now()) throw new Error('Start again: the setup expired.');
      const step = codeStep(u.totpPending.secret, code);
      if (step == null) throw new Error('That code is not right. Check the time on your phone, then try the next code.');
      u.totp = u.totpPending.secret;
      u.lastStep = step;
      delete u.totpPending;
      save();
      return { ok: true };
    },
    totpOff(me, { password }) {
      const u = find(me.name);
      if (!u || (!demo && !checkPassword(password, u.hash))) throw new Error('Your password is not right.');
      delete u.totp; delete u.lastStep;
      save();
      return { ok: true };
    },
    // ---- admins: everyone's accounts ----
    list() { return db.users.map(pub); },
    add({ name, password, role }) {
      if (!NAME.test(String(name || ''))) throw new Error('Use a user name of letters, numbers, dots, dashes or @.');
      if (find(name)) throw new Error('That user already exists.');
      const bad = passwordProblem(password);
      if (bad) throw new Error(bad);
      db.users.push({ name: String(name), role: role === 'viewer' ? 'viewer' : 'admin', hash: hashPassword(password), created: now() });
      save();
      return this.list();
    },
    update(me, { name, role, password, resetTotp }) {
      const u = find(name);
      if (!u) throw new Error('That user no longer exists.');
      if (role) {
        const r = role === 'viewer' ? 'viewer' : 'admin';
        if (u.role === 'admin' && r === 'viewer' && admins() <= 1) throw new Error('Tandem needs at least one admin.');
        u.role = r;
      }
      if (password) {
        const bad = passwordProblem(password);
        if (bad) throw new Error(bad);
        u.hash = hashPassword(password);
        for (const [k, s] of Object.entries(db.sessions)) if (s.name === u.name) delete db.sessions[k];
      }
      if (resetTotp) { delete u.totp; delete u.lastStep; }
      save();
      return this.list();
    },
    remove(me, { name }) {
      const u = find(name);
      if (!u) throw new Error('That user no longer exists.');
      if (u.role === 'admin' && admins() <= 1) throw new Error('Tandem needs at least one admin.');
      if (u.name === me.name) throw new Error('You cannot remove yourself. Ask another admin.');
      db.users = db.users.filter((x) => x !== u);
      for (const [k, s] of Object.entries(db.sessions)) if (s.name === u.name) delete db.sessions[k];
      save();
      return this.list();
    },
  };
}
