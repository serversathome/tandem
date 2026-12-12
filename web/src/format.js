const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export function bytes(n, digits = 1) {
  if (n == null || isNaN(n)) return '-';
  let v = Number(n);
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(digits)} ${UNITS[i]}`;
}

export function pct(part, whole) {
  if (!whole) return 0;
  return Math.max(0, Math.min(100, (part / whole) * 100));
}

export function duration(sec) {
  if (sec == null || isNaN(sec)) return '-';
  sec = Math.floor(sec);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} min`;
  const d = Math.floor(h / 24);
  return `${d} days`;
}

// Accepts unix seconds, unix ms, ISO strings, or TrueNAS {$date: ms}.
export function toDate(v) {
  if (v == null) return null;
  if (typeof v === 'object' && v.$date != null) return new Date(v.$date);
  if (typeof v === 'number') return new Date(v < 1e11 ? v * 1000 : v);
  const d = new Date(v);
  return isNaN(d) ? null : d;
}

export function when(v) {
  const d = toDate(v);
  if (!d) return '-';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function ago(v) {
  const d = toDate(v);
  if (!d) return '-';
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 0) return when(v);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

// The folders a TrueNAS cloud sync task really copies. A task can point at a whole pool
// (/mnt/tank) and then limit itself with "include" patterns (/configs/**), so the path alone
// overstates what is copied.
export function cloudFolders(t) {
  const base = String((t && t.path) || '').replace(/\/+$/, '');
  const inc = Array.isArray(t && t.include) ? t.include.filter(Boolean) : [];
  if (!inc.length) return [base];
  const out = inc.map((p) => {
    const s = String(p).startsWith('/') ? String(p) : `/${p}`;
    const lit = s.split(/[*?[{]/)[0];
    // up to the last whole folder before any wildcard
    const dir = lit === s ? s.replace(/\/+$/, '') : lit.endsWith('/') ? lit.slice(0, -1) : lit.slice(0, lit.lastIndexOf('/'));
    return `${base}${dir}`;
  });
  return [...new Set(out)];
}
