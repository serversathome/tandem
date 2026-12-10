import React, { useContext } from 'react';
import { pbsOf } from '../api.js';
import { StatusCtx } from '../ctx.js';
import { useLive } from '../hooks.js';
import { ago, bytes, duration, when } from '../format.js';
import { Facts, Loading, Meter, Page, Section, Status, Table } from '../ui.jsx';

// Proxmox Backup Server: what Proxmox VE never tells you about your backups. Whether they
// have been checked and still read back, whether old ones are being cleaned up, how much
// room is left and how fast it is going. Tandem only reads from it.

const JOB_NAME = {
  backup: 'Backup', reader: 'Restore or read', verificationjob: 'Verification', verify: 'Verification', verify_group: 'Verification', verify_snapshot: 'Verification',
  garbage_collection: 'Clean-up (garbage collection)', prunejob: 'Removing old backups (prune)', prune: 'Removing old backups (prune)', syncjob: 'Copy to another backup server (sync)',
  'logrotate': 'Log rotation', 'aptupdate': 'Checking for updates',
};
export const pbsJobName = (t) => JOB_NAME[t] || String(t || 'Task').replace(/_/g, ' ');

// PBS writes schedules as calendar events: "daily", "05:00", "sat 05:00", "mon..fri 21:00".
const DAYS = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
export function scheduleWords(s) {
  if (!s) return 'Not scheduled';
  const t = String(s).trim().toLowerCase();
  if (t === 'daily') return 'Every day at midnight';
  if (t === 'hourly') return 'Every hour';
  if (t === 'weekly') return 'Every Monday at midnight';
  if (t === 'monthly') return 'On the 1st of every month';
  let m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (m) return `Every day at ${m[1].padStart(2, '0')}:${m[2]}`;
  m = /^([a-z]{3}) (\d{1,2}):(\d{2})$/.exec(t);
  if (m && DAYS[m[1]]) return `Every ${DAYS[m[1]]} at ${m[2].padStart(2, '0')}:${m[3]}`;
  return s;
}

// How a finished run went, in one word plus the reason when it did not go well.
function RunState({ state, end }) {
  if (!state && !end) return <Status tone="off">Not run yet</Status>;
  const ok = state === 'OK';
  const warn = /^WARNINGS/.test(String(state)) || /abort|shutdown/i.test(String(state));
  return (
    <>
      <Status tone={ok ? 'good' : warn ? 'warn' : 'bad'}>{ok ? 'Went fine' : warn ? 'Cut short' : 'Failed'}</Status>
      {end ? <span className="sub">{ago(end)}</span> : null}
      {!ok && state ? <span className="sub" style={{ whiteSpace: 'normal' }}>{String(state).slice(0, 140)}</span> : null}
    </>
  );
}

// Everything one backup server knows, gathered once for its page and for Health & updates.
export async function loadPbs(id) {
  const api = pbsOf(id);
  const soft = (p, q, d = []) => api.get(p, q).catch(() => d);
  const perms = await soft('/access/permissions', undefined, null);
  const [version, node, usage, verify, prune, sync, gcJobs, problems, updates] = await Promise.all([
    api.get('/version'), soft('/nodes/localhost/status', undefined, null), api.get('/status/datastore-usage'), soft('/admin/verify'), soft('/admin/prune'), soft('/admin/sync'),
    soft('/admin/gc'), soft('/nodes/localhost/tasks', { errors: 1, limit: 50, since: Math.floor(Date.now() / 1000) - 7 * 86400 }), soft('/nodes/localhost/apt/update', undefined, null),
  ]);
  const stores = await Promise.all(usage.map(async (u) => {
    const snaps = u.error ? [] : await soft(`/admin/datastore/${encodeURIComponent(u.store)}/snapshots`);
    const gc = gcJobs.find((g) => g.store === u.store) || u['gc-status'] || null;
    const v = { ok: 0, failed: 0, none: 0 };
    for (const s of snaps) v[s.verification ? (s.verification.state === 'ok' ? 'ok' : 'failed') : 'none'] += 1;
    const machines = new Set(snaps.map((s) => `${s['backup-type']}/${s['backup-id']}`));
    return { ...u, gc, snaps, verified: v, machines: machines.size, bad: snaps.filter((s) => s.verification && s.verification.state !== 'ok') };
  }));
  // signed in but allowed to see nothing: the token was made without its permission
  const blind = !!perms && Object.keys(perms).length === 0;
  return { version, node, stores, verify, prune, sync, problems: problems.filter((t) => t.status && t.status !== 'OK'), updates, blind };
}

// What on this backup server deserves a line under "Needs attention".
export function pbsTrouble(d) {
  if (d.blind) return [{ tone: 'warn', text: 'Its API token has no permissions, so Tandem cannot see its datastores or jobs' }];
  const out = [];
  const dayAgo = Date.now() / 1000 - 86400;
  for (const s of d.stores) {
    if (s.error) out.push({ tone: 'bad', text: `Datastore ${s.store} cannot be read: ${String(s.error).slice(0, 120)}` });
    else if (s.total && s.used / s.total >= 0.85) out.push({ tone: 'warn', text: `Datastore ${s.store} is ${Math.round((s.used / s.total) * 100)}% full` });
    if (s.bad.length) out.push({ tone: 'bad', text: `${s.bad.length} backup${s.bad.length === 1 ? '' : 's'} in ${s.store} failed verification and may not restore` });
    if (!s.error && !d.verify.some((j) => j.store === s.store)) out.push({ tone: 'warn', text: `Backups in ${s.store} are never verified: no verification job is set up` });
  }
  const recent = d.problems.filter((t) => t.endtime && t.endtime > dayAgo);
  const byKind = {};
  for (const t of recent) byKind[t.worker_type] = (byKind[t.worker_type] || 0) + 1;
  for (const [k, n] of Object.entries(byKind)) out.push({ tone: k === 'backup' || /verif/.test(k) ? 'bad' : 'warn', text: `${pbsJobName(k)}: ${n === 1 ? 'a run' : `${n} runs`} did not finish properly in the last 24 hours` });
  return out;
}

function OneBackupServer({ server }) {
  const st = useLive(() => loadPbs(server.id), [server.id], 60000);
  const d = st.data;
  const jobs = d ? [
    ...d.stores.filter((s) => !s.error).map((s) => ({ key: `gc-${s.store}`, what: 'Clean-up (garbage collection)', why: 'Frees the space of backups that were removed. Nothing shrinks until this runs.', store: s.store, schedule: s.gc && s.gc.schedule, state: s.gc && s.gc['last-run-state'], end: s.gc && s.gc['last-run-endtime'], next: s.gc && s.gc['next-run'], missing: !(s.gc && s.gc.schedule) && 'No clean-up is scheduled, so removed backups keep taking space.' })),
    ...d.prune.map((j) => ({ key: `p-${j.id}`, what: 'Removing old backups (prune)', why: `Keeps ${['last', 'hourly', 'daily', 'weekly', 'monthly', 'yearly'].filter((k) => j[`keep-${k}`]).map((k) => `${j[`keep-${k}`]} ${k === 'last' ? 'most recent' : k}`).join(', ') || 'everything'} per machine.`, store: j.store, schedule: j.schedule, state: j['last-run-state'], end: j['last-run-endtime'], next: j['next-run'] })),
    ...d.verify.map((j) => ({ key: `v-${j.id}`, what: 'Verification', why: `Reads backups back to prove they can still be restored${j['outdated-after'] ? `, and re-checks each one every ${j['outdated-after']} days` : ''}.`, store: j.store, schedule: j.schedule, state: j['last-run-state'], end: j['last-run-endtime'], next: j['next-run'] })),
    ...d.sync.map((j) => ({ key: `s-${j.id}`, what: 'Copy to another backup server (sync)', why: `${j['sync-direction'] === 'push' ? 'Sends to' : 'Fetches from'} ${j.remote || 'another datastore'}.`, store: j.store, schedule: j.schedule, state: j['last-run-state'], end: j['last-run-endtime'], next: j['next-run'] })),
  ] : [];
  const gaps = d ? [
    ...d.stores.filter((s) => !s.error && !d.prune.some((j) => j.store === s.store)).map((s) => ({ tone: 'warn', text: `Nothing removes old backups from ${s.store}, so it only ever grows. (Proxmox VE may still be pruning it from its own backup job.)` })),
    ...d.stores.filter((s) => !s.error && !d.verify.some((j) => j.store === s.store)).map((s) => ({ tone: 'warn', text: `Backups in ${s.store} are never verified. A backup that cannot be read back is only discovered when you need it.` })),
    ...(d.sync.length ? [] : [{ tone: 'off', text: 'No copy is sent to a second backup server. If this one is lost, so are the backups.' }]),
  ] : [];
  return (
    <div className="server-scope" style={{ marginBottom: 34 }}>
      <div className="stacked-tag"><span className="tag kind-pbs">{server.name}</span>{d && <span className="muted" style={{ marginLeft: 12 }}>Proxmox Backup Server {d.version.version}{d.node && d.node.uptime ? ` · up ${duration(d.node.uptime)}` : ''}{d.updates && d.updates.length ? ` · ${d.updates.length} update${d.updates.length === 1 ? '' : 's'} waiting` : ''}</span>}</div>
      <Loading state={st}>
        {d && d.blind && (
          <div className="banner">
            <strong>The token works, but it is not allowed to see anything yet.</strong> A backup server gives a new API token no permissions, and then shows it empty lists instead of an error. On the backup server:
            <ol style={{ margin: '8px 0 0', paddingLeft: 20, lineHeight: 1.7 }}>
              <li>Go to <b>Configuration</b>, then <b>Access Control</b>, and open the <b>Permissions</b> tab.</li>
              <li>Click <b>Add</b>, then <b>API Token Permission</b>.</li>
              <li>Path: <b>/</b>. API Token: the one you made for Tandem (for example <b>root@pam!tandem</b>). Role: <b>Audit</b>. Leave <b>Propagate</b> ticked. Click <b>Add</b>.</li>
            </ol>
            <p style={{ margin: '8px 0 0' }}>This page fills in by itself within a minute.</p>
          </div>
        )}
        {d && !d.blind && (
          <>
            <div className="panel-grid">
              {d.stores.map((s) => {
                const gc = s.gc || {};
                const dedup = gc['disk-bytes'] ? gc['index-data-bytes'] / gc['disk-bytes'] : null;
                const full = s['estimated-full-date'];
                return (
                  <div className="panel wide" key={s.store}>
                    <div className="panel-title">Datastore {s.store}</div>
                    {s.error ? <div className="banner bad" style={{ marginTop: 10 }}>This datastore cannot be read: {s.error}</div> : (
                      <>
                        <Meter label="Space used" metric="disk" value={s.total ? (s.used / s.total) * 100 : 0} text={`${bytes(s.used)} of ${bytes(s.total)}`} />
                        <div style={{ height: 16 }} />
                        <Facts items={[
                          ['Backups kept', `${s.snaps.length.toLocaleString()} of ${s.machines} machine${s.machines === 1 ? '' : 's'}`],
                          ['Checked and readable', `${s.verified.ok.toLocaleString()} of ${s.snaps.length.toLocaleString()}${s.verified.failed ? `, ${s.verified.failed} FAILED` : ''}${s.verified.none ? `, ${s.verified.none} not checked yet` : ''}`],
                          ['Saved by storing identical data once', dedup ? `${dedup.toFixed(1)}x: ${bytes(gc['index-data-bytes'])} of backups fit in ${bytes(gc['disk-bytes'])}` : null],
                          ['Expected to be full', full && full > Date.now() / 1000 ? `${new Date(full * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'long' })} at the current pace` : 'Not at the current pace'],
                          ['Waiting for the next clean-up', gc['pending-bytes'] ? `${bytes(gc['pending-bytes'])} of removed backups` : null],
                        ]} />
                      </>
                    )}
                  </div>
                );
              })}
            </div>

            {gaps.length > 0 && (
              <ul className="list" style={{ margin: '4px 0 18px' }}>
                {gaps.map((g, k) => <li key={k}><Status tone={g.tone}><span style={{ whiteSpace: 'normal' }}>{g.text}</span></Status></li>)}
              </ul>
            )}

            <Section title="Housekeeping" hint="The jobs that keep the backups trustworthy and the datastore from filling up. Change them in the backup server's own page. The times under When are on the backup server's clock, which may be in another time zone than yours; Last run and Next run are in your time.">
              <Table
                rows={jobs}
                rowKey={(j) => j.key}
                empty="No housekeeping jobs"
                emptyHint="This backup server has no clean-up, prune or verification scheduled."
                cols={[
                  { key: 'what', head: 'Job', cls: 'name', cell: (j) => (<>{j.what}<span className="sub" style={{ whiteSpace: 'normal' }}>{j.why}</span></>) },
                  { key: 'store', head: 'Datastore' },
                  { key: 'schedule', head: 'When', cell: (j) => (j.missing ? <Status tone="warn"><span style={{ whiteSpace: 'normal' }}>{j.missing}</span></Status> : scheduleWords(j.schedule)) },
                  { key: 'state', head: 'Last run', sort: (j) => j.end || 0, cell: (j) => <RunState state={j.state} end={j.end} /> },
                  { key: 'next', head: 'Next run', sort: (j) => j.next || 0, cell: (j) => (j.next ? when(j.next) : '-') },
                ]}
              />
            </Section>

            {d.stores.some((s) => s.bad.length > 0) && (
              <Section title="Backups that failed verification" hint="These could not be read back completely. Do not rely on them: make a fresh backup of the machine, then remove these.">
                <Table
                  rows={d.stores.flatMap((s) => s.bad.map((b) => ({ ...b, store: s.store })))}
                  rowKey={(b) => `${b.store}/${b['backup-type']}/${b['backup-id']}/${b['backup-time']}`}
                  cols={[
                    { key: 'who', head: 'Machine', cls: 'name', cell: (b) => (<>{b.comment || `ID ${b['backup-id']}`}<span className="sub">{b['backup-type'] === 'vm' ? 'Virtual machine' : b['backup-type'] === 'ct' ? 'Container' : 'Host'} {b['backup-id']}</span></>) },
                    { key: 'when', head: 'Backup taken', sort: (b) => b['backup-time'], cell: (b) => when(b['backup-time']) },
                    { key: 'size', head: 'Size', cls: 'num', right: true, sort: (b) => b.size || 0, cell: (b) => (b.size ? bytes(b.size) : '-') },
                    { key: 'store', head: 'Datastore' },
                  ]}
                />
              </Section>
            )}

            <Section title="Problems in the last 7 days" hint="Runs on the backup server that did not finish properly.">
              <Table
                rows={d.problems}
                rowKey={(t) => t.upid}
                empty="Nothing went wrong"
                emptyHint="Every backup, verification and clean-up in the last week finished properly."
                cols={[
                  { key: 'what', head: 'What', cls: 'name', cell: (t) => (<>{pbsJobName(t.worker_type)}<span className="sub">{String(t.worker_id || '').replace(/\\x3a/g, ':').replace(/\\x2d/g, '-')}</span></>) },
                  { key: 'when', head: 'When', sort: (t) => t.endtime || t.starttime, cell: (t) => (<>{when(t.endtime || t.starttime)}<span className="sub">{ago(t.endtime || t.starttime)}</span></>) },
                  { key: 'why', head: 'What it said', cell: (t) => <span style={{ whiteSpace: 'normal' }}>{String(t.status).slice(0, 160)}</span> },
                ]}
              />
            </Section>
          </>
        )}
      </Loading>
    </div>
  );
}

export function BackupServers() {
  const status = useContext(StatusCtx);
  const list = status.servers.filter((x) => x.kind === 'pbs');
  return (
    <Page eyebrow="Proxmox Backup Server" title={list.length > 1 ? 'Backup servers' : 'Backup server'} lede="Whether your backups can be trusted: checked and readable, cleaned up on time, and with room to grow. Tandem only reads from a backup server.">
      {list.length === 0 ? <div className="banner">No backup server has been added yet. Add one under Servers.</div> : list.map((s) => (s.problem ? <div className="banner bad" key={s.id}><strong>{s.name}:</strong> {s.problem}</div> : <OneBackupServer key={s.id} server={s} />))}
    </Page>
  );
}
