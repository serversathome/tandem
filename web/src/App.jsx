import React, { useEffect, useState } from 'react';
import { getStatus } from './api.js';
import { useHashRoute } from './hooks.js';
import { UIProvider } from './ui.jsx';
import { StatusCtx } from './ctx.js';
import Overview from './pages/Overview.jsx';
import * as P from './pages/pve.jsx';
import * as T from './pages/tn.jsx';
import { DockerApps } from './pages/docker.jsx';

const PVE_NAV = [
  ['/pve/guests', 'Virtual machines & containers'],
  ['/pve/storage', 'Storage'],
  ['/pve/backups', 'Backups'],
  ['/pve/tasks', 'Activity'],
  ['/pve/node', 'Host & updates'],
];
const TN_NAV = [
  ['/tn/storage', 'Pools & disks'],
  ['/tn/datasets', 'Datasets & snapshots'],
  ['/tn/files', 'Files'],
  ['/tn/shares', 'Shares'],
  ['/tn/protection', 'Data protection'],
  ['/tn/apps', 'Apps'],
  ['/tn/services', 'Services'],
  ['/tn/alerts', 'Alerts'],
  ['/tn/system', 'System & updates'],
];

function resolve(route) {
  const seg = route.split('/').filter(Boolean).map(decodeURIComponent);
  const [a, b, ...rest] = seg;
  if (!a) return <Overview />;
  if (a === 'pve') {
    if (b === 'guests') return <P.Guests />;
    if (b === 'guest') return <P.Guest node={rest[0]} kind={rest[1]} vmid={rest[2]} />;
    if (b === 'storage' && rest.length) return <P.StorageContent node={rest[0]} storage={rest[1]} />;
    if (b === 'storage') return <P.Storage />;
    if (b === 'backups') return <P.Backups />;
    if (b === 'tasks') return <P.Tasks />;
    if (b === 'node') return <P.Node />;
  }
  if (a === 'tn') {
    if (b === 'storage') return <T.Pools />;
    if (b === 'datasets') return <T.Datasets />;
    if (b === 'snapshots') return <T.Snapshots dataset={rest.join('/')} />;
    if (b === 'files') return <T.Files path={rest.join('/')} />;
    if (b === 'shares') return <T.Shares />;
    if (b === 'protection') return <T.Protection />;
    if (b === 'apps' || b === 'docker') return <DockerApps scope="tn" />;
    if (b === 'services') return <T.Services />;
    if (b === 'alerts') return <T.Alerts />;
    if (b === 'system') return <T.System />;
  }
  if (a === 'docker') return <DockerApps scope="" />;
  return (
    <div className="empty">
      <strong>Page not found</strong>
      <a href="#/">Back to the overview</a>
    </div>
  );
}

function ThemeToggle() {
  const [theme, setTheme] = useState(() => localStorage.getItem('tandem-theme') || 'auto');
  useEffect(() => {
    if (theme === 'auto') {
      delete document.documentElement.dataset.theme;
      localStorage.removeItem('tandem-theme');
    } else {
      document.documentElement.dataset.theme = theme;
      localStorage.setItem('tandem-theme', theme);
    }
  }, [theme]);
  return (
    <div className="theme-toggle" role="group" aria-label="Color theme">
      {[
        ['light', 'Light'],
        ['auto', 'Auto'],
        ['dark', 'Dark'],
      ].map(([id, label]) => (
        <button key={id} type="button" aria-pressed={theme === id} onClick={() => setTheme(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

const PALETTES = [
  ['health', 'Colors: by health level'],
  ['signal', 'Colors: by measurement'],
  ['platform', 'Colors: by platform'],
  ['ember', 'Colors: ember only'],
];
function PalettePick() {
  const [pal, setPal] = useState(() => localStorage.getItem('tandem-palette') || 'health');
  useEffect(() => {
    document.documentElement.dataset.palette = pal;
    localStorage.setItem('tandem-palette', pal);
  }, [pal]);
  return (
    <select className="palette-pick" value={pal} onChange={(e) => setPal(e.target.value)} aria-label="Color palette">
      {PALETTES.map(([id, label]) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </select>
  );
}

const PLATFORM_ICON = {
  pve: (
    <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true"><rect x="3" y="3" width="9" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="1.8" /><rect x="8" y="8" width="9" height="9" rx="2" fill="currentColor" /></svg>
  ),
  tn: (
    <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true"><ellipse cx="10" cy="5.5" rx="6.5" ry="2.6" fill="currentColor" /><path d="M3.5 5.5v9c0 1.4 2.9 2.6 6.5 2.6s6.5-1.2 6.5-2.6v-9M3.5 10c0 1.4 2.9 2.6 6.5 2.6s6.5-1.2 6.5-2.6" fill="none" stroke="currentColor" strokeWidth="1.7" /></svg>
  ),
};
const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

function NavGroup({ cls, title, sub, items, route }) {
  return (
    <div className={`nav-group ${cls}`}>
      <div className="nav-head">
        <span className="plat-badge">{PLATFORM_ICON[cls]}</span>
        <span className="plat-name">
          <b>{title}</b>
          {sub && <i>{sub}</i>}
        </span>
      </div>
      <nav className="nav">
        {items.map(([href, label]) => {
          const base = href.replace(/s$/, '');
          const on = route === href || route.startsWith(href + '/') || (href !== '/' && route.startsWith(base + '/')) || (href === '/tn/datasets' && route.startsWith('/tn/snapshots'));
          return (
            <a key={href} href={`#${href}`} className={on ? 'on' : ''}>
              {label}
            </a>
          );
        })}
      </nav>
    </div>
  );
}

export default function App() {
  const route = useHashRoute();
  const [status, setStatus] = useState(null);
  const [err, setErr] = useState(null);
  const [hideUpdate, setHideUpdate] = useState(false);
  useEffect(() => {
    const load = () =>
      getStatus().then(
        (st) => {
          setStatus(st);
          if (st.update && st.update.latest && localStorage.getItem('tandem-hide-update') === st.update.latest) setHideUpdate(true);
        },
        (e) => setErr((old) => old || e.message)
      );
    load();
    // Re-check now and then so a long-open tab still learns about new versions.
    const id = setInterval(() => !document.hidden && load(), 30 * 60 * 1000);
    return () => clearInterval(id);
  }, []);

  if (err && !status) return <div className="main"><div className="error-box" style={{ whiteSpace: 'pre-wrap' }}>{err}</div></div>;
  if (!status) return <div className="main loading">Loading…</div>;

  const hasPve = status.proxmox.configured;
  const hasTn = status.truenas.configured;
  const hasDocker = status.docker && status.docker.configured;
  const tnNav = TN_NAV;
  const blocked = (route.startsWith('/pve') && !hasPve) || (route.startsWith('/tn') && !hasTn && !((route === '/tn/docker' || route === '/tn/apps') && hasDocker));

  return (
    <StatusCtx.Provider value={status}>
      <UIProvider>
        <div className="shell">
          <aside className="rail">
            <a className="brand" href="#/" style={{ textDecoration: 'none' }}>
              <span className="brand-rings" aria-hidden="true">
                <i />
                <i />
              </span>
              <span className="brand-mark">Tandem</span>
            </a>
            <nav className="nav">
              <a href="#/" className={route === '/' ? 'on' : ''}>
                Overview
              </a>
            </nav>
            {hasPve && <NavGroup cls="pve" title="Proxmox" sub={hostOf(status.proxmox.url)} items={PVE_NAV} route={route} />}
            {hasTn && <NavGroup cls="tn" title="TrueNAS" sub={hostOf(status.truenas.url)} items={tnNav} route={route} />}
            {!hasTn && hasDocker && <NavGroup cls="tn" title="Docker" items={[['/docker', 'Apps']]} route={route} />}
            <div className="rail-foot">
              <PalettePick />
              <ThemeToggle />
              {status.update && status.update.available ? (
                <a className="update-pill" href={status.update.url || '#'} target="_blank" rel="noreferrer noopener" title={`You are running ${status.version}. Open the release page.`}>
                  Update to {status.update.latest}
                </a>
              ) : (
                <span className="muted small" title={status.update && status.update.checked ? 'Up to date as of the last check' : undefined}>v{status.version}</span>
              )}
            </div>
          </aside>
          <main className="main">
            {status.demo && (
              <div className="banner">
                <strong>Demo mode.</strong> Everything on screen is sample data and nothing you do here touches a real server.
              </div>
            )}
            {status.update && status.update.available && !hideUpdate && (
              <div className="banner update">
                <span>
                  <strong>Tandem {status.update.latest} is available.</strong> You are running {status.version}. Pull the new image and recreate the container to update.
                </span>
                <span className="page-actions">
                  {status.update.url && <a className="btn sm" href={status.update.url} target="_blank" rel="noreferrer noopener">What's new</a>}
                  <button type="button" className="btn sm" onClick={() => { localStorage.setItem('tandem-hide-update', status.update.latest); setHideUpdate(true); }}>Dismiss</button>
                </span>
              </div>
            )}
            {status.readOnly && (
              <div className="banner">
                <strong>Read-only mode.</strong> You can look at everything, but actions are switched off (READ_ONLY=true).
              </div>
            )}
            {status.proxmox.problem && <div className="banner bad"><strong>Proxmox:</strong> {status.proxmox.problem}</div>}
            {status.docker && status.docker.problem && <div className="banner bad"><strong>Docker:</strong> {status.docker.problem}</div>}
            {status.truenas.problem && <div className="banner bad"><strong>TrueNAS:</strong> {status.truenas.problem}</div>}
            {blocked ? (
              <div className="empty">
                <strong>This server is not connected</strong>
                Add its URL and API key to the container's environment variables, then restart Tandem.
              </div>
            ) : (
              <React.Fragment key={route}>{resolve(route)}</React.Fragment>
            )}
          </main>
        </div>
      </UIProvider>
    </StatusCtx.Provider>
  );
}
