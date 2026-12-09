import React, { useEffect, useRef, useState } from 'react';
import { tnOf, transferAction } from '../api.js';
import { bytes } from '../format.js';
import { Meter, useUI } from '../ui.jsx';
import { Chk, F, Sel, Txt } from './VmWizard.jsx';

// Copy (or move) a dataset from one TrueNAS to another.
// The servers do the copying between themselves with TrueNAS replication;
// this dialog starts it, follows its progress, and offers to remove the
// original afterwards.
export function CopyDataset({ dataset, from, others, close }) {
  const ui = useUI();
  const leaf = dataset.id.split('/').pop();
  const [to, setTo] = useState(others[0].id);
  const [parents, setParents] = useState(null);
  const [parent, setParent] = useState('');
  const [name, setName] = useState(leaf);
  const [recursive, setRecursive] = useState(true);
  const [readonly, setReadonly] = useState(false);
  const [phase, setPhase] = useState('form'); // form | starting | running | done | failed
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
    setPhase('starting');
    setError('');
    try {
      const r = await transferAction('dataset', { from: from.id, to, dataset: dataset.id, target, recursive, readonly });
      if (!alive.current) return;
      setRun(r);
      setPhase(r.done ? 'done' : 'running');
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
        if (j && j.state === 'SUCCESS') return setPhase('done');
        if (j && (j.state === 'FAILED' || j.state === 'ABORTED')) { setError(String(j.error || 'TrueNAS stopped the copy.')); return setPhase('failed'); }
      } catch {}
      if (!stop) setTimeout(tick, 2000);
    };
    tick();
    return () => { stop = true; };
  }, [phase, run]);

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
        <h2>Copy {dataset.id} to another server</h2>
        {phase === 'form' || phase === 'starting' ? (
          <>
            <p className="muted" style={{ marginTop: 0 }}>The two servers send the data directly to each other, so it is as fast as your network allows. {from.name} keeps its copy until you choose to delete it.</p>
            <div className="wiz-grid">
              <F label="Copy to">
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
              </ol>
            </div>
          </>
        ) : phase === 'running' ? (
          <>
            <p>Copying to <b>{target}</b> on {dest.name}. You can close this window; the copy carries on, and shows under System, Recent jobs on {run.runOn === from.id ? from.name : dest.name}.</p>
            <Meter label={(job && job.progress && job.progress.description) || 'Starting'} value={pct} text={`${Math.round(pct)}%`} />
          </>
        ) : phase === 'done' ? (
          <>
            <div className="banner good"><strong>Copied.</strong> {dataset.id} is now also on {dest.name} as <b>{target}</b>.</div>
            <p className="muted">The original on {from.name} is untouched. If this was a move, check the copy first, then delete the original.</p>
          </>
        ) : (
          <>
            <div className="banner bad"><strong>The copy did not finish.</strong> {error}</div>
            <p className="muted">Nothing was removed from {from.name}. Whatever arrived on {dest.name} before it stopped is still there as {target}.</p>
          </>
        )}
      </div>
      <div className="dlg-foot">
        {phase === 'done' && run && !run.demo && <button type="button" className="btn danger" onClick={removeOriginal}>Delete the original…</button>}
        <button type="button" className="btn" onClick={() => close(phase === 'done')}>{phase === 'form' || phase === 'starting' ? 'Cancel' : 'Close'}</button>
        {(phase === 'form' || phase === 'starting') && <button type="button" className="btn primary" disabled={phase === 'starting' || !parent || !name.trim()} onClick={start}>{phase === 'starting' ? 'Connecting the servers…' : 'Start copying'}</button>}
        {phase === 'failed' && <button type="button" className="btn primary" onClick={() => setPhase('form')}>Back</button>}
      </div>
    </>
  );
}
