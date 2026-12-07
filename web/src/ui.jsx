import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

/* ---------- Layout pieces ---------- */

export function Page({ scope, eyebrow, title, lede, actions, crumb, children }) {
  return (
    <div className={scope ? `${scope}-scope` : ''}>
      <header className="page-head">
        <div>
          {crumb && <div className="crumb">{crumb}</div>}
          {eyebrow && <div className={`eyebrow ${scope || ''}`}>{eyebrow}</div>}
          <h1>{title}</h1>
          {lede && <p className="lede">{lede}</p>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

export function Section({ title, hint, actions, children }) {
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}</h2>
        {actions && <div className="page-actions">{actions}</div>}
      </div>
      {hint && <p className="hint">{hint}</p>}
      {children}
    </section>
  );
}

export function Loading({ state, children }) {
  if (state.error && state.data === undefined) return <div className="error-box">{state.error.message}</div>;
  if (state.loading && state.data === undefined) return <div className="loading">Loading…</div>;
  return (
    <>
      {state.error && <div className="error-box">Could not refresh: {state.error.message}</div>}
      {children}
    </>
  );
}

/* ---------- Data display ---------- */

// cols: [{ key, head, cell(row), right, width }]
export function Table({ cols, rows, rowKey, onRow, empty, emptyHint, rowClass, onContext }) {
  if (!rows || rows.length === 0) {
    return (
      <div className="empty">
        <strong>{empty || 'Nothing here yet'}</strong>
        {emptyHint}
      </div>
    );
  }
  return (
    <div className="table-wrap">
      <table className="t">
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.key} className={c.right ? 'r' : ''} style={c.width ? { width: c.width } : undefined}>
                {c.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={rowKey ? rowKey(r) : i} className={`${onRow ? 'click' : ''} ${rowClass ? rowClass(r) : ''}`} onClick={onRow ? () => onRow(r) : undefined} onContextMenu={onContext ? (e) => onContext(r, e) : undefined}>
              {cols.map((c) => (
                <td key={c.key} className={`${c.right ? 'r' : ''} ${c.cls || ''}`} data-label={typeof c.head === 'string' ? c.head : ''}>
                  {c.cell ? c.cell(r) : r[c.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const meterMetric = (label, metric) => {
  if (metric) return metric;
  const l = String(label || '').toLowerCase();
  return /process|load/.test(l) ? 'cpu' : /memory/.test(l) ? 'mem' : /disk|space|storage/.test(l) ? 'disk' : '';
};

export function Meter({ label, value, text, compact, metric }) {
  const v = Math.max(0, Math.min(100, value || 0));
  const tone = v >= 92 ? 'bad' : v >= 80 ? 'warn' : '';
  return (
    <div className={`meter ${tone} ${compact ? 'compact' : ''} m-${meterMetric(label, metric)} ${v >= 60 ? 'lvl-mid' : 'lvl-low'}`} role="meter" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100} aria-label={label || text}>
      <div className="meter-top">
        {label && <span className="lbl">{label}</span>}
        <span className="num">{text != null ? text : `${Math.round(v)}%`}</span>
      </div>
      <div className="meter-bar">
        <i style={{ width: `${v}%` }} />
      </div>
    </div>
  );
}

export function Status({ tone = 'off', children }) {
  return <span className={`status ${tone}`}>{children}</span>;
}

export function Facts({ items }) {
  return (
    <dl className="facts">
      {items
        .filter((x) => x && x[1] != null && x[1] !== '')
        .map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([id, label]) => (
        <button key={id} role="tab" aria-selected={value === id} onClick={() => onChange(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }) {
  return (
    <label className="switch" title={label}>
      <input type="checkbox" checked={!!checked} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked)} onClick={(e) => e.stopPropagation()} />
      <span />
    </label>
  );
}

export function Search({ value, onChange, placeholder }) {
  return (
    <span className="search-wrap">
      <input className="search" type="text" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} aria-label="Search" onKeyDown={(e) => e.key === 'Escape' && onChange('')} />
      {value && (
        <button type="button" className="search-x" aria-label="Clear search" title="Clear" onClick={() => onChange('')}>
          <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
        </button>
      )}
    </span>
  );
}

export function Btn({ kind = '', sm, onClick, children, ...rest }) {
  return (
    <button
      type="button"
      className={`btn ${kind} ${sm ? 'sm' : ''}`}
      onClick={(e) => {
        e.stopPropagation();
        onClick && onClick(e);
      }}
      {...rest}
    >
      {children}
    </button>
  );
}

/* ---------- Dialogs, forms, toasts ---------- */

const Ctx = createContext(null);
export const useUI = () => useContext(Ctx);

function Modal({ wide, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dlg ${wide ? 'wide' : ''}`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {children}
    </dialog>
  );
}

function ConfirmDialog({ spec, done }) {
  const [typed, setTyped] = useState('');
  const ok = !spec.typed || typed.trim() === spec.typed;
  return (
    <Modal onClose={() => done(false)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) done(true);
        }}
      >
        <div className="dlg-body">
          <h2>{spec.title}</h2>
          {spec.body && <p>{spec.body}</p>}
          {spec.warning && <div className="danger-note">{spec.warning}</div>}
          {spec.typed && (
            <div className="field">
              <label htmlFor="confirm-typed">
                Type <span className="mono">{spec.typed}</span> to confirm
              </label>
              <input id="confirm-typed" type="text" autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </div>
          )}
        </div>
        <div className="dlg-foot">
          <button type="button" className="btn" onClick={() => done(false)}>
            Cancel
          </button>
          <button type="submit" className={`btn primary ${spec.danger ? 'danger' : ''}`} disabled={!ok}>
            {spec.action || 'Confirm'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// fields: [{ name, label, type: text|number|select|checkbox, value, options: [[value,label]], help, required, placeholder }]
function FormDialog({ spec, done }) {
  const [vals, setVals] = useState(() => Object.fromEntries(spec.fields.map((f) => [f.name, f.value ?? (f.type === 'checkbox' ? false : '')])));
  const set = (k, v) => setVals((s) => ({ ...s, [k]: v }));
  const missing = spec.fields.some((f) => f.required && (vals[f.name] === '' || vals[f.name] == null));
  return (
    <Modal onClose={() => done(null)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!missing) done(vals);
        }}
      >
        <div className="dlg-body">
          <h2>{spec.title}</h2>
          {spec.body && <p>{spec.body}</p>}
          {spec.fields.map((f, i) =>
            f.type === 'checkbox' ? (
              <div className="field check" key={f.name}>
                <label>
                  <input type="checkbox" checked={!!vals[f.name]} onChange={(e) => set(f.name, e.target.checked)} />
                  <span>
                    {f.label}
                    {f.help && <span className="help" style={{ display: 'block' }}>{f.help}</span>}
                  </span>
                </label>
              </div>
            ) : (
              <div className="field" key={f.name}>
                <label htmlFor={`f-${f.name}`}>{f.label}</label>
                {f.type === 'select' ? (
                  <select id={`f-${f.name}`} value={vals[f.name]} onChange={(e) => set(f.name, e.target.value)}>
                    {f.options.map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={`f-${f.name}`}
                    type={f.type === 'number' ? 'number' : f.type === 'password' ? 'password' : 'text'}
                    autoFocus={i === 0}
                    autoComplete={f.type === 'password' ? 'new-password' : 'off'}
                    min={f.min}
                    placeholder={f.placeholder}
                    value={vals[f.name]}
                    onChange={(e) => set(f.name, e.target.value)}
                  />
                )}
                {f.help && <div className="help">{f.help}</div>}
              </div>
            )
          )}
        </div>
        <div className="dlg-foot">
          <button type="button" className="btn" onClick={() => done(null)}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={missing}>
            {spec.action || 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ViewDialog({ spec, done }) {
  return (
    <Modal wide onClose={() => done()}>
      <div className="dlg-body">
        <h2>{spec.title}</h2>
        {spec.content}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn primary" onClick={() => done()}>
          Close
        </button>
      </div>
    </Modal>
  );
}

export function UIProvider({ children }) {
  const [dialog, setDialog] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [menu, setMenu] = useState(null);
  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(null);
    const key = (e) => e.key === 'Escape' && close();
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', key);
    };
  }, [menu]);

  const open = useCallback(
    (kind, spec) =>
      new Promise((resolve) => {
        setDialog({
          kind,
          spec,
          done: (v) => {
            setDialog(null);
            resolve(v);
          },
        });
      }),
    []
  );
  const toast = useCallback((msg, tone = 'good') => {
    const id = Math.random();
    setToasts((t) => [...t, { id, msg, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'bad' ? 9000 : 4000);
  }, []);
  // Run an action, show the outcome as a toast, return true on success.
  const act = useCallback(
    async (fn, okMsg) => {
      try {
        await fn();
        if (okMsg) toast(okMsg);
        return true;
      } catch (e) {
        toast(e.message || 'Something went wrong', 'bad');
        return false;
      }
    },
    [toast]
  );

  const ui = {
    confirm: (spec) => open('confirm', spec),
    ask: (spec) => open('form', spec),
    view: (spec) => open('view', spec),
    toast,
    act,
    // Right-click menu. items: [{ label, onClick, danger, disabled }] or '-' for a divider.
    menu: (e, items) => {
      const list = items.filter(Boolean);
      if (!list.length) return;
      e.preventDefault();
      e.stopPropagation();
      const w = 230;
      const h = list.length * 34 + 16;
      setMenu({ x: Math.min(e.clientX, window.innerWidth - w - 8), y: Math.min(e.clientY, window.innerHeight - h - 8), items: list });
    },
  };

  return (
    <Ctx.Provider value={ui}>
      {children}
      {dialog && dialog.kind === 'confirm' && <ConfirmDialog spec={dialog.spec} done={dialog.done} />}
      {dialog && dialog.kind === 'form' && <FormDialog spec={dialog.spec} done={dialog.done} />}
      {dialog && dialog.kind === 'view' && <ViewDialog spec={dialog.spec} done={dialog.done} />}
      {menu && (
        <div className="ctx" role="menu" style={{ left: menu.x, top: menu.y }} onContextMenu={(e) => e.preventDefault()}>
          {menu.items.map((it, i) =>
            it === '-' ? (
              <div key={i} className="ctx-sep" />
            ) : (
              <button key={i} type="button" role="menuitem" className={it.danger ? 'danger' : ''} disabled={it.disabled} onClick={() => { setMenu(null); it.onClick && it.onClick(); }}>
                {it.label}
              </button>
            )
          )}
        </div>
      )}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`}>
            {t.msg}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
