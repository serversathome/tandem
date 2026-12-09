import React, { useEffect, useState } from 'react';
import { Tip } from '../ui.jsx';
import { Chk, F, Sel, Txt } from './VmWizard.jsx';

// a label with a "?" beside it
const L = (text, tip) => <>{text} <Tip title={text}>{tip}</Tip></>;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const HOURS = Array.from({ length: 24 }, (_, k) => [String(k), `${k % 12 === 0 ? 12 : k % 12}:00 ${k < 12 ? 'AM' : 'PM'}`]);
const lines = (s) => String(s || '').split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const cronWords = (s) => (!s ? '' : s.hour === '*' ? 'every hour' : `${/^[0-6]$/.test(String(s.dow)) ? `${WEEKDAYS[Number(s.dow)]}s` : 'every day'} at ${/^\d+$/.test(String(s.hour)) ? HOURS[Number(s.hour)][1] : s.hour}`);

// Change every setting of one replication task. Only what was actually changed is sent
// to TrueNAS, so opening a task and saving it leaves the rest exactly as it was.
export function ReplicationEditor({ task: t, tn, close }) {
  const ids = (list) => (list || []).map((p) => (p && typeof p === 'object' ? p.id : p));
  const sch0 = t.schedule || null;
  const every0 = !sch0 ? 'none' : sch0.hour === '*' ? 'hour' : /^[0-6]$/.test(String(sch0.dow)) ? 'week' : 'day';
  const [v, setV] = useState(() => ({
    name: t.name, enabled: !!t.enabled,
    sources: (t.source_datasets || []).join('\n'), target: t.target_dataset || '',
    recursive: !!t.recursive, exclude: (t.exclude || []).join('\n'),
    properties: t.properties !== false, replicate: !!t.replicate,
    direction: t.direction || 'PUSH', transport: t.transport || 'LOCAL',
    ssh: t.ssh_credentials ? String(t.ssh_credentials.id ?? t.ssh_credentials) : '', sudo: !!t.sudo,
    tasks: ids(t.periodic_snapshot_tasks),
    also: (t.also_include_naming_schema || []).join('\n'), naming: (t.naming_schema || []).join('\n'), regex: t.name_regex || '',
    auto: !!t.auto, every: every0,
    hour: sch0 && /^\d+$/.test(String(sch0.hour)) ? String(Number(sch0.hour)) : '0',
    dow: sch0 && /^[0-6]$/.test(String(sch0.dow)) ? String(sch0.dow) : '0',
    onlyMatching: !!t.only_matching_schedule,
    keep: t.retention_policy || 'NONE', keepValue: String(t.lifetime_value || 2), keepUnit: t.lifetime_unit || 'WEEK',
    readonly: t.readonly || 'SET', scratch: !!t.allow_from_scratch, hold: !!t.hold_pending_snapshots,
    compression: t.compression || '', speed: t.speed_limit ? String(Math.round(t.speed_limit / 1048576)) : '',
    retries: String(t.retries ?? 5), logging: t.logging_level || '',
    largeBlock: t.large_block !== false, compressed: t.compressed !== false, embed: !!t.embed,
  }));
  const set = (k) => (val) => setV((s) => ({ ...s, [k]: val }));
  const [snapTasks, setSnapTasks] = useState(null);
  const [creds, setCreds] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [more, setMore] = useState(false);
  useEffect(() => {
    let alive = true;
    tn('pool.snapshottask.query').then((x) => alive && setSnapTasks(x), () => alive && setSnapTasks([]));
    tn('keychaincredential.query', [['type', '=', 'SSH_CREDENTIALS']]).then((x) => alive && setCreds(x), () => alive && setCreds([]));
    return () => { alive = false; };
  }, []);

  const local = v.transport === 'LOCAL';
  const push = v.direction === 'PUSH';
  const custom = v.keep === 'CUSTOM';

  // The task as the form now describes it, in TrueNAS's own terms.
  const wanted = () => {
    const schedule = v.every === 'none' ? null : {
      ...(sch0 || { minute: '0', dom: '*', month: '*', begin: '00:00', end: '23:59' }),
      ...(v.every === 'hour' ? { hour: '*', dow: '*' } : { hour: String(v.hour), dow: v.every === 'week' ? String(v.dow) : '*' }),
    };
    return {
      name: v.name.trim(), enabled: v.enabled,
      source_datasets: lines(v.sources), target_dataset: v.target.trim(),
      recursive: v.recursive, exclude: v.recursive ? lines(v.exclude) : [],
      properties: v.properties, replicate: v.replicate,
      direction: v.direction, transport: v.transport,
      ssh_credentials: local ? null : v.ssh ? Number(v.ssh) : null, sudo: local ? false : v.sudo,
      periodic_snapshot_tasks: push ? v.tasks : [],
      also_include_naming_schema: push ? lines(v.also) : [], naming_schema: push ? [] : lines(v.naming),
      name_regex: v.regex.trim() || null,
      auto: v.auto, schedule, only_matching_schedule: v.onlyMatching,
      retention_policy: v.keep, lifetime_value: custom ? Math.max(1, Number(v.keepValue) || 1) : null, lifetime_unit: custom ? v.keepUnit : null,
      readonly: v.readonly, allow_from_scratch: v.scratch, hold_pending_snapshots: v.hold,
      compression: local ? null : v.compression || null, speed_limit: local || !v.speed ? null : Math.max(1, Number(v.speed)) * 1048576,
      retries: Math.max(1, Number(v.retries) || 1), logging_level: v.logging || null,
      large_block: v.largeBlock, compressed: v.compressed, embed: v.embed,
    };
  };
  // What it was, read the same way, so only real differences are sent.
  const was = {
    name: t.name, enabled: !!t.enabled, source_datasets: t.source_datasets || [], target_dataset: t.target_dataset,
    recursive: !!t.recursive, exclude: t.exclude || [], properties: t.properties !== false, replicate: !!t.replicate,
    direction: t.direction || 'PUSH', transport: t.transport || 'LOCAL', ssh_credentials: t.ssh_credentials ? Number(t.ssh_credentials.id ?? t.ssh_credentials) : null, sudo: !!t.sudo,
    periodic_snapshot_tasks: ids(t.periodic_snapshot_tasks), also_include_naming_schema: t.also_include_naming_schema || [], naming_schema: t.naming_schema || [],
    name_regex: t.name_regex || null, auto: !!t.auto, schedule: sch0, only_matching_schedule: !!t.only_matching_schedule,
    retention_policy: t.retention_policy || 'NONE', lifetime_value: t.lifetime_value ?? null, lifetime_unit: t.lifetime_unit ?? null,
    readonly: t.readonly || 'SET', allow_from_scratch: !!t.allow_from_scratch, hold_pending_snapshots: !!t.hold_pending_snapshots,
    compression: t.compression || null, speed_limit: t.speed_limit || null, retries: t.retries ?? 5, logging_level: t.logging_level || null,
    large_block: t.large_block !== false, compressed: t.compressed !== false, embed: !!t.embed,
  };
  const now = wanted();
  const changed = Object.fromEntries(Object.keys(now).filter((k) => !same(now[k], was[k])).map((k) => [k, now[k]]));
  const count = Object.keys(changed).length;
  const moved = 'target_dataset' in changed || 'source_datasets' in changed;

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await tn('replication.update', t.id, changed);
      close(true);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  const toggleTask = (id) => set('tasks')(v.tasks.includes(id) ? v.tasks.filter((x) => x !== id) : [...v.tasks, id]);
  return (
    <>
      <div className="dlg-body">
        <h2>Change "{t.name}"</h2>
        <p className="muted" style={{ marginTop: 0 }}>Every setting of this replication task. Only what you change is sent to TrueNAS; the rest stays exactly as it is.</p>

        <div className="panel-title">What is copied, and to where</div>
        <div className="wiz-grid">
          <F label={L('Name', "What this task is called in the lists. It does not affect what is copied.")}><Txt value={v.name} onChange={set('name')} /></F>
          <F label={L('Copy to', "The dataset the copy is written into, as pool/dataset. With one dataset to copy, this becomes the copy itself. With several, each is placed inside it.")} help="The dataset the copy lives in"><Txt value={v.target} onChange={set('target')} /></F>
          <F label={L('Datasets to copy', "The originals. Write each as pool/dataset, for example tank/photos.")} wide help="One per line"><textarea rows={Math.min(5, Math.max(2, lines(v.sources).length + 1))} value={v.sources} onChange={(e) => set('sources')(e.target.value)} /></F>
        </div>
        <Chk checked={v.recursive} onChange={set('recursive')} label={L('Include the datasets inside them', "A dataset can hold other datasets. Tick this to copy those too, so the copy has the same layout. Unticked, only the top dataset is copied.")} />
        {v.recursive && (
          <div className="wiz-grid"><F label={L('Except these', "Child datasets to skip, for example a scratch or cache dataset that is not worth a second copy.")} wide help="Datasets inside to leave out, one per line. Leave empty to copy them all."><textarea rows={2} value={v.exclude} onChange={(e) => set('exclude')(e.target.value)} /></F></div>
        )}
        {moved && <div className="banner warn" style={{ marginTop: 10 }}>You changed what is copied or where it goes. The copy made so far stays where it is and stops being refreshed; the next run starts filling the new place from the beginning.</div>}

        <div className="panel-title" style={{ marginTop: 16 }}>When it runs</div>
        <Chk checked={v.auto} onChange={set('auto')} label={L('Run by itself', "On: TrueNAS runs the task without you. Off: it only runs when you press Run now.")} help={push ? 'Right after each snapshot of the schedules ticked below, or at the times set here.' : 'At the times set here.'} />
        {push && (
          <div className="field">
            <label>{L('Snapshot schedules that feed it', "Replication copies snapshots, not live files. Each ticked schedule makes snapshots, and the task sends them as soon as they are taken. Tick the schedules that cover the datasets being copied.")}</label>
            {!snapTasks ? <div className="help">Loading…</div> : snapTasks.length === 0 ? <div className="help">This TrueNAS has no snapshot schedules.</div> : snapTasks.map((p) => (
              <Chk key={p.id} checked={v.tasks.includes(p.id)} onChange={() => toggleTask(p.id)} label={<>{p.dataset}{p.recursive ? ' and everything inside' : ''} <span className="muted">· {cronWords(p.schedule)} · kept {p.lifetime_value} {String(p.lifetime_unit || '').toLowerCase()}{p.lifetime_value === 1 ? '' : 's'}{p.enabled === false ? ' · switched off' : ''}</span></>} />
            ))}
          </div>
        )}
        <div className="wiz-grid">
          <F label={L('Its own timetable', "A separate clock for this task. Only needed when no snapshot schedule is ticked, or when this TrueNAS fetches from another system.")} help={push ? 'Usually "None": it follows the snapshot schedules above.' : ''}>
            <Sel value={v.every} onChange={set('every')} options={[['none', 'None'], ['hour', 'Every hour'], ['day', 'Every day'], ['week', 'Every week']]} />
          </F>
          {(v.every === 'day' || v.every === 'week') && (
            <F label={v.every === 'week' ? 'Day and time' : 'At'}>
              <div style={{ display: 'flex', gap: 8 }}>
                {v.every === 'week' && <Sel value={v.dow} onChange={set('dow')} options={WEEKDAYS.map((d, k) => [String(k), d])} />}
                <Sel value={v.hour} onChange={set('hour')} options={HOURS} />
              </div>
            </F>
          )}
        </div>

        <div className="panel-title" style={{ marginTop: 16 }}>What is kept on the copy</div>
        <div className="wiz-grid">
          <F label={L('Keep old versions', "Each run adds a snapshot to the copy that you can go back to. This decides when old ones are deleted from the copy: together with the original's, after a time you set, or never.")}>
            <Sel value={v.keep} onChange={set('keep')} options={[['SOURCE', 'As long as the original keeps them'], ['CUSTOM', 'For a set time'], ['NONE', 'Forever (never delete them)']]} />
          </F>
          {custom && (
            <F label={L('For how long', "Snapshots on the copy older than this are deleted.")}>
              <div style={{ display: 'flex', gap: 8 }}>
                <input type="number" min="1" max="999" value={v.keepValue} onChange={(e) => set('keepValue')(e.target.value)} style={{ width: 90 }} />
                <Sel value={v.keepUnit} onChange={set('keepUnit')} options={[['HOUR', 'hours'], ['DAY', 'days'], ['WEEK', 'weeks'], ['MONTH', 'months'], ['YEAR', 'years']]} />
              </div>
            </F>
          )}
          <F label={L('The copy is', "Read-only means files on the copy cannot be changed, only read. If something changes the copy, the next run cannot continue from it and fails.")} help="Read-only stops it being changed by accident, which would break the next run.">
            <Sel value={v.readonly} onChange={set('readonly')} options={[['SET', 'Made read-only'], ['REQUIRE', 'Required to be read-only already'], ['IGNORE', 'Left as it is (can be changed)']]} />
          </F>
        </div>

        <button type="button" className="btn" style={{ marginTop: 14 }} onClick={() => setMore(!more)}>{more ? 'Hide' : 'Show'} the rest of the settings</button>
        {more && (
          <>
            <div className="panel-title" style={{ marginTop: 16 }}>How the two sides connect</div>
            <div className="wiz-grid">
              <F label={L('Direction', "Push: this TrueNAS sends its datasets out. Pull: this TrueNAS fetches datasets from the other system. The task is stored on, and run by, this TrueNAS either way.")}><Sel value={v.direction} onChange={set('direction')} options={[['PUSH', 'This TrueNAS sends (push)'], ['PULL', 'This TrueNAS fetches (pull)']]} /></F>
              <F label={L('Where the other side is', "On this TrueNAS: from one pool to another in the same box. Another system: a second TrueNAS, reached over SSH.")}>
                <Sel value={v.transport} onChange={set('transport')} options={[['LOCAL', 'On this TrueNAS'], ['SSH', 'Another system, over SSH'], ...(t.transport === 'SSH+NETCAT' ? [['SSH+NETCAT', 'Another system, SSH with netcat']] : [])]} />
              </F>
              {!local && (
                <F label={L('Saved SSH connection', "The stored address and key this TrueNAS uses to log in to the other system.")} help="Made under Credentials, Backup credentials in TrueNAS, or by Tandem's backup wizard.">
                  <Sel value={v.ssh} onChange={set('ssh')} options={[['', creds ? 'Choose…' : 'Loading…'], ...(creds || []).map((c) => [String(c.id), c.name])]} />
                </F>
              )}
              {!local && (
                <F label={L('Squeeze the data on the way', "Compresses the stream while it travels. Worth it on a slow internet link, a waste of processor on a fast local network.")} help="Helps on slow links.">
                  <Sel value={v.compression} onChange={set('compression')} options={[['', 'No'], ['LZ4', 'lz4 (fastest)'], ['PIGZ', 'pigz'], ['PLZIP', 'plzip (smallest)']]} />
                </F>
              )}
              {!local && <F label={L('Speed limit (MB per second)', "Caps how fast data is sent, so a backup does not use the whole connection.")} help="Empty means no limit."><input type="number" min="1" value={v.speed} onChange={(e) => set('speed')(e.target.value)} /></F>}
            </div>
            {!local && <Chk checked={v.sudo} onChange={set('sudo')} label={L('Use sudo on the other system', "Lets a non-root login on the other system run the storage commands replication needs.")} help="Needed when the saved connection logs in as a user other than root." />}

            <div className="panel-title" style={{ marginTop: 16 }}>Which snapshots are sent</div>
            <div className="wiz-grid">
              {push
                ? <F label={L('Also send snapshots named like', "Sends snapshots whose names follow these patterns as well, for example ones made by hand or by a schedule that is not ticked. %Y, %m, %d, %H and %M stand for year, month, day, hour and minute.")} wide help="Naming patterns such as auto-%Y-%m-%d_%H-%M, one per line, on top of the ticked schedules."><textarea rows={2} value={v.also} onChange={(e) => set('also')(e.target.value)} /></F>
                : <F label={L('Fetch snapshots named like', "Only snapshots whose names follow these patterns are fetched. %Y, %m, %d, %H and %M stand for year, month, day, hour and minute.")} wide help="Naming patterns such as auto-%Y-%m-%d_%H-%M, one per line."><textarea rows={2} value={v.naming} onChange={(e) => set('naming')(e.target.value)} /></F>}
              <F label={L('Or every snapshot whose name matches', "For advanced use: a regular expression tested against snapshot names. When set, the naming patterns and ticked schedules are not used to choose snapshots.")} wide help="A regular expression. Leave empty unless you know you need it; it replaces the patterns above."><Txt value={v.regex} onChange={set('regex')} /></F>
            </div>
            <Chk checked={v.onlyMatching} onChange={set('onlyMatching')} label={L("Only send snapshots taken at the timetable's own times", "With a timetable of every day at 2:00, snapshots taken at other times are left out.")} help="Applies when the task has its own timetable." />
            <Chk checked={v.hold} onChange={set('hold')} label={L('Hold on to snapshots that have not been sent yet', "If the copy is unreachable for a while, the original keeps its snapshots past their normal lifetime until they have been sent, so no version is skipped.")} help="Stops the original from deleting a snapshot before it has reached the copy." />

            <div className="panel-title" style={{ marginTop: 16 }}>How it copies</div>
            <Chk checked={v.properties} onChange={set('properties')} label={L("Copy the datasets' settings too", "Sends each dataset's own settings along with the data, so the copy behaves like the original.")} help="Compression, quotas, record size and the like." />
            <Chk checked={v.replicate} onChange={set('replicate')} label={L('Full copy of everything', "An exact duplicate of the dataset tree, including every snapshot and setting. Used for moving or cloning a whole pool, rarely for a routine backup.")} help="Every snapshot, setting and child dataset, exactly. Needs both boxes above ticked and nothing left out." />
            <Chk checked={v.scratch} onChange={set('scratch')} label={L('Start over if the copy no longer matches', "Normally each run adds to the copy. If the copy and the original no longer share a snapshot, that is impossible. Ticked, TrueNAS erases the copy and sends everything again. Unticked, the run fails and waits for you.")} help="If the two sides have no snapshot in common, TrueNAS deletes what is on the copy and sends everything again. Without this, the run fails instead and nothing is deleted." />
            <Chk checked={v.largeBlock} onChange={set('largeBlock')} label={L('Allow large blocks', "Lets blocks larger than 128 KB be sent as they are. Leave on unless the other system is very old.")} />
            <Chk checked={v.compressed} onChange={set('compressed')} label={L('Send data as it is compressed on disk', "Data already compressed on the pool is sent in that form instead of being unpacked first. Faster and lighter. Leave on.")} />
            <Chk checked={v.embed} onChange={set('embed')} label={L('Allow embedded blocks', "A small optimization for very small blocks. Both systems must support it. Leave as it is unless you know you need it.")} />
            <div className="wiz-grid">
              <F label={L('Tries before giving up', "How many times TrueNAS retries a run that fails, for example because the network dropped.")}><input type="number" min="1" max="99" value={v.retries} onChange={(e) => set('retries')(e.target.value)} /></F>
              <F label={L('Detail in the log', "How much this task writes to the TrueNAS replication log. More detail helps when hunting a problem.")}><Sel value={v.logging} onChange={set('logging')} options={[['', 'Default'], ['DEBUG', 'Everything (debug)'], ['INFO', 'Normal'], ['WARNING', 'Warnings'], ['ERROR', 'Errors only']]} /></F>
            </div>
            <Chk checked={v.enabled} onChange={set('enabled')} label={L('Switched on', "Off pauses the task without removing it. Nothing is copied until it is switched on again.")} />
            <p className="muted small" style={{ marginBottom: 0 }}>Not changed from here: encryption of the copy, netcat ports, per-setting overrides and time-of-day limits. Tandem leaves those exactly as they are; change them in TrueNAS.</p>
          </>
        )}
        {v.scratch && !was.allow_from_scratch && <div className="banner warn" style={{ marginTop: 12 }}>"Start over if the copy no longer matches" lets TrueNAS delete the existing copy when it cannot continue from it.</div>}
        {error && <div className="banner bad" style={{ marginTop: 12 }}>{error}</div>}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(false)}>Cancel</button>
        <button type="button" className="btn primary" disabled={busy || !count || !v.name.trim() || !v.target.trim() || !lines(v.sources).length} onClick={save}>{busy ? 'Saving…' : count ? `Save ${count} change${count === 1 ? '' : 's'}` : 'Nothing changed'}</button>
      </div>
    </>
  );
}
