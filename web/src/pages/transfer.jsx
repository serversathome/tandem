import React, { useEffect, useRef, useState } from 'react';
import { pveOf, tnOf, transferAction } from '../api.js';
import { bytes } from '../format.js';
import { Meter } from '../ui.jsx';
import { Chk, F, Sel, Txt } from './VmWizard.jsx';
import { cronWords } from './repl.jsx';

// Copy (or move) a dataset from one TrueNAS to another, or to another pool of the same one.
// The servers do the copying between themselves with TrueNAS replication;
// this dialog starts it, follows its progress, and offers to remove the
// original afterwards.
// move: after the copy is verified on the other server, the original is deleted.
// backup: instead of a one-off copy, keep it backed up there on a schedule.
// datasets: when no dataset was chosen beforehand, the ones to choose from.
// Which server opened the connection, said plainly once a copy or backup is set up.
function ModeNote({ run, from, to }) {
  if (!run || (run.mode !== 'PUSH' && run.mode !== 'PULL') || from === to) return null;
  return run.mode === 'PULL'
    ? <p className="small" style={{ margin: '0 0 8px' }}><b>Pull:</b> {to} fetches the snapshots from {from}. {from} holds no login to {to}, so the copies there are out of its reach.</p>
    : <p className="small" style={{ margin: '0 0 8px' }}><b>Push:</b> {from} sends the snapshots to {to}, so {from} holds a login to {to}. For copies that ransomware on {from} cannot reach, set the backup up again with “{to} fetches (pull)”.</p>;
}

export function CopyDataset({ dataset: given, datasets, from, others, close, move = false, backup = false }) {
  const [dataset, setDataset] = useState(given || datasets[0]);
  const leaf = dataset.id.split('/').pop();
  const [every, setEvery] = useState('day');
  const [hour, setHour] = useState('2');
  const [weekday, setWeekday] = useState('0');
  const [keepValue, setKeepValue] = useState('2');
  const [keepUnit, setKeepUnit] = useState('WEEK');
  // every other TrueNAS, and this one too (for a copy on another pool)
  const places = [...others, from];
  const [to, setTo] = useState(places[0].id);
  const same = to === from.id;
  const pool = dataset.id.split('/')[0];
  const [parents, setParents] = useState(null);
  const [parent, setParent] = useState('');
  const [name, setName] = useState(leaf);
  useEffect(() => { setName(dataset.id.split('/').pop()); }, [dataset.id]);
  const [recursive, setRecursive] = useState(true);
  const [readonly, setReadonly] = useState(false);
  // who opens the connection between the two servers: auto | pull | push
  const [direction, setDirection] = useState('auto');
  const [phase, setPhase] = useState('form'); // form | starting | running | removing | done | failed | kept
  const [run, setRun] = useState(null);
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const dest = places.find((x) => x.id === to);
  // A backup follows the snapshot schedule the dataset already has, if it has one.
  const [schedules, setSchedules] = useState([]);
  useEffect(() => {
    if (!backup) return;
    setSchedules([]);
    tnOf(from.id)('pool.snapshottask.query', [['dataset', '=', dataset.id]]).then((x) => alive.current && setSchedules(x || []), () => {});
  }, [dataset.id]);
  const has = schedules.filter((t) => t.dataset === dataset.id && t.enabled !== false && (!recursive || t.recursive) && typeof t.naming_schema === 'string' && !/%(?![YmdHMS])/.test(t.naming_schema));
  const follow = has[0] || null;
  const followWords = follow ? `${cronWords(follow.schedule)}, kept ${follow.lifetime_value} ${String(follow.lifetime_unit || '').toLowerCase()}${follow.lifetime_value === 1 ? '' : 's'}` : '';

  // Where it can go on the other server: any pool or ordinary dataset.
  useEffect(() => {
    setParents(null);
    tnOf(to)('pool.dataset.query', [], { extra: { flat: true, properties: ['available'] } }).then(
      (list) => {
        if (!alive.current) return;
        // on the same server it cannot go inside itself, and another pool is the better first choice
        const ok = list.filter((d) => d.type === 'FILESYSTEM' && !/(^|\/)\.|(^|\/)ix-/.test(d.id) && !(same && (d.id === dataset.id || d.id.startsWith(dataset.id + '/')))).sort((a, b) => a.id.localeCompare(b.id));
        const first = (same && ok.find((d) => d.id.split('/')[0] !== pool)) || ok[0];
        setParents(ok);
        setParent((p) => (ok.some((d) => d.id === p) ? p : first ? first.id : ''));
      },
      (e) => alive.current && (setParents([]), setError(e.message))
    );
  }, [to, dataset.id]);

  const samePool = same && parent && parent.split('/')[0] === pool;
  const target = `${parent}/${name.trim()}`;
  const room = parents && parents.find((d) => d.id === parent);
  const free = room && room.available ? room.available.parsed : null;
  const size = dataset.used ? dataset.used.parsed : null;
  const tight = free != null && size != null && size > free;

  const start = async () => {
    setPhase('starting');
    setError('');
    try {
      const r = backup
        ? await transferAction('backup', { from: from.id, to, dataset: dataset.id, target, recursive, every, hour, weekday, keepValue, keepUnit, direction })
        : await transferAction('dataset', { from: from.id, to, dataset: dataset.id, target, recursive, readonly, direction });
      if (!alive.current) return;
      setRun(r);
      setPhase(r.done ? (move ? 'removing' : 'done') : 'running');
    } catch (e) {
      if (!alive.current) return;
      setError(e.message);
      setPhase('form');
    }
  };

  // Follow the replication job on whichever server is running it.
  useEffect(() => {
    if (phase !== 'running' || !run || run.job == null) return undefined;
    let stop = false;
    const tick = async () => {
      try {
        const j = (await tnOf(run.runOn)('core.get_jobs', [['id', '=', run.job]]))[0];
        if (stop || !alive.current) return;
        setJob(j || null);
        if (j && j.state === 'SUCCESS') return setPhase(move ? 'removing' : 'done');
        if (j && (j.state === 'FAILED' || j.state === 'ABORTED')) { setError(String(j.error || 'TrueNAS stopped the copy.')); return setPhase('failed'); }
      } catch {}
      if (!stop) setTimeout(tick, 2000);
    };
    tick();
    return () => { stop = true; };
  }, [phase, run]);

  // A move: only delete the original once the copy can be seen on the other server.
  useEffect(() => {
    if (phase !== 'removing' || !run) return;
    (async () => {
      try {
        // the demo has nothing to verify: its sample servers just pretend
        if (run.demo) { await tnOf(from.id)('pool.dataset.delete', dataset.id, { recursive: true }); if (alive.current) setPhase('done'); return; }
        const want = recursive ? (await tnOf(from.id)('pool.dataset.query', [['id', '^', `${dataset.id}/`]], { extra: { flat: true, properties: [] } })).map((d) => d.id.slice(dataset.id.length)) : [];
        const need = ['', ...want].map((tail) => `${target}${tail}@${run.snapshot}`);
        const got = new Set((await tnOf(to)('pool.snapshot.query', [['name', '$', `@${run.snapshot}`]], { select: ['name'] })).map((x) => x.name));
        const missing = need.filter((n) => !got.has(n));
        if (missing.length) throw new Error(`The copy could not be confirmed on ${dest.name} (${missing.length} of ${need.length} parts not found), so nothing was deleted.`);
        await tnOf(from.id)('pool.dataset.delete', dataset.id, { recursive: true });
        if (alive.current) setPhase('done');
      } catch (e) {
        if (alive.current) { setError(e.message); setPhase('kept'); }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const pct = job && job.progress ? job.progress.percent || 0 : 0;
  return (
    <>
      <div className="dlg-body">
        <h2>{backup ? 'Back up' : move ? 'Move' : 'Copy'} {dataset.id}</h2>
        {phase === 'form' || phase === 'starting' ? (
          <>
            <p className="muted" style={{ marginTop: 0 }}>{backup ? (same ? `Keeps a copy on another pool of ${from.name} and refreshes it by itself. If the disks of ${pool} fail, the copy is still there.` : `Keeps a copy on another TrueNAS and refreshes it by itself. If ${from.name} is lost, the copy is still there.`) : same ? `${from.name} copies it with TrueNAS replication, from one place on its disks to another. ${move ? 'Once the copy is confirmed, the original is deleted.' : 'The original stays where it is.'}` : `The two servers send the data directly to each other, so it is as fast as your network allows. ${move ? `Once the copy is confirmed on the other server, the original is deleted from ${from.name}.` : `${from.name} keeps its copy.`}`}</p>
            <div className="wiz-grid">
              {!given && (
                <F label="What to back up" wide help="Pick a dataset. Everything inside it can come along.">
                  <Sel value={dataset.id} onChange={(id) => setDataset(datasets.find((d) => d.id === id))} options={datasets.map((d) => [d.id, d.id])} />
                </F>
              )}
              <F label={backup ? 'Back up to' : move ? 'Move to' : 'Copy to'}>
                <Sel value={to} onChange={setTo} options={[[from.id, `Another pool on ${from.name} (same server)`], ...others.map((x) => [x.id, x.name])]} />
              </F>
              <F label="Put it inside" help={free != null ? `${bytes(free)} free there` : 'A pool or dataset to keep it in'}>
                {parents ? <Sel value={parent} onChange={setParent} options={parents.map((d) => [d.id, d.id])} /> : <select disabled><option>Loading…</option></select>}
              </F>
              <F label="Name there" help={parent && name.trim() ? `It will be ${target}` : ''}>
                <Txt value={name} onChange={setName} />
              </F>
              <F label="Size" help="What this dataset uses on the sending server">
                <input type="text" value={size != null ? bytes(size) : 'Unknown'} disabled />
              </F>
            </div>
            <Chk checked={recursive} onChange={setRecursive} label="Include the datasets inside it" help="Copies every child dataset too, keeping the same layout." />
            {backup && follow ? (
              <div className="banner" style={{ marginTop: 10 }}><b>{dataset.id}</b> already has a snapshot schedule ({followWords}). The backup follows it: every snapshot it takes is sent to the copy, and old versions leave the copy when they leave the original. Change the times under Data protection.</div>
            ) : backup ? (
              <div className="wiz-grid" style={{ marginTop: 6 }}>
                <F label="How often">
                  <Sel value={every} onChange={setEvery} options={[['hour', 'Every hour'], ['day', 'Every day'], ['week', 'Every week']]} />
                </F>
                {every === 'hour' ? <F label="When"><input type="text" value="On the hour" disabled /></F> : (
                  <F label={every === 'week' ? 'Day and time' : 'At'}>
                    <div style={{ display: 'flex', gap: 8 }}>
                      {every === 'week' && <Sel value={weekday} onChange={setWeekday} options={['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, k) => [String(k), d])} />}
                      <Sel value={hour} onChange={setHour} options={Array.from({ length: 24 }, (_, k) => [String(k), `${k % 12 === 0 ? 12 : k % 12}:00 ${k < 12 ? 'AM' : 'PM'}`])} />
                    </div>
                  </F>
                )}
                <F label="Keep old versions for" help="Each backup is a snapshot you can go back to. Older ones are removed automatically.">
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input type="number" min="1" max="999" value={keepValue} onChange={(e) => setKeepValue(e.target.value)} style={{ width: 90 }} />
                    <Sel value={keepUnit} onChange={setKeepUnit} options={[['DAY', 'days'], ['WEEK', 'weeks'], ['MONTH', 'months'], ['YEAR', 'years']]} />
                  </div>
                </F>
              </div>
            ) : (
                          <Chk checked={readonly} onChange={setReadonly} label="Make the copy read-only" help="Best when the copy is a backup you do not want changed by accident. You can switch it back later." />
            )}
            {!same && (
              <div className="wiz-grid" style={{ marginTop: 6 }}>
                <F label="Who opens the connection" help={`Pull is the safer choice for backups: ${from.name} then holds no login to ${dest ? dest.name : 'the other server'}, so ransomware or an intruder on ${from.name} cannot reach the copies and delete them. It needs ${dest ? dest.name : 'the other server'} to be able to reach ${from.name} over SSH.`}>
                  <Sel value={direction} onChange={setDirection} options={[['auto', 'Automatic: whichever server can reach the other'], ['pull', `${dest ? dest.name : 'The other server'} fetches (pull), safest for backups`], ['push', `${from.name} sends (push)`]]} />
                </F>
              </div>
            )}
            {move && (
              <div className="danger-note" style={{ marginTop: 12 }}>
                <p style={{ margin: '0 0 8px' }}>Moving deletes <b>{dataset.id}</b>{recursive ? ', everything inside it' : ''} and its snapshots from {from.name} once the copy has been checked{same ? '' : ` on ${dest ? dest.name : 'the other server'}`}. Shares and schedules that point at it on {from.name} will stop working.</p>
                <label className="small">Type <b>{dataset.id}</b> to confirm</label>
                <input type="text" value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} style={{ width: '100%', marginTop: 4 }} />
              </div>
            )}
            {samePool && <div className="banner warn" style={{ marginTop: 12 }}>This {backup ? 'backup' : 'copy'} would sit on the same pool, <b>{pool}</b>. It lets you get back files that were deleted or changed by mistake, but if that pool's disks fail, both are lost. {parents && parents.some((d) => d.id.split('/')[0] !== pool) ? 'Choose another pool for a real backup.' : 'For a real backup you need a second pool or a second server.'}</div>}
            {tight && <div className="banner bad" style={{ marginTop: 12 }}>This is {bytes(size)} and there are only {bytes(free)} free in {parent}. It will probably not fit.</div>}
            {error && <div className="banner bad" style={{ marginTop: 12 }}>{error}</div>}
            <div className="setup-steps" style={{ marginTop: 14 }}>
              <div className="panel-title">What Tandem will do</div>
              <ol>
                {backup && follow ? <li>Use the snapshot schedule <b>{dataset.id}</b> already has on {from.name}. No second one is added.</li> : backup ? <li>Set up a snapshot schedule for <b>{dataset.id}</b> on {from.name}, {every === 'hour' ? 'every hour' : every === 'week' ? 'once a week' : 'once a day'}.</li> : <li>Take a snapshot of <b>{dataset.id}</b> on {from.name}, so the copy is of one exact moment.</li>}
                {!same && <li>{direction === 'pull' ? <>Let {dest ? dest.name : 'the other server'} log in to {from.name} over SSH.</> : direction === 'push' ? <>Let {from.name} log in to {dest ? dest.name : 'the other server'} over SSH.</> : <>Let one server log in to the other over SSH: {from.name} to {dest ? dest.name : 'the other server'} if it can, otherwise the other way round. You are told which at the end.</>} The first time, this saves a key named <b>tandem</b> and switches on the SSH service if it is off.</li>}
                {backup ? <li>{!same && direction === 'pull' ? <>Create a replication task on {dest ? dest.name : 'the other server'} that fetches each new snapshot from {from.name}</> : !same && direction === 'auto' ? <>Create a replication task that copies each new snapshot to {dest ? dest.name : 'the other server'} (sent by {from.name}, or fetched by {dest ? dest.name : 'the other server'})</> : <>Create a replication task that sends each new snapshot to {same ? <b>{target}</b> : dest ? dest.name : 'the other server'}</>}, and run the first backup now. The copy there is read-only, so it cannot be changed by accident.</li> : <li>Send the snapshot with TrueNAS replication. Permissions and settings come along; shares and schedules do not.</li>}
                {backup && <li>Both are ordinary TrueNAS tasks. You will find them under Data protection, where you can run, pause or remove them.</li>}
                {move && <li>Check that every part arrived on {dest.name}, then delete the original from {from.name}. If the check fails, nothing is deleted.</li>}
              </ol>
            </div>
          </>
        ) : phase === 'running' ? (
          <>
            <p>{backup ? 'The schedule is saved. Running the first backup to' : 'Copying to'} <b>{target}</b> on {dest.name}. {backup ? 'You can close this window; it carries on.' : move ? 'Keep this window open: the original is only removed once the copy has been checked. If you close it, the copy still finishes and the original stays.' : `You can close this window; the copy carries on, and shows under System, Recent jobs on ${run.runOn === from.id ? from.name : dest.name}.`}</p>
            <Meter progress label={(job && job.progress && job.progress.description) || 'Starting'} value={pct} text={`${Math.round(pct)}%`} />
          </>
        ) : phase === 'removing' ? (
          <p>The copy has arrived. Checking it on {dest.name}, then removing the original from {from.name}…</p>
        ) : phase === 'done' && backup ? (
          <>
            {run && <ModeNote run={run} from={from.name} to={dest ? dest.name : ''} />}
            <div className="banner good"><strong>Backed up.</strong> {dataset.id} now has a copy on {dest.name} as <b>{target}</b>, and it will be refreshed {run && run.reused && follow ? cronWords(follow.schedule) : every === 'hour' ? 'every hour' : every === 'week' ? 'every week' : 'every day'}.</div>
            <p className="muted">{run && run.reused ? 'It follows the snapshot schedule the dataset already had. The replication task is listed under Data protection.' : `The schedule and the replication task are listed under Data protection. Old versions are kept for ${keepValue} ${keepUnit.toLowerCase()}${Number(keepValue) === 1 ? '' : 's'}.`}</p>
          </>
        ) : phase === 'done' && move ? (
          <div className="banner good"><strong>Moved.</strong> {dataset.id} now lives on {dest.name} as <b>{target}</b> and has been removed from {from.name}.</div>
        ) : phase === 'done' ? (
          <>
            {run && <ModeNote run={run} from={from.name} to={dest ? dest.name : ''} />}
            <div className="banner good"><strong>Copied.</strong> {dataset.id} is now also on {dest.name} as <b>{target}</b>.</div>
            <p className="muted">The original on {from.name} is untouched.</p>
          </>
        ) : phase === 'kept' ? (
          <>
            <div className="banner bad"><strong>Copied, but the original was not deleted.</strong> {error}</div>
            <p className="muted">{dataset.id} is still on {from.name}. Look at {target} on {dest.name}. Once you are satisfied, delete the original from the Datasets page.</p>
          </>
        ) : (
          <>
            <div className="banner bad"><strong>{backup ? 'The schedule is saved, but the first backup did not finish.' : 'The copy did not finish.'}</strong> {error}</div>
            <p className="muted">Nothing was removed from {from.name}. Whatever arrived on {dest.name} before it stopped is still there as {target}.</p>
          </>
        )}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(phase === 'done' || phase === 'kept')}>{phase === 'form' || phase === 'starting' ? 'Cancel' : 'Close'}</button>
        {(phase === 'form' || phase === 'starting') && <button type="button" className="btn primary" disabled={phase === 'starting' || !parent || !name.trim() || (move && typed.trim() !== dataset.id)} onClick={start}>{phase === 'starting' ? 'Connecting the servers…' : backup ? 'Set up the backup' : move ? 'Start moving' : 'Start copying'}</button>}
        {phase === 'failed' && <button type="button" className="btn primary" onClick={() => setPhase('form')}>Back</button>}
      </div>
    </>
  );
}

// Move a virtual machine or container to another Proxmox node: another node of
// the same cluster, or another Proxmox server altogether.
export function MigrateGuest({ guest, from, servers, close }) {
  const isVm = guest.type === 'qemu';
  const running = guest.status === 'running';
  const name = guest.name || `ID ${guest.vmid}`;
  const [places, setPlaces] = useState(null); // [{ key, label, server, node, remote }]
  const [place, setPlace] = useState('');
  const [info, setInfo] = useState(null); // { storages, bridges, vmid }
  const [storage, setStorage] = useState('');
  const [bridge, setBridge] = useState('');
  const [vmid, setVmid] = useState(String(guest.vmid));
  const [live, setLive] = useState(running);
  const [keep, setKeep] = useState(false);
  const [phase, setPhase] = useState('form'); // form | starting | running | done | failed
  const [task, setTask] = useState(null);
  const [lines, setLines] = useState([]);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  // Everywhere it could go: the other nodes of this cluster, then every other Proxmox server.
  useEffect(() => {
    (async () => {
      const out = [];
      try {
        const mine = await pveOf(from.id).get('/nodes');
        mine.filter((n) => n.node !== guest.node && n.status === 'online').forEach((n) => out.push({ key: `n:${n.node}`, label: `${n.node} (same cluster)`, server: from, node: n.node, remote: false }));
      } catch {}
      for (const s of servers.filter((x) => x.id !== from.id && !x.problem)) {
        try {
          const nodes = await pveOf(s.id).get('/nodes');
          nodes.filter((n) => n.status === 'online').forEach((n) => out.push({ key: `s:${s.id}:${n.node}`, label: nodes.length > 1 ? `${s.name} · ${n.node}` : s.name, server: s, node: n.node, remote: true }));
        } catch {}
      }
      if (!alive.current) return;
      setPlaces(out);
      // With one possible destination it is chosen; with several, the person must pick.
      setPlace(out.length === 1 ? out[0].key : '');
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const dest = places && places.find((p) => p.key === place);

  // Disks cannot go between ZFS and other kinds of storage (Proxmox has no way to convert
  // them on the way), with one exception: a virtual machine that keeps running while it
  // moves, whose disks are mirrored instead of copied. So find out what they are on now.
  const [onZfs, setOnZfs] = useState(null);
  useEffect(() => {
    (async () => {
      try {
        const api = pveOf(from.id);
        const [cfg, stores] = await Promise.all([api.get(`/nodes/${guest.node}/${guest.type}/${guest.vmid}/config`), api.get(`/nodes/${guest.node}/storage`)]);
        const used = Object.entries(cfg).filter(([k, v]) => (isVm ? /^(scsi|virtio|sata|ide|efidisk|tpmstate)\d+$/.test(k) && !/media=cdrom/.test(String(v)) && String(v).includes(':') : /^(rootfs|mp\d+)$/.test(k))).map(([, v]) => String(v).split(':')[0]);
        const kinds = used.map((n) => (stores.find((x) => x.storage === n) || {}).type);
        if (alive.current) setOnZfs(kinds.some((t) => t === 'zfspool'));
      } catch {}
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const converts = isVm && running && live; // mirrored while running, so any storage will do
  // Tested on a real cluster. A stopped virtual machine, and a container changing server,
  // can only go ZFS to ZFS or non-ZFS to non-ZFS. A container moving inside one cluster can
  // leave ZFS for another kind, but cannot arrive on ZFS from another kind.
  const rule = isVm ? (converts ? 'any' : 'same') : dest && dest.remote ? 'same' : 'into-zfs';
  const fits = (st) => !dest || onZfs == null || rule === 'any' || (rule === 'same' ? (st.type === 'zfspool') === onZfs : onZfs || st.type !== 'zfspool');

  useEffect(() => {
    if (!dest) return;
    setInfo(null);
    (async () => {
      const api = pveOf(dest.server.id);
      try {
        const [stores, nets, res] = await Promise.all([
          api.get(`/nodes/${dest.node}/storage`, { content: isVm ? 'images' : 'rootdir', enabled: 1 }),
          api.get(`/nodes/${dest.node}/network`, { type: 'any_bridge' }).catch(() => []),
          dest.remote ? api.get('/cluster/resources', { type: 'vm' }) : Promise.resolve([]),
        ]);
        if (!alive.current) return;
        const taken = new Set(res.map((r) => String(r.vmid)));
        let id = String(guest.vmid);
        if (dest.remote && taken.has(id)) id = String(await api.get('/cluster/nextid'));
        setInfo({ stores: stores.filter((x) => x.active !== 0), bridges: nets.map((b) => b.iface), taken });
        setStorage('');
        setBridge((x) => (nets.some((y) => y.iface === x) ? x : nets[0] ? nets[0].iface : ''));
        setVmid(id);
      } catch (e) {
        if (alive.current) setError(e.message);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place]);

  const usable = info ? info.stores.filter(fits) : [];
  useEffect(() => { if (info && !usable.some((x) => x.storage === storage)) setStorage(usable[0] ? usable[0].storage : ''); }, [info, onZfs, converts]);
  const clash = dest && dest.remote && info && info.taken.has(vmid.trim());
  const start = async () => {
    setPhase('starting');
    setError('');
    try {
      const r = await transferAction('guest', dest.remote
        ? { from: from.id, to: dest.server.id, node: guest.node, kind: guest.type, vmid: guest.vmid, targetNode: dest.node, targetStorage: storage, targetBridge: bridge, targetVmid: vmid.trim(), live: running && live, keep }
        : { from: from.id, node: guest.node, kind: guest.type, vmid: guest.vmid, targetNode: dest.node, targetStorage: storage || undefined, live: running && (isVm ? live : true) });
      if (!alive.current) return;
      setTask(r);
      setPhase(r.done ? 'done' : 'running');
    } catch (e) {
      if (!alive.current) return;
      setError(e.message);
      setPhase('form');
    }
  };

  // Follow the migration task on the sending server.
  useEffect(() => {
    if (phase !== 'running' || !task || !task.upid) return undefined;
    let stop = false;
    const api = pveOf(task.server);
    const tick = async () => {
      try {
        const [st, log] = await Promise.all([api.get(`/nodes/${task.node}/tasks/${encodeURIComponent(task.upid)}/status`), api.get(`/nodes/${task.node}/tasks/${encodeURIComponent(task.upid)}/log`, { limit: 2000 }).catch(() => [])]);
        if (stop || !alive.current) return;
        setLines(log.map((l) => l.t).filter(Boolean).slice(-8));
        if (st.status === 'stopped') {
          if (st.exitstatus === 'OK') return setPhase('done');
          setError(st.exitstatus || 'Proxmox stopped the migration.');
          return setPhase('failed');
        }
      } catch {}
      if (!stop) setTimeout(tick, 2000);
    };
    tick();
    return () => { stop = true; };
  }, [phase, task]);

  const kindWord = isVm ? 'virtual machine' : 'container';
  return (
    <>
      <div className="dlg-body">
        <h2>Move {name} to another Proxmox node</h2>
        {phase === 'form' || phase === 'starting' ? (
          places && places.length === 0 ? (
            <div className="empty"><strong>Nowhere to move it to</strong>Add another Proxmox server under Servers, or another node to this cluster.</div>
          ) : (
            <>
              <p className="muted" style={{ marginTop: 0 }}>Proxmox copies this {kindWord} and its disks to the other node and starts using it there.{dest && dest.remote ? ' Between two separate servers Proxmox still calls this experimental, so check the result before relying on it.' : ''}</p>
              <div className="wiz-grid">
                <F label="Move to">
                  {places ? <Sel value={place} onChange={setPlace} options={[...(place ? [] : [['', 'Choose where it goes…']]), ...places.map((p) => [p.key, p.label])]} /> : <select disabled><option>Looking…</option></select>}
                </F>
                {dest && <F label="Put its disks on" help={dest && !dest.remote ? 'Leave as it is to keep the same storage name' : ''}>
                  {info ? <Sel value={storage} onChange={setStorage} options={usable.map((x) => [x.storage, `${x.storage}${x.avail != null ? ` (${bytes(x.avail)} free)` : ''}`])} /> : <select disabled><option>Loading…</option></select>}
                </F>}
                {dest && dest.remote && (
                  <>
                    <F label="Connect its network to" help="The network (bridge) on the other server">
                      {info ? <Sel value={bridge} onChange={setBridge} options={info.bridges.map((b) => [b, b])} /> : <select disabled><option>Loading…</option></select>}
                    </F>
                    <F label="ID on the other server" help={clash ? 'That ID is already used there' : 'Usually the same ID'}>
                      <Txt value={vmid} onChange={setVmid} />
                    </F>
                  </>
                )}
              </div>
              {info && usable.length < info.stores.length && (
                <div className="banner" style={{ marginTop: 12 }}>
                  {usable.length === 0 ? <strong>None of the storage there can take this {kindWord} as it is. </strong> : null}
                  Its disks are on {onZfs ? 'ZFS' : 'non-ZFS'} storage here, and Proxmox cannot copy them to {onZfs ? 'another kind' : 'ZFS'}, so {onZfs ? 'only ZFS storage is offered' : 'ZFS storage is not offered'}.
                  {isVm
                    ? running ? ' Tick "Keep it running while it moves" and any storage can be used.' : ' A virtual machine that is running can go to any storage: start it first, then move it.'
                    : usable.length === 0 ? ` To get around it, first move its disk here to ${onZfs ? 'a folder (directory) storage' : 'ZFS storage'} with Hardware, Move, then try again.` : ''}
                </div>
              )}
              {running && isVm && <Chk checked={live} onChange={setLive} label="Keep it running while it moves" help="A live migration: the machine carries on working and switches over at the end. Untick to have Proxmox refuse unless it is shut down first." />}
              {running && !isVm && <div className="banner" style={{ marginTop: 12 }}>A running container cannot move live. It is shut down, moved, and started again on the other node, so expect a short interruption.</div>}
              {dest && dest.remote && <Chk checked={keep} onChange={setKeep} label="Keep a copy on this server" help="Leaves the original here, stopped, instead of removing it once the move has succeeded." />}
              {error && <div className="banner bad" style={{ marginTop: 12 }}>{error}</div>}
            </>
          )
        ) : phase === 'running' ? (
          <>
            <p>Moving {name} to {dest.label}. You can close this window; Proxmox carries on, and the task shows under Activity.</p>
            <pre className="task-tail">{lines.length ? lines.join('\n') : 'Starting…'}</pre>
          </>
        ) : phase === 'done' ? (
          <div className="banner good"><strong>Moved.</strong> {name} is now on {dest.label}{keep ? ', and a stopped copy stays here' : ''}.</div>
        ) : (
          <>
            <div className="banner bad"><strong>The move did not finish.</strong> {error}</div>
            <pre className="task-tail">{lines.join('\n')}</pre>
            <p className="muted">{name} is still on this server. Proxmox may have left it locked: if so, wait a moment and check Activity.</p>
          </>
        )}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(phase === 'done')}>{phase === 'form' || phase === 'starting' ? 'Cancel' : 'Close'}</button>
        {(phase === 'form' || phase === 'starting') && places && places.length > 0 && <button type="button" className="btn primary" disabled={phase === 'starting' || !dest || !info || !storage || (dest.remote && (!bridge || !/^\d+$/.test(vmid.trim()) || clash))} onClick={start}>{phase === 'starting' ? 'Starting…' : 'Move it'}</button>}
        {phase === 'failed' && <button type="button" className="btn primary" onClick={() => setPhase('form')}>Back</button>}
      </div>
    </>
  );
}

// Copy an ordinary folder to another TrueNAS (rsync between the two servers).
export function CopyFolder({ path, from, others, close }) {
  const leaf = path.replace(/\/+$/, '').split('/').pop();
  // every other TrueNAS, and this one too (for a copy on another pool)
  const places = [...others, from];
  const [to, setTo] = useState(places[0].id);
  const same = to === from.id;
  const pool = dataset.id.split('/')[0];
  const [parents, setParents] = useState(null);
  const [parent, setParent] = useState('');
  const [name, setName] = useState(leaf);
  const [phase, setPhase] = useState('form');
  const [run, setRun] = useState(null);
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const dest = places.find((x) => x.id === to);
  useEffect(() => {
    setParents(null);
    tnOf(to)('pool.dataset.query', [], { extra: { flat: true, properties: ['available', 'mountpoint'] } }).then(
      (list) => {
        if (!alive.current) return;
        const ok = list.filter((d) => d.type === 'FILESYSTEM' && !/(^|\/)\.|(^|\/)ix-/.test(d.id) && d.mountpoint).sort((a, b) => a.id.localeCompare(b.id));
        setParents(ok);
        setParent((p) => (ok.some((d) => d.id === p) ? p : ok[0] ? ok[0].id : ''));
      },
      (e) => alive.current && (setParents([]), setError(e.message))
    );
  }, [to]);
  const room = parents && parents.find((d) => d.id === parent);
  const target = room ? `${room.mountpoint}/${name.trim()}` : '';
  const start = async () => {
    setPhase('starting');
    setError('');
    try {
      const r = await transferAction('folder', { from: from.id, to, path, target });
      if (!alive.current) return;
      setRun(r);
      setPhase(r.done ? 'done' : 'running');
    } catch (e) {
      if (alive.current) { setError(e.message); setPhase('form'); }
    }
  };
  useEffect(() => {
    if (phase !== 'running' || !run || run.job == null) return undefined;
    let stop = false;
    const finish = () => run.task != null && tnOf(run.runOn)('rsynctask.delete', run.task).catch(() => {});
    const tick = async () => {
      try {
        const j = (await tnOf(run.runOn)('core.get_jobs', [['id', '=', run.job]]))[0];
        if (stop || !alive.current) return;
        setJob(j || null);
        if (j && j.state === 'SUCCESS') { finish(); return setPhase('done'); }
        if (j && (j.state === 'FAILED' || j.state === 'ABORTED')) { finish(); setError(String(j.error || 'TrueNAS stopped the copy.')); return setPhase('failed'); }
      } catch {}
      if (!stop) setTimeout(tick, 2000);
    };
    tick();
    return () => { stop = true; };
  }, [phase, run]);
  const pct = job && job.progress ? job.progress.percent || 0 : 0;
  return (
    <>
      <div className="dlg-body">
        <h2>Copy {path.replace(/^\/mnt\//, '')} to another server</h2>
        {phase === 'form' || phase === 'starting' ? (
          <>
            <p className="muted" style={{ marginTop: 0 }}>Copies this folder and everything in it. The two servers send the files directly to each other; the original stays where it is.</p>
            <div className="wiz-grid">
              <F label="Copy to"><Sel value={to} onChange={setTo} options={[[from.id, `Another pool on ${from.name} (same server)`], ...others.map((x) => [x.id, x.name])]} /></F>
              <F label="Put it inside" help={room && room.available ? `${bytes(room.available.parsed)} free there` : 'A dataset on that server'}>
                {parents ? <Sel value={parent} onChange={setParent} options={parents.map((d) => [d.id, d.id])} /> : <select disabled><option>Loading…</option></select>}
              </F>
              <F label="Folder name there" wide help={target ? `It will be ${target}. Files already there with the same names are overwritten; nothing else is removed.` : ''}>
                <Txt value={name} onChange={setName} />
              </F>
            </div>
            {error && <div className="banner bad" style={{ marginTop: 12 }}>{error}</div>}
            <p className="muted small" style={{ marginTop: 12 }}>For a whole dataset, use Copy to another server on the Datasets page instead: it is faster and keeps snapshots and settings. The first time, this saves a key named tandem on each server so they can reach each other over SSH.</p>
          </>
        ) : phase === 'running' ? (
          <>
            <p>Copying to <b>{target}</b> on {dest.name}. Keep this window open until it finishes.</p>
            <Meter progress label={(job && job.progress && job.progress.description) || 'Copying'} value={pct} text={pct ? `${Math.round(pct)}%` : ''} />
          </>
        ) : phase === 'done' ? (
          <>
            <div className="banner good"><strong>Copied.</strong> The folder is now also on {dest.name} at <b>{target}</b>.</div>
            {run && run.ownedBy && <p className="muted">On {dest.name} the copied files belong to the user <b>{run.ownedBy}</b>, because that is the user the two servers connect as. Change the owner there if you need the original owners back.</p>}
          </>
        ) : (
          <div className="banner bad"><strong>The copy did not finish.</strong> {error}</div>
        )}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(phase === 'done')}>{phase === 'form' || phase === 'starting' ? 'Cancel' : 'Close'}</button>
        {(phase === 'form' || phase === 'starting') && <button type="button" className="btn primary" disabled={phase === 'starting' || !target || !name.trim()} onClick={start}>{phase === 'starting' ? 'Connecting the servers…' : 'Start copying'}</button>}
        {phase === 'failed' && <button type="button" className="btn primary" onClick={() => setPhase('form')}>Back</button>}
      </div>
    </>
  );
}
