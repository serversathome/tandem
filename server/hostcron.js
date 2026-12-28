import crypto from 'node:crypto';
import { sshExec } from './ssh.js';

// Scheduled tasks (cron) on a Proxmox VE or Proxmox Backup Server host. Neither has an API
// for them, so Tandem reads them over its SSH key (the same one the host shell uses).
//
// Every job is listed: root's own crontab, /etc/crontab and /etc/cron.d/*. Tandem writes two
// places: /etc/cron.d/tandem for tasks made in Tandem, and root's own crontab, which belongs
// to the person (a backup of it is kept before each change). Files under /etc/cron.d and
// /etc/crontab mostly come from installed packages, whose updates would undo or block an
// edit, so those are shown and can be run, but are not changed.

const FILE = '/etc/cron.d/tandem';
const OFF = '#tandem-off ';
const MACRO = { '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@weekly': '0 0 * * 0', '@monthly': '0 0 1 * *', '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *' };
const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const unb64 = (s) => { try { return Buffer.from(String(s), 'base64').toString('utf8'); } catch { return ''; } };
const clean = (v, n) => String(v == null ? '' : v).replace(/[\r\n]/g, ' ').trim().slice(0, n);

function schedOf(spec) {
  const t = MACRO[spec] || spec;
  const p = t.split(/\s+/);
  if (spec === '@reboot') return { reboot: true };
  return p.length === 5 ? { minute: p[0], hour: p[1], dom: p[2], month: p[3], dow: p[4] } : null;
}

// One cron line into a job, or null. withUser: the line has a user field (system crontabs).
function parseLine(line, withUser) {
  const l = line.trim();
  if (!l || l.startsWith('#') || /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(l)) return null;
  const parts = l.split(/\s+/);
  let spec;
  let rest;
  if (l.startsWith('@')) { spec = parts[0]; rest = parts.slice(1); } else { if (parts.length < 6) return null; spec = parts.slice(0, 5).join(' '); rest = parts.slice(5); }
  const user = withUser ? rest.shift() : 'root';
  const command = rest.join(' ');
  if (!command) return null;
  return { spec, schedule: schedOf(spec), user, command };
}

// The managed file: each job is a comment carrying its id, description and state, then the line.
function parseManaged(text) {
  const out = [];
  const lines = String(text || '').split('\n');
  for (let k = 0; k < lines.length; k++) {
    const m = /^# tandem-job id=([a-f0-9]{8,16}) on=([01]) desc=(\S*)$/.exec(lines[k].trim());
    if (!m) continue;
    const next = (lines[k + 1] || '').replace(/^#off /, '');
    const j = parseLine(next, true);
    if (j) out.push({ ...j, id: m[1], enabled: m[2] === '1', description: unb64(m[3]), managed: true, source: FILE });
    k += 1;
  }
  return out;
}
function writeManaged(jobs) {
  const head = '# Scheduled tasks made in Tandem. Tandem rewrites this file: change them in Tandem.\nSHELL=/bin/bash\nPATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\n\n';
  return head + jobs.map((j) => `# tandem-job id=${j.id} on=${j.enabled ? 1 : 0} desc=${b64(j.description || '')}\n${j.enabled ? '' : '#off '}${j.spec} ${j.user} ${j.command}\n`).join('') ;
}

function validate(v) {
  const description = clean(v.description, 120);
  const command = clean(v.command, 1000);
  const user = clean(v.user || 'root', 32);
  const spec = clean(v.spec, 60);
  if (!command) throw new Error('Give the command to run.');
  if (!/^[a-z_][a-z0-9_-]*$/.test(user)) throw new Error('That user name is not valid.');
  if (!(MACRO[spec] || spec === '@reboot' || /^(\S+\s+){4}\S+$/.test(spec))) throw new Error('The schedule should be five cron fields, like 0 3 * * 1.');
  if (!(MACRO[spec] || spec === '@reboot') && !spec.split(/\s+/).every((f) => /^[0-9*,/\-a-zA-Z]+$/.test(f))) throw new Error('The schedule has characters cron does not use.');
  return { description, command, user, spec, enabled: v.enabled !== false };
}

const SAMPLE = () => ({
  jobs: [
    { id: 'de00a1b2c3', managed: true, enabled: true, description: 'Prune old ISO downloads', spec: '30 4 * * 0', user: 'root', command: 'find /var/lib/vz/template/iso -mtime +90 -name "*.iso" -delete', source: FILE },
    { id: null, managed: false, enabled: true, description: '', spec: '0 2 * * *', user: 'root', command: 'apt update && apt -y dist-upgrade && apt -y autoremove', source: 'root crontab', editable: true },
    { id: null, managed: false, enabled: true, description: '', spec: '30 1 * * *', user: 'root', command: '/usr/local/sbin/update-lxcs-cron.sh', source: 'root crontab', editable: true },
    { id: null, managed: false, enabled: true, description: '', spec: '30 3 * * 0', user: 'root', command: 'test -e /usr/libexec/e2fsprogs/e2scrub_all_cron && /usr/libexec/e2fsprogs/e2scrub_all_cron', source: '/etc/cron.d/e2scrub_all' },
    { id: null, managed: false, enabled: true, description: '', spec: '17 * * * *', user: 'root', command: 'cd / && run-parts --report /etc/cron.hourly', source: '/etc/crontab' },
  ],
});

export function makeHostCron({ servers, demo }) {
  const demoState = new Map(); // server id -> sample list (the demo keeps changes in memory)
  const target = (id) => {
    const t = servers.sshTarget(String(id || ''));
    if (!t) throw new Error('Tandem needs shell access to this server to read its scheduled tasks. Set it up on the Servers page.');
    return t;
  };

  async function list(id) {
    if (demo) {
      if (!demoState.has(id)) demoState.set(id, SAMPLE());
      return demoState.get(id).jobs.map((j) => ({ ...j, schedule: schedOf(j.spec), key: j.id || crypto.createHash('sha1').update(`${j.source}|${j.spec}|${j.command}`).digest('hex').slice(0, 12) }));
    }
    const script = "printf '\\nTANDEM_SRC root crontab\\n'; crontab -l -u root 2>/dev/null; for f in /etc/crontab /etc/cron.d/*; do [ -f \"$f\" ] || continue; printf '\\nTANDEM_SRC %s\\n' \"$f\"; cat \"$f\"; done; printf '\\nTANDEM_END\\n'";
    const r = await sshExec(target(id), script, { timeout: 30000, sudo: true });
    const text = r.out.split('\nTANDEM_END')[0];
    const parts = text.split(/\nTANDEM_SRC (.+)\n/);
    const jobs = [];
    for (let k = 1; k < parts.length; k += 2) {
      const src = parts[k].trim();
      const body = parts[k + 1] || '';
      if (src === FILE) { jobs.push(...parseManaged(body)); continue; }
      const root = src === 'root crontab';
      for (const line of body.split('\n')) {
        // a job switched off in Tandem stays in root's crontab, commented out with a marker
        const off = root && line.startsWith(OFF);
        const j = parseLine(off ? line.slice(OFF.length) : line, !root);
        if (j) jobs.push({ ...j, id: null, managed: false, editable: root, enabled: !off, description: '', source: src });
      }
    }
    return jobs.map((j) => ({ ...j, key: j.id || crypto.createHash('sha1').update(`${j.source}|${j.spec}|${j.command}`).digest('hex').slice(0, 12) }));
  }

  async function saveManaged(id, jobs) {
    if (demo) {
      const st = demoState.get(id) || SAMPLE();
      st.jobs = [...jobs.map((j) => ({ ...j, managed: true, source: FILE })), ...st.jobs.filter((j) => !j.managed)];
      demoState.set(id, st);
      return;
    }
    // written whole, then moved into place, so cron never reads half a file
    const cmd = `umask 022; echo ${b64(writeManaged(jobs))} | base64 -d > ${FILE}.new && chmod 644 ${FILE}.new && mv -f ${FILE}.new ${FILE} && echo TANDEM_OK`;
    const r = await sshExec(target(id), cmd, { timeout: 30000, sudo: true });
    if (!/TANDEM_OK/.test(r.out)) throw new Error(`The host would not save the task: ${r.out.trim().slice(-200)}`);
  }
  const managedOf = async (id) => (await list(id)).filter((j) => j.managed);

  // Change one job in root's crontab in place. The line is found by its exact schedule and
  // command; if the crontab changed underneath, nothing is written.
  async function editRoot(id, key, change) {
    const job = (await list(id)).find((j) => j.key === key && j.source === 'root crontab');
    if (!job) throw new Error('That task is no longer in the crontab. Reload the page.');
    if (demo) {
      const st = demoState.get(id);
      const k = st.jobs.findIndex((j) => j.source === 'root crontab' && j.spec === job.spec && j.command === job.command);
      const next = change(job);
      if (next === null) st.jobs.splice(k, 1); else st.jobs[k] = { ...st.jobs[k], ...next };
      return next;
    }
    const t = target(id);
    const r = await sshExec(t, "crontab -l -u root 2>/dev/null; printf '\\nTANDEM_END\\n'", { timeout: 20000, sudo: true });
    const lines = r.out.split('\nTANDEM_END')[0].split('\n');
    const k = lines.findIndex((l) => {
      const off = l.startsWith(OFF);
      const j = parseLine(off ? l.slice(OFF.length) : l, false);
      return j && j.spec === job.spec && j.command === job.command;
    });
    if (k < 0) throw new Error('The crontab changed while you were looking. Reload the page and try again.');
    const next = change(job);
    if (next === null) lines.splice(k, 1);
    else lines[k] = `${next.enabled ? '' : OFF}${next.spec} ${next.command}`;
    const text = `${lines.join('\n').replace(/\n+$/, '')}\n`;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const cmd = `crontab -l -u root > /root/crontab.bak-tandem-${stamp} 2>/dev/null; chmod 600 /root/crontab.bak-tandem-${stamp}; echo ${b64(text)} | base64 -d | crontab -u root - && echo TANDEM_OK`;
    const w = await sshExec(t, cmd, { timeout: 20000, sudo: true });
    if (!/TANDEM_OK/.test(w.out)) throw new Error(`The host would not save the crontab: ${w.out.trim().slice(-200)}`);
    return next;
  }

  return {
    list,
    async create(id, v) {
      const job = { ...validate(v), id: crypto.randomBytes(5).toString('hex') };
      const jobs = await managedOf(id);
      if (jobs.length >= 100) throw new Error('A hundred tasks is the limit.');
      await saveManaged(id, [...jobs, job]);
      return job;
    },
    async update(id, jobId, v) {
      if (!/^[a-f0-9]{10}$/.test(String(jobId))) {
        return editRoot(id, String(jobId), (j) => { const n = validate({ ...j, ...v, user: 'root' }); return { spec: n.spec, command: n.command, enabled: n.enabled }; });
      }
      const jobs = await managedOf(id);
      const k = jobs.findIndex((j) => j.id === jobId);
      if (k < 0) throw new Error('That task is no longer there. Reload the page.');
      jobs[k] = { ...jobs[k], ...validate({ ...jobs[k], ...v }) };
      await saveManaged(id, jobs);
      return jobs[k];
    },
    async remove(id, jobId) {
      if (!/^[a-f0-9]{10}$/.test(String(jobId))) return editRoot(id, String(jobId), () => null);
      const jobs = await managedOf(id);
      if (!jobs.some((j) => j.id === jobId)) throw new Error('That task is no longer there. Reload the page.');
      await saveManaged(id, jobs.filter((j) => j.id !== jobId));
      return null;
    },
    // Runs a listed job once, in the background, exactly as the host has it (never a command sent by the page).
    async run(id, key) {
      const job = (await list(id)).find((j) => j.key === key);
      if (!job) throw new Error('That task is no longer there.');
      if (demo) return { started: true, demo: true };
      const user = /^[a-z_][a-z0-9_-]*$/.test(job.user) ? job.user : 'root';
      const log = `/tmp/tandem-run-${key}.log`;
      const inner = `cd / && ${job.command.replace(/\\%/g, '%')}`;
      const cmd = `nohup runuser -u ${user} -- /bin/sh -c ${JSON.stringify(inner).replace(/\$/g, '\\$').replace(/`/g, '\\`')} > ${log} 2>&1 < /dev/null & echo TANDEM_OK`;
      const r = await sshExec(target(id), cmd, { timeout: 20000, sudo: true });
      if (!/TANDEM_OK/.test(r.out)) throw new Error(`The host did not start it: ${r.out.trim().slice(-200)}`);
      return { started: true, log };
    },
  };
}
