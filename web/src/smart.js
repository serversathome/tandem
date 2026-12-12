// Reading a drive's SMART report: plain names for what the drive counts, which
// of those counts are the strong predictors of failure, and whether each one
// is where it should be.
//
// "Key" attributes are the ones large drive studies (Backblaze's, and the set
// Scrutiny treats as critical) found to precede failures. For those, any count
// above zero is worth knowing about even while the drive still says "passed".

// kind: count = raw value should be 0 · norm = judge by the drive's own score only
//       temp = a temperature · crc = cable errors · info = just a fact
const A = (name, kind = 'norm', key = false) => ({ name, kind, key });
export const ATA = {
  1: A('Read error rate'),
  2: A('Throughput performance'),
  3: A('Spin-up time'),
  4: A('Times the motor started and stopped', 'info'),
  5: A('Sectors the drive had to replace', 'count', true),
  7: A('Seek error rate'),
  8: A('Seek time performance'),
  9: A('Hours powered on', 'info'),
  10: A('Spin-up retries', 'count', true),
  11: A('Calibration retries'),
  12: A('Times powered on', 'info'),
  18: A('Head health'),
  22: A('Helium level', 'norm', true),
  23: A('Helium condition, lower'),
  24: A('Helium condition, upper'),
  168: A('SATA link errors'),
  169: A('Life remaining'),
  170: A('Reserve space left'),
  171: A('Program failures'),
  172: A('Erase failures'),
  173: A('Wear leveling count', 'info'),
  174: A('Unexpected power losses', 'info'),
  175: A('Program failures (chip)'),
  176: A('Erase failures (chip)'),
  177: A('Wear leveling'),
  178: A('Used reserve blocks (chip)'),
  179: A('Used reserve blocks'),
  180: A('Unused reserve blocks'),
  181: A('Program failures, total'),
  182: A('Erase failures, total'),
  183: A('Link speed drops or runtime bad blocks'),
  184: A('End-to-end data errors', 'count', true),
  187: A('Errors it could not correct', 'count', true),
  188: A('Commands that timed out', 'count', true),
  189: A('High fly writes'),
  190: A('Airflow temperature', 'temp'),
  191: A('Shocks sensed', 'info'),
  192: A('Emergency head parks (power cut)', 'info'),
  193: A('Head load cycles', 'info'),
  194: A('Temperature', 'temp'),
  195: A('Errors fixed on the fly (ECC)'),
  196: A('Sector replacement events', 'count', true),
  197: A('Sectors waiting to be replaced', 'count', true),
  198: A('Sectors it cannot read', 'count', true),
  199: A('Cable or connection errors', 'crc'),
  200: A('Write error rate'),
  201: A('Soft read errors', 'count', true),
  202: A('Life remaining'),
  206: A('Flying height'),
  210: A('Vibration during write'),
  220: A('Disk shift'),
  222: A('Hours with heads loaded', 'info'),
  223: A('Load retries'),
  225: A('Head load cycles', 'info'),
  226: A('Load-in time', 'info'),
  230: A('Drive life protection'),
  231: A('Life remaining'),
  232: A('Reserve space left'),
  233: A('Wear indicator'),
  234: A('Average and maximum erase count', 'info'),
  235: A('Good and bad block count', 'info'),
  240: A('Hours with heads flying', 'info'),
  241: A('Total data written', 'info'),
  242: A('Total data read', 'info'),
  243: A('Total data written (expanded)', 'info'),
  244: A('Total data read (expanded)', 'info'),
  245: A('Flash writes', 'info'),
  246: A('Host sectors written', 'info'),
  247: A('Host program pages', 'info'),
  248: A('Background program pages', 'info'),
  249: A('NAND data written', 'info'),
  254: A('Free-fall events', 'info'),
};

const pretty = (s) => String(s || '').replace(/_/g, ' ').replace(/\bCt\b/, 'count').replace(/\bCel\b/, 'Celsius');
const T = (tone, word, rank) => ({ tone, word, rank });
const FINE = T('good', 'Fine', 3);
const NONE = T(null, '', 4);

// One row per attribute the drive reports, problems first, then the key ones.
export function ataRows(m) {
  return (m.attrs || []).map((a) => {
    const info = ATA[a.id] || A(pretty(a.name), 'norm');
    // Seagate packs other counters into the high bits of 188; the low 16 are the timeouts.
    const n = a.id === 188 ? (a.rawValue != null ? a.rawValue % 65536 : parseInt(a.raw, 10)) : a.rawValue != null ? a.rawValue : parseInt(a.raw, 10);
    const isTemp = info.kind === 'temp';
    const degrees = isTemp ? parseInt(a.raw, 10) : null;
    let st = info.kind === 'info' ? NONE : FINE;
    let quiet = false; // true = worth showing, not worth worrying about
    if (a.failed === 'now' || (a.thresh > 0 && a.value != null && a.value <= a.thresh)) st = T('bad', 'Below the limit the maker set', 0);
    else if (a.failed === 'past' && isTemp) { st = T('off', 'Was too hot at some point', 2); quiet = true; }
    else if (a.failed === 'past') st = T('warn', 'Was below its limit in the past', 1);
    else if (isTemp && degrees >= 60) st = T('bad', 'Too hot', 0);
    else if (isTemp && degrees >= 50) st = T('warn', 'Running hot', 1);
    // A handful of timed-out commands over years is ordinary (a cable nudge, a
    // slow spin-up); a larger count is the pattern that precedes failures.
    else if (a.id === 188 && n > 0 && n <= 13) { st = T('off', 'A few is normal', 2); quiet = true; }
    else if (info.kind === 'count' && n > 0) st = T('warn', 'Should be 0', 1);
    else if (info.kind === 'crc' && n > 0) { st = T('off', 'Cable, not the drive', 2); quiet = true; }
    return { ...a, label: info.name, key: info.key, kind: info.kind, st, quiet, worry: (st.tone === 'bad' || st.tone === 'warn') ? `${info.name.toLowerCase()}: ${info.kind === 'count' ? n : a.raw}` : null };
  }).sort((x, y) => x.st.rank - y.st.rank || (y.key ? 1 : 0) - (x.key ? 1 : 0) || x.id - y.id);
}

const DS_KEY = /Reallocated Logical Sectors|Mechanical Start Failures|Reallocation Candidate|Reported Uncorrectable/i;
const DS_ZERO = /Over-Temperature|Under-Temperature/i;
export function statRows(m) {
  return (m.stats || []).map((s, k) => {
    const key = DS_KEY.test(s.name);
    let st = NONE;
    if (s.alarm) st = T('bad', 'The drive flagged this', 0);
    else if (key && s.value > 0) st = T('warn', 'Should be 0', 1);
    else if (DS_ZERO.test(s.name) && /Time in/i.test(s.name) && s.value > 0) st = T('warn', 'Has run outside its temperature range', 1);
    else if (/Percentage Used/i.test(s.name) && s.value >= 90) st = T('warn', 'Near the end of its rated life', 1);
    else if (key) st = FINE;
    return { ...s, k, key, st, shown: s.normalized ? `${s.value}%` : Number(s.value).toLocaleString() };
  }).sort((x, y) => x.st.rank - y.st.rank || (y.key ? 1 : 0) - (x.key ? 1 : 0) || x.k - y.k);
}

const big = (units) => {
  // NVMe counts data in units of 1000 sectors of 512 bytes
  let b = units * 512000;
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  while (b >= 1000 && i < u.length - 1) { b /= 1000; i++; }
  return `${b.toFixed(b >= 100 ? 0 : 1)} ${u[i]}`;
};
const NV = {
  critical_warning: ['Critical warning flags', true, (v) => (v ? T('bad', 'The drive raised a warning', 0) : FINE), (v) => (v ? `0x${v.toString(16)}` : 'None')],
  media_errors: ['Data errors it could not fix', true, (v) => (v > 0 ? T('warn', 'Should be 0', 1) : FINE)],
  available_spare: ['Spare space left', true, (v, l) => (l.available_spare_threshold != null && v <= l.available_spare_threshold ? T('bad', 'Below the limit the maker set', 0) : FINE), (v) => `${v}%`],
  available_spare_threshold: ['Spare space limit', false, () => NONE, (v) => `${v}%`],
  percentage_used: ['Rated life used', true, (v) => (v >= 100 ? T('bad', 'Past its rated life', 0) : v >= 90 ? T('warn', 'Near the end of its rated life', 1) : FINE), (v) => `${v}%`],
  temperature: ['Temperature', false, (v) => (v >= 80 ? T('bad', 'Too hot', 0) : v >= 70 ? T('warn', 'Running hot', 1) : FINE), (v) => `${v} °C`],
  warning_temp_time: ['Minutes above its warning temperature', false, (v) => (v > 0 ? T('warn', 'Has run hot', 1) : FINE)],
  critical_comp_time: ['Minutes above its critical temperature', false, (v) => (v > 0 ? T('warn', 'Has run dangerously hot', 1) : FINE)],
  num_err_log_entries: ['Entries in its error log', false, (v) => (v > 0 ? T('off', 'Often harmless on NVMe', 2) : FINE)],
  unsafe_shutdowns: ['Unexpected power losses', false, () => NONE],
  power_on_hours: ['Hours powered on', false, () => NONE],
  power_cycles: ['Times powered on', false, () => NONE],
  data_units_written: ['Total data written', false, () => NONE, big],
  data_units_read: ['Total data read', false, () => NONE, big],
  host_writes: ['Write commands', false, () => NONE],
  host_reads: ['Read commands', false, () => NONE],
  controller_busy_time: ['Minutes busy', false, () => NONE],
};
export function nvmeRows(m) {
  const log = m.nvmeLog || {};
  return Object.keys(log).filter((k) => typeof log[k] === 'number').map((k, i) => {
    const d = NV[k] || [pretty(k).replace(/^./, (c) => c.toUpperCase()), false, () => NONE];
    const st = d[2](log[k], log);
    return { id: k, k: i, label: d[0], key: d[1], st, shown: d[3] ? d[3](log[k]) : Number(log[k]).toLocaleString(), worry: st.tone === 'bad' || st.tone === 'warn' ? `${d[0].toLowerCase()}: ${d[3] ? d[3](log[k]) : log[k]}` : null };
  }).sort((x, y) => x.st.rank - y.st.rank || (y.key ? 1 : 0) - (x.key ? 1 : 0) || x.k - y.k);
}

// Everything that is out of spec on this drive, worst first.
export function smartIssues(m) {
  if (!m || !m.ok) return { bad: [], warn: [] };
  const rows = [...ataRows(m), ...nvmeRows(m)];
  const stats = statRows(m);
  const bad = rows.filter((r) => r.st.tone === 'bad').map((r) => r.worry);
  const warn = rows.filter((r) => r.st.tone === 'warn').map((r) => r.worry);
  // The statistics log repeats several attribute counts, so it only adds to the
  // list when the drive itself flagged an entry or there is no attribute table.
  stats.filter((s) => s.st.tone === 'bad').forEach((s) => bad.push(`${s.name.toLowerCase()}: ${s.shown}`));
  if (!(m.attrs || []).length) stats.filter((s) => s.st.tone === 'warn').forEach((s) => warn.push(`${s.name.toLowerCase()}: ${s.shown}`));
  return { bad, warn };
}

// Proxmox reports disks through its own API (/nodes/{node}/disks/list and .../disks/smart),
// in a different shape than smartctl's JSON. This turns one disk into the same shape the
// TrueNAS reader produces, so the same verdicts and report work for both.
const NV_TEXT = {
  'critical warning': 'critical_warning', temperature: 'temperature', 'available spare': 'available_spare',
  'available spare threshold': 'available_spare_threshold', 'percentage used': 'percentage_used',
  'data units read': 'data_units_read', 'data units written': 'data_units_written', 'host read commands': 'host_reads',
  'host write commands': 'host_writes', 'controller busy time': 'controller_busy_time', 'power cycles': 'power_cycles',
  'power on hours': 'power_on_hours', 'unsafe shutdowns': 'unsafe_shutdowns', 'media and data integrity errors': 'media_errors',
  'error information log entries': 'num_err_log_entries', 'warning comp. temperature time': 'warning_temp_time',
  'critical comp. temperature time': 'critical_comp_time',
};
export function fromProxmox(d, smart) {
  const m = { name: String(d.devpath || '').replace(/^\/dev\//, ''), ok: true, model: d.model, serial: d.serial, about: { rpm: d.rpm != null ? d.rpm : null }, tests: null };
  const health = String((smart && smart.health) || d.health || '').toUpperCase();
  m.passed = /PASSED|^OK$/.test(health) ? true : /FAIL/.test(health) ? false : null;
  const attrs = (smart && Array.isArray(smart.attributes) ? smart.attributes : []).map((a) => {
    const raw = String(a.raw == null ? '' : a.raw).trim();
    const fail = String(a.fail || '-');
    return {
      id: parseInt(String(a.id).trim(), 10), name: a.name, value: a.normalized != null ? Number(a.normalized) : a.value != null ? Number(a.value) : null,
      worst: a.worst != null ? Number(a.worst) : null, thresh: a.threshold != null ? Number(a.threshold) : 0, raw, rawValue: parseInt(raw, 10),
      prefail: /P/.test(String(a.flags || '')), failed: /now/i.test(fail) ? 'now' : /past/i.test(fail) ? 'past' : '',
    };
  });
  m.attrs = attrs;
  const raw = (id) => { const a = attrs.find((x) => x.id === id); return a && !isNaN(a.rawValue) ? a.rawValue : null; };
  m.hours = raw(9); m.realloc = raw(5); m.pending = raw(197); m.uncorr = raw(198); m.crc = raw(199); m.cycles = raw(12);
  m.temp = raw(194) != null ? raw(194) : raw(190);
  // NVMe and SAS come back as plain text
  const text = smart && smart.type === 'text' ? String(smart.text || '') : '';
  if (text) {
    const log = {};
    for (const line of text.split('\n')) {
      const mm = /^([A-Za-z .]+?):\s+(.+)$/.exec(line.trim());
      if (!mm) continue;
      const key = NV_TEXT[mm[1].replace(/\s+/g, ' ').trim().toLowerCase()];
      if (!key) continue;
      const v = mm[2].trim();
      const n = /^0x[0-9a-f]+/i.test(v) ? parseInt(v, 16) : parseInt(v.replace(/[,\s]/g, '').replace(/\[.*$/, ''), 10);
      if (!isNaN(n)) log[key] = n;
    }
    if (Object.keys(log).length) {
      m.nvmeLog = log;
      m.nvme = { used: log.percentage_used, spare: log.available_spare, mediaErrors: log.media_errors, warning: log.critical_warning };
      if (log.power_on_hours != null) m.hours = log.power_on_hours;
      if (log.temperature != null) m.temp = log.temperature;
      if (log.power_cycles != null) m.cycles = log.power_cycles;
    } else m.text = text.trim().slice(0, 6000);
  }
  if (!attrs.length && !text && m.passed == null) { m.ok = false; m.error = 'Proxmox has no health report for this disk.'; }
  return m;
}

// The backup server lists disks the same way with a few different names. NVMe drives come back
// as name/value pairs without an id, which read like smartctl's text.
export function pbsDisk(d) {
  return { devpath: d.devpath || `/dev/${d.name}`, model: d.model, serial: d.serial, size: d.size, type: d['disk-type'], health: d.status, wearout: d.wearout, used: d.used, rpm: d.rpm }; // wearout: percent of life left, as on Proxmox VE
}
export function fromPbs(d, sm) {
  const disk = pbsDisk(d);
  const attrs = sm && Array.isArray(sm.attributes) ? sm.attributes : [];
  const withId = attrs.filter((a) => a.id != null && String(a.id).trim() !== '');
  const smart = !sm ? null : withId.length
    ? { health: sm.status, type: 'ata', attributes: withId }
    : { health: sm.status, type: 'text', text: attrs.map((a) => `${a.name}: ${a.raw != null ? a.raw : a.value}`).join('\n') };
  return { d: disk, m: fromProxmox(disk, smart) };
}
