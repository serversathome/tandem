import React, { useState } from 'react';
import { docker } from '../api.js';
import { useLive } from '../hooks.js';
import { ago, bytes, pct, when } from '../format.js';
import { Btn, Facts, Loading, Page, Status, Table, useUI } from '../ui.jsx';
import { Ring, SERIES, Spark, StackBar } from '../charts.jsx';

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

function StackCard({ title, plain, items, stats, reload, host }) {
  const ui = useUI();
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
    <section className="stack-card">
      <div className="stack-head">
        <div>
          <h2>{title}</h2>
          <div className="muted small">
            {plain ? 'Started on their own, not from a compose file' : `Compose stack · ${items.length} container${items.length === 1 ? '' : 's'}`}
            {running.length > 0 && ` · ${cpu.toFixed(1)}% processor · ${bytes(mem)} memory`}
          </div>
        </div>
        <div className="page-actions">
          <Status tone={bad.length ? 'bad' : running.length === items.length ? 'good' : running.length ? 'warn' : 'off'}>
            {bad.length ? `${bad.length} need${bad.length === 1 ? 's' : ''} attention` : `${running.length} of ${items.length} running`}
          </Status>
          {!plain && running.length < items.length && <Btn sm kind="primary" onClick={() => all('start', items.filter((c) => c.State !== 'running'), 'Start')}>Start all</Btn>}
          {!plain && running.length > 0 && <Btn sm onClick={() => all('restart', running, 'Restart')}>Restart all</Btn>}
          {!plain && running.length > 0 && <Btn sm kind="danger" onClick={() => all('stop', running, 'Stop')}>Stop all</Btn>}
        </div>
      </div>
      <Table
        rows={items}
        rowKey={(c) => c.Id}
        onRow={(c) => ui.view({ title: name(c), content: <Details id={c.Id} /> })}
        cols={[
          { key: 'name', head: 'Container', cls: 'name', cell: (c) => (<>{name(c)}<span className="sub">{shortImage(c.Image)}</span></>) },
          { key: 'state', head: 'Status', cell: (c) => (<><Status tone={tone(c)}>{word(c)}</Status><span className="sub">{c.Status}</span></>) },
          {
            key: 'cpu', head: 'Processor', width: 170,
            cell: (c) => {
              const s = stats[c.Id];
              if (c.State !== 'running' || !s || s.cpu == null) return <span className="muted">-</span>;
              return (<span className="spark-cell"><Spark values={s.hist.map((h) => h.cpu)} color="var(--accent)" /><b className="num">{s.cpu.toFixed(1)}%</b></span>);
            },
          },
          {
            key: 'mem', head: 'Memory', width: 170,
            cell: (c) => {
              const s = stats[c.Id];
              if (c.State !== 'running' || !s || s.mem == null) return <span className="muted">-</span>;
              return (<span className="spark-cell"><Spark values={s.hist.map((h) => h.mem)} color="var(--series-7)" /><b className="num">{bytes(s.mem)}</b></span>);
            },
          },
          {
            key: 'ports', head: 'Open it',
            cell: (c) => {
              const pub = [...new Set((c.Ports || []).filter((p) => p.PublicPort && p.Type === 'tcp').map((p) => p.PublicPort))].sort((a, b) => a - b).slice(0, 4);
              if (!pub.length) return <span className="muted">-</span>;
              return (<span className="ports">{pub.map((p) => (<a key={p} className="tag" href={`http://${host}:${p}`} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>:{p}</a>))}</span>);
            },
          },
          {
            key: 'act', head: '', right: true,
            cell: (c) => (
              <div className="row-actions">
                <Btn sm onClick={() => ui.view({ title: `Logs: ${name(c)}`, content: <Logs id={c.Id} /> })}>Logs</Btn>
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
    </section>
  );
}

export function DockerApps({ scope = 'tn' }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const list = useLive(() => docker('list'), [], 5000);
  const stat = useLive(() => docker('stats').catch(() => ({})), [], 5000);
  const info = useLive(() => docker('info').catch(() => null), [], 60000);
  const all = list.data || [];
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
  const keys = [...groups.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
  for (const k of keys) groups.get(k).sort((a, b) => name(a).localeCompare(name(b)));

  const running = all.filter((c) => c.State === 'running');
  const problems = all.filter((c) => tone(c) === 'bad' || tone(c) === 'warn');
  const memByStack = new Map();
  for (const c of running) memByStack.set(project(c) || 'standalone', (memByStack.get(project(c) || 'standalone') || 0) + ((stats[c.Id] && stats[c.Id].mem) || 0));
  const ranked = [...memByStack.entries()].sort((a, b) => b[1] - a[1]);
  const segs = ranked.slice(0, 6).map(([label, value], i) => ({ label, value, color: SERIES[i] }));
  const restMem = ranked.slice(6).reduce((a, [, v]) => a + v, 0);
  if (restMem > 0) segs.push({ label: `${ranked.length - 6} more`, value: restMem, color: 'var(--muted)' });
  const busiest = [...running].filter((c) => stats[c.Id] && stats[c.Id].cpu != null).sort((a, b) => stats[b.Id].cpu - stats[a.Id].cpu).slice(0, 4);

  return (
    <Page
      scope={scope}
      eyebrow={scope === 'tn' ? 'TrueNAS' : 'Docker'}
      title="Docker apps"
      lede="Every container running on this server, however it was started: Dockge, Portainer, a compose file or a single command. Containers from the same compose file are grouped as a stack."
    >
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
                      <span className="spark-cell grow" style={{ justifyContent: 'flex-end' }}><Spark values={stats[c.Id].hist.map((h) => h.cpu)} width={120} /><b className="num">{stats[c.Id].cpu.toFixed(1)}%</b></span>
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
          <input className="search" type="search" placeholder="Search containers, images, stacks" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
        </div>
        {keys.map((k) => (
          <StackCard key={k || '(none)'} title={k || 'Standalone containers'} plain={!k} items={groups.get(k)} stats={stats} reload={list.reload} host={host} />
        ))}
        {keys.length === 0 && (
          <div className="empty">
            <strong>{all.length ? 'Nothing matches' : 'No containers on this server'}</strong>
            {all.length ? 'Try a different filter or search.' : 'Containers appear here as soon as Docker runs any.'}
          </div>
        )}
      </Loading>
    </Page>
  );
}
