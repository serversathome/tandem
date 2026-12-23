import React, { useEffect, useRef, useState } from 'react';
import { snap } from '../scope.jsx';
import { backupRetention, bytes } from '../format.js';
import { Chk, F, Num, Sel, Txt } from './VmWizard.jsx';

/* ---------- Create or edit a Proxmox backup job (Datacenter, Backup) ---------- */

const DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
const KEEPS = [['keep-last', 'Newest'], ['keep-hourly', 'Hourly'], ['keep-daily', 'Daily'], ['keep-weekly', 'Weekly'], ['keep-monthly', 'Monthly'], ['keep-yearly', 'Yearly']];
const pad = (n) => String(n).padStart(2, '0');
// Times in 15-minute steps, labelled the way people read them; a saved time off the steps stays listed.
const clock = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`; };
const timeOptions = (cur) => {
  const all = [];
  for (let m = 0; m < 24 * 60; m += 15) all.push(`${pad(Math.floor(m / 60))}:${pad(m % 60)}`);
  if (cur && !all.includes(cur)) all.push(cur);
  return all.sort().map((t) => [t, clock(t)]);
};

// Proxmox writes schedules as systemd-style calendar events. The common shapes ("02:30",
// "daily", "mon..fri 02:30", "sat,sun 03:00", "hourly") get friendly controls; anything else
// is kept as text so nothing a power user wrote is lost.
function readSchedule(s) {
  const text = String(s || '').trim();
  let m;
  if (!text || text === 'daily') return { kind: 'daily', time: '00:00', days: [], text };
  if (text === 'hourly') return { kind: 'hourly', time: '00:00', days: [], text };
  if ((m = /^(\d{1,2}):(\d{2})$/.exec(text))) return { kind: 'daily', time: `${pad(m[1])}:${m[2]}`, days: [], text };
  if ((m = /^([a-z.,]+)\s+(\d{1,2}):(\d{2})$/.exec(text))) {
    const order = DAYS.map(([d]) => d);
    const days = new Set();
    for (const part of m[1].split(',')) {
      const r = /^([a-z]{3})(?:\.\.([a-z]{3}))?$/.exec(part);
      if (!r || !order.includes(r[1]) || (r[2] && !order.includes(r[2]))) return { kind: 'custom', time: '00:00', days: [], text };
      const a = order.indexOf(r[1]);
      const b = r[2] ? order.indexOf(r[2]) : a;
      for (let i = a; ; i = (i + 1) % 7) { days.add(order[i]); if (i === b) break; }
    }
    return { kind: 'days', time: `${pad(m[2])}:${m[3]}`, days: order.filter((d) => days.has(d)), text };
  }
  return { kind: 'custom', time: '00:00', days: [], text };
}

function writeSchedule(s) {
  if (s.kind === 'hourly') return 'hourly';
  if (s.kind === 'custom') return s.text.trim();
  if (s.kind === 'days' && s.days.length && s.days.length < 7) return `${s.days.join(',')} ${s.time}`;
  return s.time;
}

function readKeep(p) {
  if (!p) return { how: 'storage', vals: {} };
  const vals = Object.fromEntries(String(p).split(',').map((x) => x.split('=')).filter((x) => x.length === 2));
  if (vals['keep-all'] === '1') return { how: 'all', vals: {} };
  return { how: 'some', vals };
}

const idList = (s) => String(s || '').split(/[,\s]+/).filter(Boolean);

export default function BackupJob({ job, close }) {
  const { pve } = snap();
  const editing = !!job;
  const [cx, setCx] = useState(null);
  const [loadErr, setLoadErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const j = job || {};
  const [what, setWhat] = useState(j.pool ? 'pool' : Number(j.all) ? (j.exclude ? 'except' : 'all') : j.vmid ? 'some' : 'all');
  const [picked, setPicked] = useState(() => new Set(idList(j.vmid || j.exclude)));
  const [pool, setPool] = useState(j.pool || '');
  const [storage, setStorage] = useState(j.storage || '');
  const [sched, setSched] = useState(() => readSchedule(job ? j.schedule : '01:00'));
  const [mode, setMode] = useState(j.mode || 'snapshot');
  const [compress, setCompress] = useState(j.compress == null ? 'zstd' : String(j.compress));
  const [keep, setKeep] = useState(() => (editing ? readKeep(backupRetention(j['prune-backups'])) : { how: 'some', vals: { 'keep-daily': '7', 'keep-weekly': '4' } }));
  const [node, setNode] = useState(j.node || '');
  const [comment, setComment] = useState(j.comment || '');
  const [notes, setNotes] = useState(editing ? j['notes-template'] || '' : '{{guestname}}');
  const [enabled, setEnabled] = useState(j.enabled == null || Number(j.enabled) === 1);
  const [missed, setMissed] = useState(Number(j['repeat-missed']) === 1);
  const [preview, setPreview] = useState(null);

  useEffect(() => {
    (async () => {
      try {
        const [res, stores, pools, nodes] = await Promise.all([
          pve.get('/cluster/resources', { type: 'vm' }),
          pve.get('/cluster/resources', { type: 'storage' }),
          pve.get('/pools').catch(() => []),
          pve.get('/nodes').catch(() => []),
        ]);
        // one entry per storage name: a shared storage is listed once per node
        const seen = new Map();
        for (const s of stores) if (String(s.content || '').split(',').includes('backup') && !seen.has(s.storage)) seen.set(s.storage, s);
        const backupStores = [...seen.values()].sort((a, b) => a.storage.localeCompare(b.storage));
        setCx({
          guests: res.filter((g) => !g.template).sort((a, b) => a.vmid - b.vmid),
          stores: backupStores,
          pools: pools.map((p) => p.poolid).filter(Boolean),
          nodes: nodes.map((n) => n.node).sort(),
        });
        if (!j.storage && backupStores[0]) setStorage(backupStores[0].storage);
      } catch (e) {
        setLoadErr(e.message);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ask Proxmox itself when the schedule would next run: it is the one that has to understand it.
  const schedText = writeSchedule(sched);
  const asked = useRef(0);
  useEffect(() => {
    const n = ++asked.current;
    setPreview(null);
    if (!schedText) return undefined;
    const t = setTimeout(async () => {
      try {
        const runs = await pve.get('/cluster/jobs/schedule-analyze', { schedule: schedText, iterations: 3 });
        if (n === asked.current) setPreview({ runs: (runs || []).map((r) => r.timestamp) });
      } catch (e) {
        if (n === asked.current) setPreview({ error: 'Proxmox does not understand this schedule.' });
      }
    }, 350);
    return () => clearTimeout(t);
  }, [schedText]);

  const store = cx && cx.stores.find((s) => s.storage === storage);
  const toPbs = store && store.plugintype === 'pbs';
  const flip = (id) => setPicked((old) => { const n = new Set(old); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const ids = [...picked].sort((a, b) => a - b);
  const keepOk = keep.how !== 'some' || KEEPS.some(([k]) => Number(keep.vals[k]) > 0);
  const problems = [
    (what === 'some' || what === 'except') && !ids.length && (what === 'some' ? 'Pick at least one machine.' : 'Pick at least one machine to leave out, or choose Everything.'),
    what === 'pool' && !pool && 'Choose a pool.',
    !storage && 'Choose where the backups go.',
    !schedText && 'Set when it runs.',
    sched.kind === 'days' && !sched.days.length && 'Pick at least one day.',
    preview && preview.error,
    !keepOk && 'Set how many backups to keep, or choose another option.',
  ].filter(Boolean);

  const save = async () => {
    setSaving(true);
    setError('');
    const body = { storage, schedule: schedText, mode, enabled: enabled ? 1 : 0, 'repeat-missed': missed ? 1 : 0 };
    const drop = [];
    const set = (k, v) => { if (v === '' || v == null) drop.push(k); else body[k] = v; };
    if (what === 'all') { body.all = 1; drop.push('vmid', 'exclude', 'pool'); }
    if (what === 'except') { body.all = 1; body.exclude = ids.join(','); drop.push('vmid', 'pool'); }
    if (what === 'some') { body.all = 0; body.vmid = ids.join(','); drop.push('exclude', 'pool'); }
    if (what === 'pool') { body.all = 0; body.pool = pool; drop.push('vmid', 'exclude'); }
    if (toPbs) drop.push('compress'); else body.compress = compress;
    if (keep.how === 'storage') drop.push('prune-backups');
    else body['prune-backups'] = keep.how === 'all' ? 'keep-all=1' : KEEPS.filter(([k]) => Number(keep.vals[k]) > 0).map(([k]) => `${k}=${Number(keep.vals[k])}`).join(',');
    set('node', node);
    set('comment', comment.trim());
    set('notes-template', notes.trim());
    try {
      if (editing) {
        // a field Proxmox never had cannot be "deleted"; asking only removes what is there
        const del = drop.filter((k) => j[k] != null && j[k] !== '');
        await pve.put(`/cluster/backup/${encodeURIComponent(j.id)}`, del.length ? { ...body, delete: del.join(',') } : body);
      } else {
        for (const k of ['vmid', 'exclude', 'pool']) if (body[k] == null) delete body[k];
        await pve.post('/cluster/backup', body);
      }
      close(true);
    } catch (e) {
      setError(e.message);
      setSaving(false);
    }
  };

  const nextRuns = preview && preview.runs
    ? preview.runs.length
      ? `Next: ${preview.runs.map((t) => new Date(t * 1000).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })).join(' · ')}`
      : 'This schedule never runs.'
    : '';

  return (
    <>
      <div className="dlg-body">
        <h2>{editing ? 'Edit backup schedule' : 'New backup schedule'}</h2>
        {loadErr ? (
          <div className="banner bad">{loadErr}</div>
        ) : !cx ? (
          <p className="muted">Loading…</p>
        ) : !cx.stores.length ? (
          <div className="empty"><strong>No storage takes backups</strong>Add a storage with the "Backup" content type in Proxmox (Datacenter, Storage) first.</div>
        ) : (
          <>
            <p className="muted" style={{ marginTop: 0 }}>Proxmox runs this on its own at the times you set, even when Tandem is closed.</p>

            <div className="field">
              <label>What to back up</label>
              <div className="seg" role="group" aria-label="What to back up">
                {[['all', 'Everything'], ['some', 'Only some'], ['except', 'All except'], ...(cx.pools.length || what === 'pool' ? [['pool', 'A pool']] : [])].map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={what === id} onClick={() => setWhat(id)}>{label}</button>
                ))}
              </div>
              <div className="help">
                {{ all: 'Every virtual machine and container, including ones you add later.', some: 'Only the machines ticked below. New machines are not added on their own.', except: 'Everything, including new machines, apart from the ones ticked below.', pool: 'Every machine in the pool, as it is at the time the backup runs.' }[what]}
              </div>
            </div>
            {(what === 'some' || what === 'except') && (
              <div className="pick-list" role="group" aria-label={what === 'some' ? 'Machines to back up' : 'Machines to leave out'}>
                {cx.guests.map((g) => (
                  <label key={g.vmid} className="pick">
                    <input type="checkbox" checked={picked.has(String(g.vmid))} onChange={() => flip(String(g.vmid))} />
                    <span>{g.name || `ID ${g.vmid}`}<span className="sub">ID {g.vmid} · {g.type === 'qemu' ? 'virtual machine' : 'container'}{g.status === 'running' ? '' : ' · stopped'}</span></span>
                  </label>
                ))}
                {ids.filter((id) => !cx.guests.some((g) => String(g.vmid) === id)).map((id) => (
                  <label key={id} className="pick">
                    <input type="checkbox" checked onChange={() => flip(id)} />
                    <span>ID {id}<span className="sub">no longer exists; untick to drop it from the schedule</span></span>
                  </label>
                ))}
              </div>
            )}

            <div className="wiz-grid">
              {what === 'pool' && <F label="Pool"><Sel value={pool} onChange={setPool} options={[...(pool ? [] : [['', 'Choose a pool…']]), ...cx.pools.map((p) => [p, p])]} /></F>}
              <F label="Save backups to" help={toPbs ? 'A Proxmox Backup Server: it compresses and de-duplicates on its own.' : ''}>
                <Sel value={storage} onChange={setStorage} options={[...(cx.stores.some((s) => s.storage === storage) ? [] : [[storage, storage || 'Choose…']]), ...cx.stores.map((s) => [s.storage, `${s.storage}${s.maxdisk ? ` (${bytes(s.maxdisk - (s.disk || 0))} free)` : ''}`])]} />
              </F>
              <F label="How" help={{ snapshot: 'Machines keep running. Best for most setups.', suspend: 'Pauses each machine briefly for a more consistent copy.', stop: 'Shuts each machine down, backs it up and starts it again: the most consistent, with downtime.' }[mode]}>
                <Sel value={mode} onChange={setMode} options={[['snapshot', 'Keep them running'], ['suspend', 'Pause briefly'], ['stop', 'Shut down, back up, start again']]} />
              </F>
            </div>

            <div className="field">
              <label>When</label>
              <div className="seg" role="group" aria-label="When">
                {[['daily', 'Every day'], ['days', 'Some days'], ['hourly', 'Every hour'], ['custom', 'Custom']].map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={sched.kind === id} onClick={() => setSched((s) => ({ ...s, kind: id, text: id === 'custom' && !s.text ? writeSchedule(s) : s.text }))}>{label}</button>
                ))}
              </div>
            </div>
            <div className="wiz-grid">
              {(sched.kind === 'daily' || sched.kind === 'days') && (
                <div className="field time-field">
                  <label>At</label>
                  <Sel value={sched.time} onChange={(v) => setSched((s) => ({ ...s, time: v }))} options={timeOptions(sched.time)} />
                </div>
              )}
              {sched.kind === 'custom' && (
                <F label="Schedule" help='Proxmox calendar format, e.g. "mon..fri 02:30", "sat 03:00" or "*:0/30".'>
                  <Txt value={sched.text} onChange={(v) => setSched((s) => ({ ...s, text: v }))} placeholder="mon..fri 02:30" />
                </F>
              )}
            </div>
            {sched.kind === 'days' && (
              <div className="seg days" role="group" aria-label="Days">
                {DAYS.map(([d, l]) => (
                  <button key={d} type="button" aria-pressed={sched.days.includes(d)} onClick={() => setSched((s) => ({ ...s, days: s.days.includes(d) ? s.days.filter((x) => x !== d) : DAYS.map(([x]) => x).filter((x) => x === d || s.days.includes(x)) }))}>{l}</button>
                ))}
              </div>
            )}
            {(nextRuns || (preview && preview.error)) && <div className={`help ${preview && preview.error ? 'bad' : ''}`} style={{ marginTop: 6 }}>{preview && preview.error ? preview.error : nextRuns}</div>}

            <div className="field">
              <label>Keep</label>
              <div className="seg" role="group" aria-label="Keep">
                {[['some', 'A set number'], ['storage', "The storage's own rule"], ['all', 'Everything']].map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={keep.how === id} onClick={() => setKeep((k) => ({ ...k, how: id }))}>{label}</button>
                ))}
              </div>
              <div className="help">
                {{ some: 'Older backups beyond these counts are removed after each run.', storage: `Uses the retention set on ${storage || 'the storage'} in Proxmox.`, all: 'Nothing is ever removed, so the storage only grows.' }[keep.how]}
              </div>
            </div>
            {keep.how === 'some' && (
              <div className="wiz-grid three keep-grid">
                {KEEPS.map(([k, l]) => (
                  <F key={k} label={l}><Num value={keep.vals[k] || ''} min={0} placeholder="0" onChange={(v) => setKeep((x) => ({ ...x, vals: { ...x.vals, [k]: v } }))} /></F>
                ))}
              </div>
            )}

            <div className="wiz-grid">
              <F label="Description" help="Shown in the list of schedules."><Txt value={comment} onChange={setComment} placeholder="Nightly, everything" /></F>
              <F label="Note on each backup" help="{{guestname}}, {{vmid}}, {{node}} and {{cluster}} are filled in."><Txt value={notes} onChange={setNotes} placeholder="{{guestname}}" /></F>
              {!toPbs && (
                <F label="Compression">
                  <Sel value={compress} onChange={setCompress} options={[['zstd', 'ZSTD (fast and good)'], ['gzip', 'GZIP (widely readable)'], ['lzo', 'LZO (fastest)'], ['0', 'None']]} />
                </F>
              )}
              {(cx.nodes.length > 1 || node) && (
                <F label="Run on" help="Which node's machines this covers.">
                  <Sel value={node} onChange={setNode} options={[['', 'Every node'], ...cx.nodes.map((n) => [n, n])]} />
                </F>
              )}
            </div>
            <Chk checked={enabled} onChange={setEnabled} label="Switched on" help="Off keeps the schedule but does not run it." />
            <Chk checked={missed} onChange={setMissed} label="Catch up on missed runs" help="If the server was off at the scheduled time, run as soon as it is back." />
            {problems.length > 0 && <div className="banner" style={{ marginTop: 12 }}>{problems[0]}</div>}
            {error && <div className="banner bad" style={{ marginTop: 12 }}>{error}</div>}
          </>
        )}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(false)}>Cancel</button>
        {cx && cx.stores.length > 0 && (
          <button type="button" className="btn primary" disabled={saving || problems.length > 0 || !preview} onClick={save}>
            {saving ? 'Saving…' : editing ? 'Save changes' : 'Create schedule'}
          </button>
        )}
      </div>
    </>
  );
}
