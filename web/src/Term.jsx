import React, { useEffect, useRef, useState } from 'react';
import { serverOf } from './api.js';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

// A terminal window bridged through Tandem's /api/shell websocket.
// params: { target: 'tn' | 'docker' | 'pve', id, node, kind, vmid }
export default function Term({ params }) {
  const box = useRef(null);
  const [state, setState] = useState({ phase: 'connecting', message: '' });

  useEffect(() => {
    const css = getComputedStyle(document.documentElement);
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace',
      fontSize: 13.5,
      scrollback: 5000,
      theme: { background: '#0e0d0c', foreground: '#f6f2ec', cursor: css.getPropertyValue('--accent').trim() || '#ff7e3c', selectionBackground: 'rgba(255,255,255,0.25)' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(box.current);
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const server = params.server || (params.target === 'pve' ? serverOf('pve') : params.target === 'tn' || params.target === 'docker' ? serverOf('tn') : null);
    const ws = new WebSocket(`${proto}://${window.location.host}/api/shell?${new URLSearchParams(server ? { ...params, server } : params)}`);
    ws.binaryType = 'arraybuffer';
    const enc = new TextEncoder();
    const sendSize = () => {
      try {
        fit.fit();
      } catch {}
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    };
    ws.onmessage = (e) => {
      if (typeof e.data === 'string') {
        let m = {};
        try {
          m = JSON.parse(e.data);
        } catch {}
        if (m.type === 'ready') {
          setState({ phase: 'open', message: m.message });
          sendSize();
          term.focus();
        } else if (m.type === 'note') setState((s0) => ({ ...s0, note: m.message }));
        else if (m.type === 'error') setState({ phase: 'error', message: m.message });
        else if (m.type === 'closed') setState((s) => (s.phase === 'error' ? s : { phase: 'closed', message: m.message }));
        return;
      }
      term.write(new Uint8Array(e.data));
    };
    ws.onclose = () => setState((s) => (s.phase === 'open' || s.phase === 'connecting' ? { phase: s.phase === 'connecting' ? 'error' : 'closed', message: s.phase === 'connecting' ? 'Shells are switched off or the connection was refused.' : 'Disconnected' } : s));
    const input = term.onData((d) => ws.readyState === WebSocket.OPEN && ws.send(enc.encode(d)));
    const ro = new ResizeObserver(sendSize);
    ro.observe(box.current);
    return () => {
      ro.disconnect();
      input.dispose();
      ws.close();
      term.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="term">
      <div className={`tty-status ${state.phase}`}>
        {state.phase === 'connecting' && 'Connecting…'}
        {state.phase === 'open' && (state.note || `Connected: ${state.message}. Closing this window ends the session.`)}
        {state.phase === 'closed' && (state.message || 'Session ended')}
        {state.phase === 'error' && state.message}
      </div>
      {/* the padding lives on the outer box, so the terminal measures only the space it really has */}
      <div className="term-box"><div className="term-inner" ref={box} /></div>
    </div>
  );
}
