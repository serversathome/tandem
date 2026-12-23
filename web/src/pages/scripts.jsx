import React, { useContext, useState } from 'react';
import { catalog, pve, pveOf } from '../api.js';
import { snap, useApi } from '../scope.jsx';
import { StatusCtx } from '../ctx.js';
import { useLive } from '../hooks.js';
import { Btn, CopyBox, Loading, Meter, Page, Search, copyText, useUI } from '../ui.jsx';
import Term from '../Term.jsx';
import { KindBadge } from './pve.jsx';
import { askShell } from './servers.jsx';

const RAW = 'https://raw.githubusercontent.com/community-scripts/ProxmoxVE/main/';
const size = (it) => [it.cpu && `${it.cpu} core${it.cpu === 1 ? '' : 's'}`, it.ram && (it.ram >= 1024 ? `${+(it.ram / 1024).toFixed(1)} GB memory` : `${it.ram} MB memory`), it.disk && `${it.disk} GB disk`].filter(Boolean).join(' · ');
const osOf = (it) => (it.os ? `${it.os[0].toUpperCase()}${it.os.slice(1)}${it.version ? ` ${it.version}` : ''}` : '');

// The app's icon when one exists, otherwise a tile with its initials.
function ScriptIcon({ it }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="script-ava" aria-hidden="true">{it.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2)}</span>;
  return (
    <span className="script-ava img" aria-hidden="true">
      <img src={`/api/icon?slug=${encodeURIComponent(it.slug)}&name=${encodeURIComponent(it.name)}${it.icon ? `&icon=${encodeURIComponent(it.icon)}` : ''}`} alt="" loading="lazy" width="30" height="30" onError={() => setFailed(true)} />
    </span>
  );
}

export function Scripts() {
  const { tn, pve, docker } = useApi();
  const ui = useUI();
  const status = useContext(StatusCtx);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('all');
  const [tag, setTag] = useState('');
  const [order, setOrder] = useState('az');
  const st = useLive(() => catalog('list'), [], 4000);
  const nodes = useLive(() => pve.get('/nodes'), [], 0);
  const defaultNode = ((nodes.data || []).find((n) => n.status === 'online') || {}).node;
  const node = defaultNode;
  const d = st.data || { items: [] };
  const all = d.items || [];
  // Topics: the project's own categories when Tandem could read them, otherwise the tags in each script.
  const topicsOf = (it) => (it.categories && it.categories.length ? it.categories : d.extras ? ['Other'] : it.tags);
  const tagCount = {};
  for (const it of all) for (const t of topicsOf(it)) tagCount[t] = (tagCount[t] || 0) + 1;
  const topTags = Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, d.extras ? 30 : 14).map(([t]) => t);
  const NEW_DAYS = 21;
  const isNew = (it) => it.added && Date.now() - it.added < NEW_DAYS * 86400000;
  const sorters = {
    az: (a, b) => a.name.localeCompare(b.name),
    popular: (a, b) => (a.rank || 9999) - (b.rank || 9999) || a.name.localeCompare(b.name),
    added: (a, b) => (b.added || 0) - (a.added || 0) || a.name.localeCompare(b.name),
    updated: (a, b) => (b.updated || 0) - (a.updated || 0) || a.name.localeCompare(b.name),
    // scripts nobody has counted yet come last, not first
    least: (a, b) => (a.installs || 1e9) - (b.installs || 1e9) || a.name.localeCompare(b.name),
  };
  const rows = all
    .filter((it) => (kind === 'all' || it.kind === kind) && (!tag || topicsOf(it).includes(tag)) && (!q || `${it.name} ${it.slug} ${it.tags.join(' ')} ${(it.categories || []).join(' ')} ${it.description || ''}`.toLowerCase().includes(q.toLowerCase())))
    .sort(sorters[order] || sorters.az);
  const browsing = !q && !tag && kind === 'all' && order === 'az';
  // By category: a script that belongs to two is listed under both.
  const groups = order !== 'category' ? null : [...(d.categories || []), 'Other'].map((name) => ({
    name,
    rows: rows.filter((it) => (name === 'Other' ? !(it.categories || []).length : (it.categories || []).includes(name))),
  })).filter((g) => g.rows.length && (!tag || g.name === tag));
  const popular = all.filter((it) => it.rank).sort((a, b) => a.rank - b.rank).slice(0, 10);
  const fresh = all.filter((it) => it.added).sort((a, b) => b.added - a.added).slice(0, 8);
  const dateWord = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

  // With several Proxmox servers, ask which one the installer should run on.
  const hosts = (status.servers || []).filter((x) => x.kind === 'pve' && !x.problem);
  const chooseHost = (it) =>
    ui.custom((close) => (
      <>
        <div className="dlg-body">
          <h2>Where should {it.name} go?</h2>
          <p>You have {hosts.length} Proxmox servers. Choose the one to install on.</p>
          <div className="opt-list pick-opts" style={{ marginTop: 12 }}>
            {hosts.map((h) => (
              <button key={h.id} type="button" className="opt" onClick={() => close(h)}>
                <b>{h.name}</b>
                <span>{h.url.replace(/^https?:\/\//, '')}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="dlg-foot">
          <button type="button" className="btn" onClick={() => close(null)}>Cancel</button>
        </div>
      </>
    ));

  const deploy = async (it) => {
    let host = status.curPve;
    let node = defaultNode;
    if (status.shell && hosts.length > 1) {
      host = await chooseHost(it);
      if (!host) return;
      const list = await pveOf(host.id).get('/nodes').catch(() => []);
      node = ((list || []).find((n) => n.status === 'online') || {}).node;
      if (!node) return ui.toast(`No node of ${host.name} is online.`, 'bad');
    }
    const command = `bash -c "$(curl -fsSL ${RAW}${it.path})"`;
    const what = it.kind === 'vm' ? 'virtual machine' : 'LXC container';
    const info = (
      <>
        <p>Runs the community installer for <b>{it.name}</b> on the Proxmox host{node ? ` ${node}` : ''}{hosts.length > 1 && host ? ` (${host.name})` : ''}. It creates a new {what} and installs {it.name} in it. The installer asks its own questions in the terminal (default or advanced settings, storage, ID), and you answer them there.</p>
        {size(it) && <p className="muted" style={{ marginTop: 8 }}>Its defaults: {size(it)}{osOf(it) ? ` · ${osOf(it)}` : ''}.</p>}
        <CopyBox text={command} label="Copy command" />
        <p className="small" style={{ marginTop: 10 }}>
          <a href={`https://github.com/community-scripts/ProxmoxVE/blob/main/${it.path}`} target="_blank" rel="noreferrer noopener">Read the script on GitHub</a>
          {' · '}
          <a href={`https://community-scripts.org/scripts/${it.slug}`} target="_blank" rel="noreferrer noopener">Its page on community-scripts.org</a>
        </p>
      </>
    );
    if (!status.shell) {
      return ui.view({
        title: `Deploy ${it.name}`,
        content: (
          <>
            {info}
            <div className="danger-note" style={{ marginTop: 14 }}>{status.readOnly ? 'Tandem is in read-only mode (READ_ONLY=true), so it cannot run this for you.' : "Tandem's terminal is switched off (ENABLE_SHELL is not true), so it cannot run this for you."} Copy the command and paste it into the Proxmox host shell yourself. The button below opens Proxmox's own shell in a new tab; it only works if this browser is already logged in to Proxmox at {status.proxmox.url}, otherwise Proxmox answers "Error 401: No ticket".</div>
            <div className="page-actions" style={{ marginTop: 12 }}>
              <Btn kind="primary" onClick={async () => ui.toast((await copyText(command)) ? 'Command copied' : 'Could not copy. Select the command and press Ctrl+C.', (await copyText(command)) ? 'good' : 'bad')}>Copy the command</Btn>
              {node && <a className="btn" href={`${status.proxmox.url}/?console=shell&node=${encodeURIComponent(node)}&xtermjs=1`} target="_blank" rel="noreferrer noopener">Open the Proxmox shell</a>}
            </div>
          </>
        ),
      });
    }
    if (!node) return ui.toast('No Proxmox host is online.', 'bad');
    // Without Tandem's key on that server Proxmox asks for a login first. Offer to fix that for good.
    if (host && !host.shell && !status.demo) {
      const ok = await askShell(ui, host, `To install ${it.name} without signing in to the Proxmox shell every time, give Tandem shell access to ${host.name}. Choose "Not now" to carry on and sign in by hand.`);
      if (ok) { await status.refresh(); host = { ...host, shell: true }; }
    }
    const ok = await ui.confirm({
      title: `Deploy ${it.name}?`,
      body: info,
      warning: 'This runs a script from the internet as root on your Proxmox host. It is maintained by the community-scripts project, not by Tandem or Proxmox. Only continue if you trust it.',
      action: 'Open terminal and run it',
    });
    if (!ok) return;
    ui.view({ title: `Deploying ${it.name} on ${hosts.length > 1 && host && host.name !== node ? `${host.name} · ` : ''}${node}`, content: <><Term params={{ target: 'pve', kind: 'node', node, script: it.path, ...(host ? { server: host.id } : {}) }} /><p className="muted small" style={{ marginTop: 8 }}>{host && host.shell ? '' : 'If Proxmox asks for a login first, sign in as root; the installer starts by itself once you are in. '}The installer asks two kinds of questions. A line ending in a colon, like "Select [default=debian]:", wants you to type the word shown in the list (or just press Enter for the default); arrow keys do nothing there and show up as ^[[A. Boxed menus are moved through with the arrow keys and Tab, and confirmed with Enter. When it says it is finished, close this window; the new machine appears under Virtual machines & containers.</p></> });
  };

  const pageOf = (it) => `https://community-scripts.org/scripts/${it.slug}`;
  const card = (it) => (
    <div
      className="script-card panel click"
      data-ctx-open="Open on community-scripts.org"
      key={it.path}
      role="link"
      tabIndex={0}
      title={`Open ${it.name} on community-scripts.org`}
      onClick={(e) => { if (!e.target.closest('button, a')) window.open(pageOf(it), '_blank', 'noopener'); }}
      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) window.open(pageOf(it), '_blank', 'noopener'); }}
    >
      <div className="script-top">
        <ScriptIcon it={it} />
        <div style={{ minWidth: 0 }}>
          <b>{it.name}</b>
          <span className="muted small">{topicsOf(it).slice(0, 2).join(', ') || (it.kind === 'vm' ? 'virtual machine' : 'container')}</span>
        </div>
        <KindBadge type={it.kind === 'vm' ? 'qemu' : 'lxc'} />
      </div>
      {it.description && <p className="script-desc">{it.description}</p>}
      <div className="script-meta">{size(it) || 'The installer picks the size'}{osOf(it) ? ` · ${osOf(it)}` : ''}</div>
      {(it.rank || isNew(it) || it.updated || it.dev) && (
        <div className="script-flags">
          {it.rank && it.rank <= 20 ? <span className="tag hot" title="Rank by installs in the last 30 days, from community-scripts.org">#{it.rank}{it.installs ? ` · ${it.installs.toLocaleString()} installs` : ''}</span> : it.installs ? <span className="tag" title="Installs in the last 30 days, from community-scripts.org">{it.installs.toLocaleString()} install{it.installs === 1 ? '' : 's'}</span> : null}
          {isNew(it) ? <span className="tag new">New</span> : null}
          {it.dev ? <span className="tag">In development</span> : null}
          {it.updated ? <span className="muted small">Script updated {dateWord(it.updated)}</span> : null}
        </div>
      )}
      <div className="page-actions">
        <Btn sm kind="primary" onClick={() => deploy(it)}>Deploy</Btn>
        {it.website && <a className="btn sm" href={it.website} target="_blank" rel="noreferrer noopener">About {it.name.length > 16 ? 'it' : it.name}</a>}
      </div>
    </div>
  );

  return (
    <Page
      scope="pve"
      eyebrow="Proxmox"
      title="Script library"
      lede="Ready-made installers from the Proxmox VE Community Scripts project. Pick an app and Tandem runs its installer on your Proxmox host in a terminal, where you answer its questions."
      actions={<Btn onClick={() => catalog('refresh').then(st.reload)}>Refresh the list</Btn>}
    >
      {d.disabled ? (
        <div className="empty"><strong>The script library is switched off</strong>Remove COMMUNITY_SCRIPTS=false from the container's settings to use it.</div>
      ) : (
        <>
          {d.error && <div className="banner bad"><strong>Could not load the catalog:</strong> {d.error}. Tandem needs to reach github.com for this page.</div>}
          {d.loading && (
            <div className="panel" style={{ marginBottom: 14 }}>
              <Meter progress label={`Reading the script list from GitHub and community-scripts.org (${d.done} of ${d.total || '…'})`} value={d.total ? (d.done / d.total) * 100 : 3} />
            </div>
          )}
          <div className="toolbar">
            <div className="seg" role="group" aria-label="Kind">
              {[['all', `Everything ${all.length}`], ['ct', `LXC containers ${all.filter((i) => i.kind === 'ct').length}`], ['vm', `Virtual machines ${all.filter((i) => i.kind === 'vm').length}`]].map(([id, label]) => (
                <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)}>{label}</button>
              ))}
            </div>
            {d.extras && (
              <div className="seg" role="group" aria-label="Order">
                {[['category', 'By category'], ['popular', 'Popular'], ['added', 'Newest'], ['updated', 'Updated'], ['least', 'Least installed'], ['az', 'Name']].map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={order === id} onClick={() => setOrder(id)}>{label}</button>
                ))}
              </div>
            )}
            <Search value={q} onChange={setQ} placeholder="Search apps" />
          </div>
          {!d.loading && !d.extras && d.extrasError && <p className="muted small">Sorting by category, installs and date is missing for now: Tandem could not read those details from community-scripts.org ({d.extrasError}). It tries again within the hour.</p>}
          {topTags.length > 0 && (
            <div className="tag-row">
              <button type="button" className={`chip ${tag === '' ? 'on' : ''}`} onClick={() => setTag('')}>All topics</button>
              {topTags.map((t) => (
                <button key={t} type="button" className={`chip ${tag === t ? 'on' : ''}`} onClick={() => setTag(tag === t ? '' : t)}>{t}</button>
              ))}
            </div>
          )}
          <Loading state={st}>
            {rows.length === 0 ? (
              <div className="empty"><strong>{all.length ? 'Nothing matches' : d.loading ? 'Loading the catalog…' : 'The catalog is empty'}</strong>{all.length ? 'Try another search or topic.' : ''}</div>
            ) : (
              <>
                {browsing && d.extras && popular.length > 0 && (
                  <>
                    <div className="script-sec"><b>Most installed in the last 30 days</b><span className="muted small">as counted by community-scripts.org</span></div>
                    <div className="script-grid one-row">{popular.map((it) => card(it))}</div>
                  </>
                )}
                {browsing && d.extras && fresh.length > 0 && (
                  <>
                    <div className="script-sec"><b>Recently added</b></div>
                    <div className="script-grid one-row">{fresh.map((it) => card(it))}</div>
                  </>
                )}
                {browsing && d.extras && <div className="script-sec"><b>All {all.length} scripts</b></div>}
                {groups ? groups.map((g) => (
                  <React.Fragment key={g.name}>
                    <div className="script-sec"><b>{g.name}</b><span className="muted small">{g.rows.length}</span></div>
                    <div className="script-grid">{g.rows.map((it) => card(it))}</div>
                  </React.Fragment>
                )) : <div className="script-grid">{rows.map((it) => card(it))}</div>}
              </>
            )}
          </Loading>
          <p className="muted small" style={{ marginTop: 18 }}>Scripts come from github.com/{d.repo || 'community-scripts/ProxmoxVE'} (MIT license). Tandem is not affiliated with that project.{d.fetchedAt ? ` List read ${new Date(d.fetchedAt).toLocaleString()}.` : ''}</p>
        </>
      )}
    </Page>
  );
}
