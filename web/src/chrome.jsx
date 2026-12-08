import React, { useEffect, useState } from 'react';

/* Theme "chrome": the frame around Tandem that gives each theme its
   personality (top bars, docks, taskbars, window title bars). Everything is
   drawn with CSS and simple shapes; no vendor artwork is used. */

/* ---------- which skin is active (kept in sync with the Theme dialog) ---------- */
export function setSkin(id) {
  document.documentElement.dataset.skin = id;
  localStorage.setItem('tandem-skin', id);
  window.dispatchEvent(new Event('tandem-skin'));
}
export function useSkin() {
  const [skin, set] = useState(() => document.documentElement.dataset.skin || 'glass');
  useEffect(() => {
    const on = () => set(document.documentElement.dataset.skin || 'glass');
    window.addEventListener('tandem-skin', on);
    return () => window.removeEventListener('tandem-skin', on);
  }, []);
  return skin;
}

/* ---------- icons ---------- */
const PATHS = {
  overview: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
  guests: 'M3 5h18v11H3zM8 20h8M12 16v4',
  storage: 'M4 6c0-1.700 3.600-3 8-3s8 1.300 8 3v12c0 1.700-3.600 3-8 3s-8-1.300-8-3zM4 6c0 1.700 3.600 3 8 3s8-1.300 8-3M4 12c0 1.700 3.600 3 8 3s8-1.300 8-3',
  backups: 'M12 7v5l3 2M4.500 9A8 8 0 1 1 4 12M4 5v4h4',
  tasks: 'M8 6h12M8 12h12M8 18h12M4 6h.010M4 12h.010M4 18h.010',
  node: 'M4 4h16v6H4zM4 14h16v6H4zM7.500 7h.010M7.500 17h.010',
  pools: 'M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4',
  datasets: 'M4 5h16v4H4zM4 10h16v4H4zM4 15h16v4H4z',
  files: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  shares: 'M5 10h4v4H5zM15 4h4v4h-4zM15 16h4v4h-4zM9 11l6-4M9 13l6 4',
  protection: 'M12 3l8 3v6c0 5-3.400 8-8 9-4.600-1-8-4-8-9V6z',
  apps: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  machines: 'M12 3l8 4.500v9L12 21l-8-4.500v-9zM4 7.500l8 4.500 8-4.500M12 12v9',
  cron: 'M12 7v5l3 3M12 3a9 9 0 1 0 .010 0',
  network: 'M12 3a9 9 0 1 0 .010 0M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  services: 'M4 8h10M18 8h2M14 6v4M4 16h2M10 16h10M6 14v4',
  alerts: 'M6 16v-5a6 6 0 1 1 12 0v5l2 2H4zM10 20h4',
  system: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  theme: 'M12 3a9 9 0 1 0 0 18c1.200 0 2-.800 2-1.800 0-1-.800-1.400-.800-2.400s.800-1.700 2-1.700h2.100c2.100 0 3.700-1.700 3.700-3.900C21 6.600 17 3 12 3zM7.500 11h.010M10.500 7.500h.010M15 8h.010',
};
export function Ico({ name, size = 18 }) {
  return (
    <svg className="ico" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.800" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name] || PATHS.overview} />
    </svg>
  );
}

export function Clock({ withDate }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 20000);
    return () => clearInterval(id);
  }, []);
  const time = now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return <span className="clock">{withDate ? `${now.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}  ${time}` : time}</span>;
}

// Tandem's mark: one tile split in two, a screen on the orange half (the machines
// Proxmox runs) and a disk stack on the blue half (the storage TrueNAS keeps).
export function Mark({ size = 26 }) {
  return (
    <svg className="mark" viewBox="0 0 32 32" width={size} height={size} style={{ borderRadius: '22%', flex: 'none', display: 'block' }} aria-hidden="true">
      <path d="M0 0h32L0 32z" fill="#FF7E3C" />
      <path d="M32 0v32H0z" fill="#198AC8" />
      <g fill="none" stroke="#fff" strokeWidth="2.200" strokeLinecap="round" strokeLinejoin="round">
        <rect x="4" y="4.500" width="12.600" height="8.600" rx="1.600" />
        <path d="M8 16.200h4.600M10.300 13.100v3.100" />
        <ellipse cx="22.500" cy="17.300" rx="5.500" ry="2.300" />
        <path d="M17 17.300v8.300c0 1.300 2.500 2.300 5.500 2.300s5.500-1 5.500-2.300v-8.300M17 21.400c0 1.300 2.500 2.300 5.500 2.300s5.500-1 5.500-2.300" />
      </g>
    </svg>
  );
}
const Rings = () => <Mark size={17} />;

/* ---------- top of the screen ---------- */
export function TopChrome({ skin, title, section, openTheme }) {
  if (skin === 'unifi') {
    return (
      <div className="chrome-top unifi-top">
        <div className="u-tabs">
          <a className="u-tab" href="#/"><span className="u-dot" />Home</a>
          <span className="u-tab on"><span className="u-app"><Rings /></span>{section}</span>
        </div>
        <div className="u-word">Tandem</div>
        <div className="u-right">
          <button type="button" className="u-icon" onClick={openTheme} aria-label="Theme" title="Theme"><Ico name="theme" size={17} /></button>
          <span className="u-avatar" aria-hidden="true" />
        </div>
      </div>
    );
  }
  if (skin === 'gnome') {
    return (
      <div className="chrome-top gnome-top">
        <span className="g-activities"><i /><i className="s" /></span>
        <Clock withDate />
        <span className="g-status">
          <button type="button" onClick={openTheme} aria-label="Theme" title="Theme"><Ico name="theme" size={15} /></button>
          <Ico name="network" size={15} />
          <span className="g-power" />
        </span>
      </div>
    );
  }
  if (skin === 'macos') {
    return (
      <div className="chrome-top mac-top">
        <span className="m-left">
          <span className="m-logo"><Rings /></span>
          <b>Tandem</b>
          <span>File</span><span>Edit</span><span>View</span><span>Go</span><span>Window</span><span>Help</span>
        </span>
        <span className="m-right">
          <button type="button" onClick={openTheme} aria-label="Theme" title="Theme"><Ico name="theme" size={15} /></button>
          <Ico name="network" size={15} />
          <Clock withDate />
        </span>
      </div>
    );
  }
  return null;
}

/* ---------- the bar inside the window (title bars, header bars) ---------- */
export function WindowBar({ skin, title, section, route }) {
  if (skin === 'gnome') {
    return (
      <div className="winbar gnome-bar">
        <span />
        <b>{title}</b>
        <span className="g-ctl"><i className="min" /><i className="max" /><i className="close" /></span>
      </div>
    );
  }
  if (skin === 'macos') {
    return (
      <div className="winbar mac-bar">
        <span className="m-nav"><i>‹</i><i>›</i></span>
        <b>{title}</b>
        <span className="m-sub">{section}</span>
      </div>
    );
  }
  if (skin === 'xp') {
    return (
      <>
        <div className="xp-title">
          <span className="xp-ticon"><Rings /></span>
          <b>{title} - Tandem</b>
          <span className="xp-ctl"><i className="min" /><i className="max" /><i className="close" /></span>
        </div>
        <div className="xp-menu"><span>File</span><span>Edit</span><span>View</span><span>Favorites</span><span>Tools</span><span>Help</span></div>
        <div className="xp-addr">
          <span className="lbl">Address</span>
          <span className="box"><Ico name="files" size={14} /> Tandem{route === '/' ? '' : route.replace(/\//g, ' \\ ').replace(' \\ pve', ' \\ Proxmox').replace(' \\ tn', ' \\ TrueNAS')}</span>
          <span className="go">Go</span>
        </div>
      </>
    );
  }
  if (skin === 'terminal') {
    return (
      <div className="winbar term-bar">
        <span className="prompt">root@tandem</span>:<span className="path">~</span># show {route === '/' ? 'overview' : route.slice(1).replace(/\//g, ' ')}<i className="cursor" />
      </div>
    );
  }
  return null;
}

/* ---------- bottom of the screen: taskbar, dock, status line ---------- */
export function BottomChrome({ skin, title, route, groups, openTheme }) {
  const [start, setStart] = useState(false);
  useEffect(() => {
    if (!start) return undefined;
    const close = () => setStart(false);
    window.addEventListener('click', close);
    window.addEventListener('hashchange', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('hashchange', close);
    };
  }, [start]);

  if (skin === 'xp') {
    return (
      <>
        {start && (
          <div className="xp-start-menu" onClick={(e) => e.stopPropagation()}>
            <div className="xp-sm-head"><span className="xp-user" />Administrator</div>
            <div className="xp-sm-body">
              <div className="xp-sm-left">
                <a href="#/"><Ico name="overview" /> <b>Overview</b></a>
                {groups[0] && groups[0].items.map(([href, label, icon]) => (
                  <a key={href} href={`#${href}`}><Ico name={icon} /> {label}</a>
                ))}
              </div>
              <div className="xp-sm-right">
                {groups[1] && groups[1].items.map(([href, label, icon]) => (
                  <a key={href} href={`#${href}`}><Ico name={icon} /> {label}</a>
                ))}
                <hr />
                <button type="button" onClick={() => { setStart(false); openTheme(); }}><Ico name="theme" /> Appearance</button>
              </div>
            </div>
            <div className="xp-sm-foot">Tandem</div>
          </div>
        )}
        <div className="chrome-bottom xp-taskbar">
          <button type="button" className={`xp-start ${start ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); setStart((v) => !v); }}>
            <Rings /> start
          </button>
          <span className="xp-task on"><Ico name="files" size={14} /> {title} - Tandem</span>
          <span className="xp-tray"><button type="button" onClick={openTheme} aria-label="Theme" title="Appearance"><Ico name="theme" size={14} /></button><Clock /></span>
        </div>
      </>
    );
  }
  if (skin === 'macos') {
    const items = [['/', 'Overview', 'overview', 'd0'], ...groups.flatMap((g, gi) => g.items.map(([href, label, icon]) => [href, label, icon, `d${gi + 1}`]))];
    return (
      <div className="chrome-bottom mac-dock" role="navigation" aria-label="Dock">
        {items.map(([href, label, icon, tone]) => {
          const on = href === '/' ? route === '/' : route === href || route.startsWith(href + '/');
          return (
            <a key={href} href={`#${href}`} className={`dock-app ${tone} ${on ? 'on' : ''}`} aria-label={label}>
              <span className="tip">{label}</span>
              <span className="tile"><Ico name={icon} size={22} /></span>
            </a>
          );
        })}
        <span className="dock-sep" />
        <button type="button" className="dock-app d3" onClick={openTheme} aria-label="Appearance">
          <span className="tip">Appearance</span>
          <span className="tile"><Ico name="theme" size={22} /></span>
        </button>
      </div>
    );
  }
  if (skin === 'terminal') {
    return (
      <div className="chrome-bottom term-status">
        <span className="t-sess">[tandem]</span>
        <a href="#/" className={route === '/' ? 'on' : ''}>0:overview{route === '/' ? '*' : ''}</a>
        {groups.map((g, i) => {
          const on = route.startsWith(g.prefix);
          return <a key={g.prefix} href={`#${g.items[0][0]}`} className={on ? 'on' : ''}>{i + 1}:{g.title.toLowerCase()}{on ? '*' : ''}</a>;
        })}
        <button type="button" onClick={openTheme}>F2:theme</button>
        <span className="t-right">"{title.toLowerCase()}" <Clock withDate /></span>
      </div>
    );
  }
  return null;
}
