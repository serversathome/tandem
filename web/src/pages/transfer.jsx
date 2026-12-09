import React, { useEffect, useRef, useState } from 'react';
import { tnOf, transferAction } from '../api.js';
import { bytes } from '../format.js';
import { Meter } from '../ui.jsx';
import { Chk, F, Sel, Txt } from './VmWizard.jsx';

// Copy (or move) a dataset from one TrueNAS to another.
// The servers do the copying between themselves with TrueNAS replication;
// this dialog starts it, follows its progress, and offers to remove the
// original afterwards.
// move: after the copy is verified on the other server, the original is deleted.
// backup: instead of a one-off copy, keep it backed up there on a schedule.
// datasets: when no dataset was chosen beforehand, the ones to choose from.
export function CopyDataset({ dataset: given, datasets, from, others, close, move = false, backup = false }) {
  const [dataset, setDataset] = useState(given || datasets[0]);
  const leaf = dataset.id.split('/').pop();
  const [every, setEvery] = useState('day');
  const [hour, setHour] = useState('2');
  const [weekday, setWeekday] = useState('0');
  const [keepValue, setKeepValue] = useState('2');
  const [keepUnit, setKeepUnit] = useState('WEEK');
  const [to, setTo] = useState(others[0].id);
  const [parents, setParents] = useState(null);
  const [parent, setParent] = useState('');
  const [name, setName] = useState(leaf);
  useEffect(() => { setName(dataset.id.split('/').pop()); }, [dataset.id]);
  const [recursive, setRecursive] = useState(true);
  const [readonly, setReadonly] = useState(false);
  const [phase, setPhase] = useState('form'); // form | starting | running | removing | done | failed | kept
  const [run, setRun] = useState(null);
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const dest = others.find((x) => x.id === to);

  // Where it can go on the other server: any pool or ordinary dataset.
  useEffect(() => {
    setParents(null);
    tnOf(to)('pool.dataset.query', [], { extra: { flat: true, properties: ['available'] } }).then(
      (list) => {
        if (!alive.current) return;
        const ok = list.filter((d) => d.type === 'FILESYSTEM' && !/(^|\/)\.|(^|\/)ix-/.test(d.id)).sort((a, b) => a.id.localeCompare(b.id));
        setParents(ok);
        setParent((p) => (ok.some((d) => d.id === p) ? p : ok[0] ? ok[0].id : ''));
      },
      (e) => alive.current && (setParents([]), setError(e.message))
    );
  }, [to]);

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
        ? await transferAction('backup', { from: from.id, to, dataset: dataset.id, target, recursive, every, hour, weekday, keepValue, keepUnit })
        : await transferAction('dataset', { from: from.id, to, dataset: dataset.id, target, recursive, readonly });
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
        <h2>{backup ? 'Back up' : move ? 'Move' : 'Copy'} {dataset.id} to another server</h2>
        {phase === 'form' || phase === 'starting' ? (
          <>
            <p className="muted" style={{ marginTop: 0 }}>{backup ? `Keeps a copy on another TrueNAS and refreshes it by itself. If ${from.name} is lost, the copy is still there.` : `The two servers send the data directly to each other, so it is as fast as your network allows. ${move ? `Once the copy is confirmed on the other server, the original is deleted from ${from.name}.` : `${from.name} keeps its copy.`}`}</p>
            <div className="wiz-grid">
              {!given && (
                <F label="What to back up" wide help="Pick a dataset. Everything inside it can come along.">
                  <Sel value={dataset.id} onChange={(id) => setDataset(datasets.find((d) => d.id === id))} options={datasets.map((d) => [d.id, d.id])} />
                </F>
              )}
              <F label={backup ? 'Back up to' : move ? 'Move to' : 'Copy to'}>
                <Sel value={to} onChange={setTo} options={others.map((x) => [x.id, x.name])} />
              </F>
              <F label="Put it inside" help={free != null ? `${bytes(free)} free there` : 'A pool or dataset on that server'}>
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
            {backup ? (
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
            {move && (
              <div className="danger-note" style={{ marginTop: 12 }}>
                <p style={{ margin: '0 0 8px' }}>Moving deletes <b>{dataset.id}</b>{recursive ? ', everything inside it' : ''} and its snapshots from {from.name} once the copy has been checked on {dest ? dest.name : 'the other server'}. Shares and schedules that point at it on {from.name} will stop working.</p>
                <label className="small">Type <b>{dataset.id}</b> to confirm</label>
                <input type="text" value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} style={{ width: '100%', marginTop: 4 }} />
              </div>
            )}
            {tight && <div className="banner bad" style={{ marginTop: 12 }}>This is {bytes(size)} and there are only {bytes(free)} free in {parent}. It will probably not fit.</div>}
            {error && <div className="banner bad" style={{ marginTop: 12 }}>{error}</div>}
            <div className="setup-steps" style={{ marginTop: 14 }}>
              <div className="panel-title">What Tandem will do</div>
              <ol>
                {backup ? <li>Set up a snapshot schedule for <b>{dataset.id}</b> on {from.name}, {every === 'hour' ? 'every hour' : every === 'week' ? 'once a week' : 'once a day'}.</li> : <li>Take a snapshot of <b>{dataset.id}</b> on {from.name}, so the copy is of one exact moment.</li>}
                <li>Let the two servers trust each other over SSH. The first time, this saves a key named <b>tandem</b> on each side and switches on the SSH service if it is off.</li>
                {backup ? <li>Create a replication task that sends each new snapshot to {dest ? dest.name : 'the other server'}, and run the first backup now. The copy there is read-only, so it cannot be changed by accident.</li> : <li>Send the snapshot with TrueNAS replication. Permissions and settings come along; shares and schedules do not.</li>}
                {backup && <li>Both are ordinary TrueNAS tasks. You will find them under Data protection, where you can run, pause or remove them.</li>}
                {move && <li>Check that every part arrived on {dest.name}, then delete the original from {from.name}. If the check fails, nothing is deleted.</li>}
              </ol>
            </div>
          </>
        ) : phase === 'running' ? (
          <>
            <p>{backup ? 'The schedule is saved. Running the first backup to' : 'Copying to'} <b>{target}</b> on {dest.name}. {backup ? 'You can close this window; it carries on.' : move ? 'Keep this window open: the original is only removed once the copy has been checked. If you close it, the copy still finishes and the original stays.' : `You can close this window; the copy carries on, and shows under System, Recent jobs on ${run.runOn === from.id ? from.name : dest.name}.`}</p>
            <Meter label={(job && job.progress && job.progress.description) || 'Starting'} value={pct} text={`${Math.round(pct)}%`} />
          </>
        ) : phase === 'removing' ? (
          <p>The copy has arrived. Checking it on {dest.name}, then removing the original from {from.name}…</p>
        ) : phase === 'done' && backup ? (
          <>
            <div className="banner good"><strong>Backed up.</strong> {dataset.id} now has a copy on {dest.name} as <b>{target}</b>, and it will be refreshed {every === 'hour' ? 'every hour' : every === 'week' ? 'every week' : 'every day'}.</div>
            <p className="muted">The schedule and the replication task are listed under Data protection. Old versions are kept for {keepValue} {keepUnit.toLowerCase()}{Number(keepValue) === 1 ? '' : 's'}.</p>
          </>
        ) : phase === 'done' && move ? (
          <div className="banner good"><strong>Moved.</strong> {dataset.id} now lives on {dest.name} as <b>{target}</b> and has been removed from {from.name}.</div>
        ) : phase === 'done' ? (
          <>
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
