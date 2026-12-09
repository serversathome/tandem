import React, { useEffect, useRef, useState } from 'react';
import { tnOf, transferAction } from '../api.js';
import { bytes } from '../format.js';
import { Meter, useUI } from '../ui.jsx';
import { Chk, F, Sel, Txt } from './VmWizard.jsx';

// Copy (or move) a dataset from one TrueNAS to another.
// The servers do the copying between themselves with TrueNAS replication;
// this dialog starts it, follows its progress, and offers to remove the
// original afterwards.
// move: after the copy is verified on the other server, the original is deleted.
export function CopyDataset({ dataset, from, others, close, move = false }) {
  const ui = useUI();
  const leaf = dataset.id.split('/').pop();
  const [to, setTo] = useState(others[0].id);
  const [parents, setParents] = useState(null);
  const [parent, setParent] = useState('');
  const [name, setName] = useState(leaf);
  const [recursive, setRecursive] = useState(true);
  const [readonly, setReadonly] = useState(false);
  const [phase, setPhase] = useState('form'); // form | starting | running | removing | done | failed | kept
  const [run, setRun] = useState(null);
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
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
    if (move) {
      const ok = await ui.confirm({
        title: `Move ${dataset.id} to ${dest.name}?`,
        body: `Tandem copies it to ${target} on ${dest.name}, checks that the copy arrived, and then deletes ${dataset.id}${recursive ? ', everything inside it' : ''} and its snapshots from ${from.name}. Shares and schedules that point at it on ${from.name} will stop working.`,
        typed: dataset.id,
        action: 'Move it',
        danger: true,
      });
      if (!ok) return;
    }
    setPhase('starting');
    setError('');
    try {
      const r = await transferAction('dataset', { from: from.id, to, dataset: dataset.id, target, recursive, readonly });
      if (!alive.current) return;
      setRun(r);
      setPhase(r.done ? (move && !r.demo ? 'removing' : 'done') : 'running');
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

  const removeOriginal = async () => {
    const ok = await ui.confirm({
      title: `Delete ${dataset.id} from ${from.name}?`,
      body: `The copy on ${dest.name} stays. This removes the original${recursive ? ', everything inside it' : ''} and all of its snapshots from ${from.name}. It cannot be undone.`,
      typed: dataset.id,
      action: 'Delete the original',
      danger: true,
    });
    if (!ok) return;
    if (await ui.act(() => tnOf(from.id)('pool.dataset.delete', dataset.id, { recursive: true }), `${dataset.id} deleted from ${from.name}`)) close(true);
  };

  const pct = job && job.progress ? job.progress.percent || 0 : 0;
  return (
    <>
      <div className="dlg-body">
        <h2>{move ? 'Move' : 'Copy'} {dataset.id} to another server</h2>
        {phase === 'form' || phase === 'starting' ? (
          <>
            <p className="muted" style={{ marginTop: 0 }}>The two servers send the data directly to each other, so it is as fast as your network allows. {move ? `Once the copy is confirmed on the other server, the original is deleted from ${from.name}.` : `${from.name} keeps its copy.`}</p>
            <div className="wiz-grid">
              <F label={move ? 'Move to' : 'Copy to'}>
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
            <Chk checked={readonly} onChange={setReadonly} label="Make the copy read-only" help="Best when the copy is a backup you do not want changed by accident. You can switch it back later." />
            {tight && <div className="banner bad" style={{ marginTop: 12 }}>This is {bytes(size)} and there are only {bytes(free)} free in {parent}. It will probably not fit.</div>}
            {error && <div className="banner bad" style={{ marginTop: 12 }}>{error}</div>}
            <div className="setup-steps" style={{ marginTop: 14 }}>
              <div className="panel-title">What Tandem will do</div>
              <ol>
                <li>Take a snapshot of <b>{dataset.id}</b> on {from.name}, so the copy is of one exact moment.</li>
                <li>Let the two servers trust each other over SSH. The first time, this saves a key named <b>tandem</b> on each side and switches on the SSH service if it is off.</li>
                <li>Send the snapshot with TrueNAS replication. Permissions and settings come along; shares and schedules do not.</li>
                {move && <li>Check that every part arrived on {dest.name}, then delete the original from {from.name}. If the check fails, nothing is deleted.</li>}
              </ol>
            </div>
          </>
        ) : phase === 'running' ? (
          <>
            <p>Copying to <b>{target}</b> on {dest.name}. {move ? 'Keep this window open: the original is only removed once the copy has been checked. If you close it, the copy still finishes and the original stays.' : `You can close this window; the copy carries on, and shows under System, Recent jobs on ${run.runOn === from.id ? from.name : dest.name}.`}</p>
            <Meter label={(job && job.progress && job.progress.description) || 'Starting'} value={pct} text={`${Math.round(pct)}%`} />
          </>
        ) : phase === 'removing' ? (
          <p>The copy has arrived. Checking it on {dest.name}, then removing the original from {from.name}…</p>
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
            <p className="muted">{dataset.id} is still on {from.name}. Look at {target} on {dest.name}, and delete the original yourself once you are satisfied.</p>
          </>
        ) : (
          <>
            <div className="banner bad"><strong>The copy did not finish.</strong> {error}</div>
            <p className="muted">Nothing was removed from {from.name}. Whatever arrived on {dest.name} before it stopped is still there as {target}.</p>
          </>
        )}
      </div>
      <div className="dlg-foot">
        {phase === 'kept' && <button type="button" className="btn danger" onClick={removeOriginal}>Delete the original…</button>}
        <button type="button" className="btn" onClick={() => close(phase === 'done' || phase === 'kept')}>{phase === 'form' || phase === 'starting' ? 'Cancel' : 'Close'}</button>
        {(phase === 'form' || phase === 'starting') && <button type="button" className="btn primary" disabled={phase === 'starting' || !parent || !name.trim()} onClick={start}>{phase === 'starting' ? 'Connecting the servers…' : move ? 'Start moving' : 'Start copying'}</button>}
        {phase === 'failed' && <button type="button" className="btn primary" onClick={() => setPhase('form')}>Back</button>}
      </div>
    </>
  );
}
