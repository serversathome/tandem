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
    <div className="theme-toggle" role="group" aria-label="Colour theme">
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
  ['signal', 'Colours: by measurement'],
  ['platform', 'Colours: by platform'],
  ['health', 'Colours: by health level'],
  ['ember', 'Colours: ember only'],
];
function PalettePick() {
  const [pal, setPal] = useState(() => localStorage.getItem('tandem-palette') || 'signal');
  useEffect(() => {
    document.documentElement.dataset.palette = pal;
    localStorage.setItem('tandem-palette', pal);
  }, [pal]);
  return (
    <select className="palette-pick" value={pal} onChange={(e) => setPal(e.target.value)} aria-label="Colour palette">
      {PALETTES.map(([id, label]) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </select>
  );
}

function NavGroup({ cls, title, items, route }) {
  return (
    <div className={`nav-group ${cls}`}>
      <div className="nav-head">
        <span className="swatch" style={{ background: cls === 'tn' ? 'var(--warm)' : 'var(--accent)' }} />
        {title}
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
  useEffect(() => {
    getStatus().then(setStatus, (e) => setErr(e.message));
  }, []);

  if (err) return <div className="main"><div className="error-box" style={{ whiteSpace: 'pre-wrap' }}>{err}</div></div>;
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
            {hasPve && <NavGroup cls="pve" title="Proxmox" items={PVE_NAV} route={route} />}
            {hasTn && <NavGroup cls="tn" title="TrueNAS" items={tnNav} route={route} />}
            {!hasTn && hasDocker && <NavGroup cls="tn" title="Docker" items={[['/docker', 'Apps']]} route={route} />}
            <div className="rail-foot">
              <PalettePick />
              <ThemeToggle />
              <span className="muted small">v{status.version}</span>
            </div>
          </aside>
          <main className="main">
            {status.demo && (
              <div className="banner">
                <strong>Demo mode.</strong> Everything on screen is sample data and nothing you do here touches a real server.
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
