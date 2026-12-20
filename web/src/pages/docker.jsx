import React, { useContext, useState } from 'react';
import { docker, tn, transferAction } from '../api.js';
import { snap, useApi } from '../scope.jsx';
import { StatusCtx } from '../ctx.js';
import { useLive } from '../hooks.js';
import { ago, bytes, pct, when } from '../format.js';
import { Btn, Facts, Loading, Page, Search, Status, Table, useUI } from '../ui.jsx';
import { Ring, SERIES, Spark, StackBar } from '../charts.jsx';
import Term from '../Term.jsx';

const name = (c) => String((c.Names && c.Names[0]) || c.Id.slice(0, 12)).replace(/^\//, '');
const project = (c) => (c.Labels && c.Labels['com.docker.compose.project']) || '';
const health = (c) => (/\(unhealthy\)/.test(c.Status || '') ? 'unhealthy' : /\(healthy\)/.test(c.Status || '') ? 'healthy' : /health: starting/.test(c.Status || '') ? 'starting' : '');

function tone(c) {
  if (c.State === 'running') return health(c) === 'unhealthy' ? 'bad' : health(c) === 'starting' ? 'warn' : 'good';
  if (c.State === 'restarting' || c.State === 'paused') return 'warn';
  if (c.State === 'exited' && /Exited \(0\)/.test(c.Status || '')) return 'off';
  if (c.State === 'created') return 'off';
  return 'bad';
}
function word(c) {
  if (c.State === 'running') return health(c) === 'unhealthy' ? 'Running, unhealthy' : health(c) === 'starting' ? 'Starting' : 'Running';
  if (c.State === 'restarting') return 'Restarting (crash loop?)';
  if (c.State === 'paused') return 'Paused';
  if (c.State === 'created') return 'Created, never started';
  if (c.State === 'exited') return /Exited \(0\)/.test(c.Status || '') ? 'Stopped' : 'Crashed';
  return c.State;
}
const shortImage = (img) => String(img || '').replace(/^(docker\.io|ghcr\.io|lscr\.io|quay\.io)\//, '').replace(/^library\//, '');

function Logs({ id }) {
  const { tn, pve, docker } = useApi();
  const st = useLive(() => docker('logs', { id, tail: 400 }), [id], 3000);
  const ref = React.useRef(null);
  React.useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [st.data]);
  return (
    <Loading state={st}>
      <pre className="log" ref={ref}>{st.data || 'No output yet.'}</pre>
      <p className="muted small" style={{ marginTop: 8 }}>Last 400 lines, refreshing every few seconds.</p>
    </Loading>
  );
}

function Details({ id }) {
  const { tn, pve, docker } = useApi();
  const st = useLive(() => docker('inspect', { id }), [id], 0);
  const c = st.data;
  const labels = (c && c.Config && c.Config.Labels) || {};
  return (
    <Loading state={st}>
      {c && (
        <>
          <Facts
            items={[
              ['Image', c.Config && c.Config.Image],
              ['Created', when(c.Created)],
              ['Started', c.State && c.State.StartedAt && !/^0001/.test(c.State.StartedAt) ? ago(c.State.StartedAt) : null],
              ['Restarts by Docker', c.RestartCount != null ? String(c.RestartCount) : null],
              ['When it stops', { always: 'Docker always restarts it', 'unless-stopped': 'Restarts unless you stopped it', 'on-failure': 'Restarts only after a crash', no: 'Stays stopped' }[c.HostConfig && c.HostConfig.RestartPolicy && c.HostConfig.RestartPolicy.Name] || 'Stays stopped'],
              ['Network', Object.entries((c.NetworkSettings && c.NetworkSettings.Networks) || {}).map(([n, v]) => `${n}${v.IPAddress ? ` (${v.IPAddress})` : ''}`).join(', ')],
              ['Compose file', labels['com.docker.compose.project.config_files']],
              ['Settings it was given', c.Config && c.Config.Env && c.Config.Env.length ? `${c.Config.Env.join(', ')} (values hidden)` : null],
            ]}
          />
          <div style={{ height: 14 }} />
          <Table
            rows={c.Mounts || []}
            rowKey={(m) => m.Destination}
            empty="No folders or volumes attached"
            cols={[
              { key: 'src', head: 'On the server', cls: 'mono', cell: (m) => m.Source || m.Name },
              { key: 'dst', head: 'Inside the container', cls: 'mono', cell: (m) => m.Destination },
              { key: 'rw', head: 'Access', cell: (m) => (m.RW ? 'Read and write' : 'Read-only') },
            ]}
          />
        </>
      )}
    </Loading>
  );
}

function StackCard({ title, plain, items, stats, reload, host, app, hasDocker, open, onToggle }) {
  const { tn, pve, docker } = useApi();
  const canFold = items.length > 1;
  const ui = useUI();
  const status = useContext(StatusCtx);
  const shell = (c) => ui.view({ title: `Shell: ${name(c)}`, content: <Term params={{ target: 'docker', id: c.Id }} /> });
  const running = items.filter((c) => c.State === 'running');
  const bad = items.filter((c) => tone(c) === 'bad');
  const mem = running.reduce((a, c) => a + ((stats[c.Id] && stats[c.Id].mem) || 0), 0);
  const cpu = running.reduce((a, c) => a + ((stats[c.Id] && stats[c.Id].cpu) || 0), 0);

  const one = async (c, op, done) => {
    if (op === 'stop' || op === 'restart') {
      const ok = await ui.confirm({ title: `${op === 'stop' ? 'Stop' : 'Restart'} ${name(c)}?`, body: op === 'stop' ? 'It stays stopped until you start it again.' : 'It will be unavailable for a few seconds.', action: op === 'stop' ? 'Stop' : 'Restart', danger: op === 'stop' });
      if (!ok) return;
    }
    await ui.act(() => docker(op, { id: c.Id }), `${name(c)} ${done}`);
    reload();
  };
  const remove = async (c) => {
    const ok = await ui.confirm({
      title: `Remove ${name(c)}?`,
      body: 'This deletes the stopped container. Folders mounted from the server and named volumes are kept, and the stack can recreate it.',
      warning: 'Anything saved only inside the container itself is lost.',
      typed: name(c),
      action: 'Remove container',
      danger: true,
    });
    if (!ok) return;
    await ui.act(() => docker('remove', { id: c.Id }), `${name(c)} removed`);
    reload();
  };
  // Catalog apps are started and stopped through TrueNAS, so it keeps track of them.
  const appPower = async (start) => {
    if (!start) {
      const ok = await ui.confirm({ title: `Stop ${title}?`, body: 'The app stays stopped until you start it again.', action: 'Stop app', danger: true });
      if (!ok) return;
    }
    await ui.act(() => tn(start ? 'app.start' : 'app.stop', app.name), `${title} ${start ? 'starting' : 'stopping'}`);
    setTimeout(reload, 1500);
  };
  // A compose stack: pull newer images and recreate what changed, with its own compose file.
  const [pulling, setPulling] = useState(false);
  const pullImages = async () => {
    const ok = await ui.confirm({
      title: `Update the images of ${title}?`,
      body: 'Tandem runs this stack\'s own compose file on the server: it pulls newer images and recreates only the containers whose image changed. Those containers restart; data in their folders and volumes is kept.',
      action: 'Update images',
    });
    if (!ok) return;
    setPulling(true);
    try {
      const r = await transferAction('compose', { server: status.curTn ? status.curTn.id : '', id: items[0].Id });
      ui.view({ title: `${title}: images updated`, content: <pre className="task-tail" style={{ maxHeight: '50vh' }}>{r.log || 'Done.'}</pre> });
    } catch (e) {
      ui.view({ title: `${title}: the update did not finish`, content: <pre className="task-tail" style={{ maxHeight: '50vh' }}>{e.message}</pre> });
    }
    setPulling(false);
    reload();
  };
  // Update a catalog app to the newest version in the TrueNAS catalog.
  // TrueNAS refuses to update an app that is stopped.
  const canUpgrade = !!app && app.state !== 'STOPPED' && app.state !== 'CRASHED';
  const appUpgrade = async () => {
    const ok = await ui.confirm({
      title: `Update ${title}?`,
      body: `TrueNAS updates it from version ${app.version || 'unknown'} to ${app.latest_version || 'the newest version'}. The app restarts while it updates, which usually takes a minute or two. Its data and settings are kept.`,
      action: 'Update',
    });
    if (!ok) return;
    await ui.act(() => tn('app.upgrade', app.name, { app_version: 'latest' }), `${title} is updating. Follow it under System, Recent jobs.`);
    setTimeout(reload, 3000);
    setTimeout(reload, 20000);
  };
  const all = async (op, list, verb) => {
    if (!list.length) return;
    const ok = await ui.confirm({ title: `${verb} all ${list.length} containers in ${title}?`, body: list.map(name).join(', '), action: `${verb} all`, danger: op === 'stop' });
    if (!ok) return;
    await ui.act(async () => {
      const results = await Promise.allSettled(list.map((c) => docker(op, { id: c.Id })));
      const failed = results.filter((r) => r.status === 'rejected');
      if (failed.length) throw new Error(`${failed.length} of ${list.length} failed: ${failed[0].reason.message}`);
    }, `${title}: done`);
    reload();
  };

  return (
    <section className={`stack-card ${canFold && !open ? 'folded' : ''}`}>
      <div className="stack-head" onClick={canFold ? onToggle : undefined} style={canFold ? { cursor: 'pointer' } : undefined}>
        <div>
          <h2>
            {canFold && (
              <button type="button" className={`twist ${open ? 'open' : ''}`} aria-expanded={open} aria-label={open ? `Collapse ${title}` : `Expand ${title}`} onClick={(e) => { e.stopPropagation(); onToggle(); }}>
                <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
            )}
            {title}
            {app && (
              <span className="catalog-meta">
                <span className="tag">Catalog app</span>
                {app.upgrade_available && (canUpgrade
                  ? <button type="button" className="tag update-tag" title={`Update to ${app.latest_version || 'the newest version'}`} onClick={(e) => { e.stopPropagation(); appUpgrade(); }}>Update available</button>
                  : <span className="tag" style={{ color: 'var(--warm)', borderColor: 'var(--warm)' }} title="TrueNAS only updates an app while it is running. Start it first.">Update available · start it first</span>)}
              </span>
            )}
          </h2>
          <div className="muted small">
            {app ? `Installed from the TrueNAS catalog · version ${app.human_version || app.version || '?'}` : plain ? 'Started on their own, not from a compose file' : `Compose stack · ${items.length} container${items.length === 1 ? '' : 's'}`}
            {running.length > 0 && ` · ${cpu.toFixed(1)}% processor · ${bytes(mem)} memory`}
          </div>
        </div>
        <div className="page-actions" onClick={(e) => e.stopPropagation()}>
          {app && items.length === 0 ? (
            <Status tone={app.state === 'RUNNING' ? 'good' : app.state === 'CRASHED' ? 'bad' : app.state === 'STOPPED' ? 'off' : 'warn'}>{String(app.state || '').charAt(0) + String(app.state || '').slice(1).toLowerCase()}</Status>
          ) : (
            <Status tone={bad.length ? 'bad' : running.length === items.length ? 'good' : running.length ? 'warn' : 'off'}>
              {bad.length ? `${bad.length} need${bad.length === 1 ? 's' : ''} attention` : `${running.length} of ${items.length} running`}
            </Status>
          )}
          {app ? (
            <>
              {app.upgrade_available && canUpgrade && <Btn sm onClick={appUpgrade}>Update</Btn>}
              {app.state === 'STOPPED' || app.state === 'CRASHED' ? <Btn sm kind="primary" onClick={() => appPower(true)}>Start app</Btn> : <Btn sm kind="danger" onClick={() => appPower(false)}>Stop app</Btn>}
            </>
          ) : (
            <>
              {!plain && running.length < items.length && <Btn sm kind="primary" onClick={() => all('start', items.filter((c) => c.State !== 'running'), 'Start')}>Start all</Btn>}
              {!plain && items.length > 0 && <Btn sm disabled={pulling} onClick={pullImages} title="Pull newer images for this stack and recreate the containers that changed">{pulling ? 'Updating…' : 'Update images'}</Btn>}
              {!plain && running.length > 0 && <Btn sm onClick={() => all('restart', running, 'Restart')}>Restart all</Btn>}
              {!plain && running.length > 0 && <Btn sm kind="danger" onClick={() => all('stop', running, 'Stop')}>Stop all</Btn>}
            </>
          )}
        </div>
      </div>
      {canFold && !open ? (
        <div className="fold-strip" onClick={onToggle} role="button" tabIndex={0} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onToggle()}>
          {items.map((c) => (
            <span key={c.Id} className="fold-chip"><Status tone={tone(c)}>{name(c)}</Status></span>
          ))}
        </div>
      ) : (
      <Table
        rows={items}
        rowKey={(c) => c.Id}
        empty={hasDocker ? 'No containers right now' : 'Containers are hidden'}
        emptyHint={hasDocker ? 'This app has no containers while it is stopped.' : 'Connect the Docker socket to see and control the containers inside this app.'}
        onRow={(c) => ui.view({ title: name(c), content: <Details id={c.Id} /> })}
        onContext={(c, e) =>
          ui.menu(e, [
            { label: 'Details', onClick: () => ui.view({ title: name(c), content: <Details id={c.Id} /> }) },
            { label: 'Logs', onClick: () => ui.view({ title: `Logs: ${name(c)}`, content: <Logs id={c.Id} /> }) },
            app && app.upgrade_available && canUpgrade && '-',
            app && app.upgrade_available && canUpgrade && { label: `Update ${title} to ${app.latest_version || 'the newest version'}`, onClick: appUpgrade },
            '-',
            status.shell && c.State === 'running' && { label: 'Open a shell inside it', onClick: () => shell(c) },
            c.State !== 'running' && { label: 'Start', onClick: () => one(c, 'start', 'started') },
            c.State === 'running' && { label: 'Restart', onClick: () => one(c, 'restart', 'restarted') },
            c.State === 'running' && { label: 'Stop', onClick: () => one(c, 'stop', 'stopped') },
            c.State !== 'running' && { label: 'Remove', danger: true, onClick: () => remove(c) },
          ])
        }
        cols={[
          { key: 'name', head: 'Container', cls: 'name', cell: (c) => (<>{name(c)}<span className="sub">{shortImage(c.Image)}</span></>) },
          { key: 'state', head: 'Status', cell: (c) => (<><Status tone={tone(c)}>{word(c)}</Status><span className="sub">{c.Status}</span></>) },
          {
            key: 'cpu', head: 'Processor', width: 170,
            cell: (c) => {
              const s = stats[c.Id];
              if (c.State !== 'running' || !s || s.cpu == null) return <span className="muted">-</span>;
              return (<span className="spark-cell"><Spark values={s.hist.map((h) => h.cpu)} color="var(--m-cpu)" /><b className="num">{s.cpu.toFixed(1)}%</b></span>);
            },
          },
          {
            key: 'mem', head: 'Memory', width: 170,
            cell: (c) => {
              const s = stats[c.Id];
              if (c.State !== 'running' || !s || s.mem == null) return <span className="muted">-</span>;
              return (<span className="spark-cell"><Spark values={s.hist.map((h) => h.mem)} color="var(--m-mem)" /><b className="num">{bytes(s.mem)}</b></span>);
            },
          },
          {
            key: 'ports', head: 'Open it',
            cell: (c) => {
              const pub = [...new Set((c.Ports || []).filter((p) => p.PublicPort && p.Type === 'tcp').map((p) => p.PublicPort))].sort((a, b) => a - b).slice(0, 4);
              if (!pub.length) return <span className="muted">-</span>;
              return (<span className="ports">{pub.map((p) => (<a key={p} className="port-link" href={`http://${host}:${p}`} target="_blank" rel="noreferrer noopener" title={`Open http://${host}:${p} in a new tab`} onClick={(e) => e.stopPropagation()}><span className="port-num">{p}</span><svg className="port-go" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M4 2.5h5.5V8M9.25 2.75 2.75 9.25" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg></a>))}</span>);
            },
          },
          {
            key: 'act', head: '', right: true,
            cell: (c) => (
              <div className="row-actions">
                <Btn sm onClick={() => ui.view({ title: `Logs: ${name(c)}`, content: <Logs id={c.Id} /> })}>Logs</Btn>
                {status.shell && c.State === 'running' && <Btn sm onClick={() => shell(c)}>Shell</Btn>}
                {c.State === 'running' || c.State === 'restarting' ? (
                  <>
                    <Btn sm onClick={() => one(c, 'restart', 'restarted')}>Restart</Btn>
                    <Btn sm onClick={() => one(c, 'stop', 'stopped')}>Stop</Btn>
                  </>
                ) : (
                  <>
                    <Btn sm kind="primary" onClick={() => one(c, 'start', 'started')}>Start</Btn>
                    <Btn sm kind="danger" onClick={() => remove(c)}>Remove</Btn>
                  </>
                )}
              </div>
            ),
          },
        ]}
      />
      )}
    </section>
  );
}

export function DockerApps({ scope = 'tn' }) {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  // Which stacks are folded away. Remembered between visits.
  const [folded, setFolded] = useState(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('tandem-folded-stacks') || '[]'));
    } catch {
      return new Set();
    }
  });
  const saveFolded = (next) => {
    setFolded(next);
    localStorage.setItem('tandem-folded-stacks', JSON.stringify([...next]));
  };
  const toggleFold = (k) => {
    const next = new Set(folded);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    saveFolded(next);
  };
  const status = useContext(StatusCtx);
  const wantDocker = !!(status.docker && status.docker.configured);
  const hasTn = status.truenas.configured;
  // If Docker cannot be reached, the catalog apps are still shown, with the reason on top.
  // After a failure it is only asked again once a minute, not every few seconds.
  const down = React.useRef({ at: 0, why: '' });
  const list = useLive(async () => {
    const skip = down.current.at && Date.now() - down.current.at < 60000;
    const [containers, apps] = await Promise.all([
      wantDocker && !skip ? docker('list').then((c) => { down.current = { at: 0, why: '' }; return c; }, (e) => { down.current = { at: Date.now(), why: e.message }; return []; }) : [],
      hasTn ? tn('app.query').catch(() => []) : [],
    ]);
    return { containers, apps, dockerError: down.current.why || null };
  }, [], 5000);
  const dockerError = (list.data && list.data.dockerError) || null;
  const hasDocker = wantDocker && !dockerError;
  const stat = useLive(() => (hasDocker ? docker('stats').catch(() => ({})) : Promise.resolve({})), [], 5000);
  const info = useLive(() => (hasDocker ? docker('info').catch(() => null) : Promise.resolve(null)), [dockerError], 60000);
  const apps = (list.data && list.data.apps) || [];
  const appByKey = Object.fromEntries(apps.map((a) => [`ix-${a.name}`, a]));
  const upgradable = apps.filter((a) => a.upgrade_available && a.state !== 'STOPPED' && a.state !== 'CRASHED');
  const upgradeAll = async () => {
    const ok = await ui.confirm({
      title: `Update all ${upgradable.length} catalog apps?`,
      body: `${upgradable.map((a) => (a.metadata && a.metadata.title) || a.name).join(', ')}. They are updated one after another, and each restarts while it updates. Data and settings are kept.`,
      action: 'Update all',
    });
    if (!ok) return;
    let failed = 0;
    for (const a of upgradable) {
      try {
        await tn('app.upgrade', a.name, { app_version: 'latest' });
      } catch {
        failed += 1;
      }
    }
    ui.toast(failed ? `${upgradable.length - failed} of ${upgradable.length} updates started; ${failed} could not be started.` : `${upgradable.length} updates started. Follow them under System, Recent jobs.`, failed ? 'bad' : 'good');
    setTimeout(list.reload, 5000);
  };
  const all = (list.data && list.data.containers) || [];
  const stats = stat.data || {};
  const host = window.location.hostname;

  const shown = all.filter(
    (c) =>
      (filter === 'all' || (filter === 'running' ? c.State === 'running' : filter === 'problem' ? tone(c) === 'bad' || tone(c) === 'warn' : c.State !== 'running')) &&
      (!q || `${name(c)} ${c.Image} ${project(c)}`.toLowerCase().includes(q.toLowerCase()))
  );
  const groups = new Map();
  for (const c of shown) {
    const k = project(c);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  // Catalog apps with no visible containers (stopped, or no Docker socket) still get a card.
  for (const a of apps) {
    const k = `ix-${a.name}`;
    const matches = !q || `${a.name} ${(a.metadata && a.metadata.title) || ''}`.toLowerCase().includes(q.toLowerCase());
    const stopped = a.state === 'STOPPED' || a.state === 'CRASHED';
    const fits = filter === 'all' || (filter === 'running' ? !stopped : filter === 'problem' ? a.state === 'CRASHED' : stopped);
    if (!groups.has(k) && matches && fits) groups.set(k, []);
  }
  const titleOf = (k) => (appByKey[k] ? (appByKey[k].metadata && appByKey[k].metadata.title) || appByKey[k].name : k || 'Standalone containers');
  const keys = [...groups.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : titleOf(a).localeCompare(titleOf(b))));
  for (const k of keys) groups.get(k).sort((a, b) => name(a).localeCompare(name(b)));

  const running = all.filter((c) => c.State === 'running');
  const problems = all.filter((c) => tone(c) === 'bad' || tone(c) === 'warn');
  const memByStack = new Map();
  for (const c of running) memByStack.set(project(c) || 'standalone', (memByStack.get(project(c) || 'standalone') || 0) + ((stats[c.Id] && stats[c.Id].mem) || 0));
  const ranked = [...memByStack.entries()].sort((a, b) => b[1] - a[1]);
  const segs = ranked.slice(0, 6).map(([label, value], i) => ({ label: appByKey[label] ? titleOf(label) : label, value, color: SERIES[i] }));
  const restMem = ranked.slice(6).reduce((a, [, v]) => a + v, 0);
  if (restMem > 0) segs.push({ label: `${ranked.length - 6} more`, value: restMem, color: 'var(--muted)' });
  const busiest = [...running].filter((c) => stats[c.Id] && stats[c.Id].cpu != null).sort((a, b) => stats[b.Id].cpu - stats[a.Id].cpu).slice(0, 4);

  return (
    <Page
      scope={scope}
      eyebrow={scope === 'tn' ? 'TrueNAS' : 'Docker'}
      title="Apps"
      actions={upgradable.length > 1 ? <Btn onClick={upgradeAll}>Update all {upgradable.length}</Btn> : null}
      lede="Everything running in Docker on this server in one place: apps from the TrueNAS catalog and containers you started yourself with Dockge, Portainer, a compose file or a single command."
    >
      {dockerError && (
        <div className="banner bad">
          <strong>Only catalog apps are shown.</strong> Tandem could not read the other containers on this server: {dockerError}
        </div>
      )}
      {!wantDocker && hasTn && (
        <div className="banner">
          <strong>Only catalog apps are shown.</strong> To see and control every container on this server, run Tandem on the TrueNAS box with the Docker socket mounted (see the README).
        </div>
      )}
      <Loading state={list}>
        {all.length > 0 && (
          <div className="panel-grid">
            <div className="panel panel-split">
              <Ring label="running" value={pct(running.length, all.length)} text={`${running.length}/${all.length}`} size={118} tone={problems.length ? 'warn' : 'scope'} />
              <div>
                <div className="panel-title">Busiest right now</div>
                <ul className="list">
                  {busiest.length === 0 && <li className="muted">Measuring…</li>}
                  {busiest.map((c) => (
                    <li key={c.Id}>
                      <span style={{ width: 150, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name(c)}</span>
                      <span className="spark-cell grow" style={{ justifyContent: 'flex-end' }}><Spark values={stats[c.Id].hist.map((h) => h.cpu)} width={120} color="var(--m-cpu)" /><b className="num">{stats[c.Id].cpu.toFixed(1)}%</b></span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            <div className="panel">
              <div className="panel-title">Memory by stack</div>
              <StackBar segments={segs} total={info.data && info.data.memory ? info.data.memory : undefined} format={bytes} freeLabel="Rest of the server" />
              {info.data && <p className="muted small" style={{ marginTop: 12 }}>Docker {info.data.version} · {info.data.images} images on disk</p>}
            </div>
          </div>
        )}
        <div className="toolbar">
          <div className="seg" role="group" aria-label="Filter">
            {[
              ['all', `All ${all.length}`],
              ['running', `Running ${running.length}`],
              ['stopped', `Stopped ${all.length - running.length}`],
              ['problem', `Needs attention ${problems.length}`],
            ].map(([id, label]) => (
              <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
                {label}
              </button>
            ))}
          </div>
          {keys.some((k) => groups.get(k).length > 1) && (
            <div className="page-actions">
              <Btn sm onClick={() => saveFolded(new Set())}>Expand all</Btn>
              <Btn sm onClick={() => saveFolded(new Set(keys.filter((k) => groups.get(k).length > 1)))}>Collapse all</Btn>
            </div>
          )}
          <Search value={q} onChange={setQ} placeholder="Search containers, images, stacks" />
        </div>
        {keys.map((k) => (
          <StackCard key={k || '(none)'} title={titleOf(k)} plain={!k} items={groups.get(k)} stats={stats} reload={list.reload} host={host} app={appByKey[k]} hasDocker={hasDocker} open={!folded.has(k) || !!q} onToggle={() => toggleFold(k)} />
        ))}
        {keys.length === 0 && (
          <div className="empty">
            <strong>{all.length || apps.length ? 'Nothing matches' : 'No apps on this server'}</strong>
            {all.length || apps.length ? 'Try a different filter or search.' : 'Apps and containers appear here as soon as there are any.'}
          </div>
        )}
      </Loading>
    </Page>
  );
}
