import React, { useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc/core/rfb.js';
import { pve, serverOf } from './api.js';

/* The screen of a Proxmox virtual machine, inside Tandem. The browser asks Proxmox (through
   Tandem) for a one-time screen ticket, then talks the VNC protocol over a websocket that
   Tandem's server relays to Proxmox with its API token. Nothing needs to be logged in to
   Proxmox in this browser. */
const ZOOMS = [['fit', 'Fit'], ['1', '100%'], ['1.5', '150%'], ['2', '200%']];

export default function Vnc({ node, kind = 'qemu', vmid }) {
  const wrap = useRef(null);
  const box = useRef(null);
  // Fit scales the screen into the box; a zoom draws it at that size and the box scrolls. noVNC
  // scales to whatever its element measures, so a zoom is the remote size times the factor.
  const [zoom, setZoom] = useState(() => localStorage.getItem('tandem-vnc-zoom') || 'fit');
  const [fb, setFb] = useState(null);
  const [full, setFull] = useState(false);
  const rfbRef = useRef(null);
  const [state, setState] = useState({ phase: 'connecting' });
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const t = await pve.post(`/nodes/${node}/${kind}/${vmid}/vncproxy`, { websocket: 1 });
        if (dead) return;
        const enc = encodeURIComponent;
        const url = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/api/vnc?node=${enc(node)}&kind=${enc(kind)}&vmid=${enc(vmid)}&port=${enc(t.port)}&ticket=${enc(t.ticket)}&server=${enc(serverOf('pve') || '')}`;
        const rfb = new RFB(box.current, url, { credentials: { password: t.ticket } });
        rfbRef.current = rfb;
        rfb.scaleViewport = true;
        rfb.background = '#000000';
        rfb.addEventListener('connect', () => { setState({ phase: 'open' }); rfb.focus(); });
        rfb.addEventListener('disconnect', (e) => setState((s) => (s.phase === 'error' ? s : { phase: e.detail && e.detail.clean ? 'closed' : 'error', message: e.detail && e.detail.clean ? 'The screen was closed.' : 'Lost the connection to the screen. Shells and screens need ENABLE_SHELL=true and READ_ONLY off.' })));
        rfb.addEventListener('securityfailure', (e) => setState({ phase: 'error', message: `Proxmox refused the screen${e.detail && e.detail.reason ? `: ${e.detail.reason}` : '.'}` }));
      } catch (e) {
        if (!dead) setState({ phase: 'error', message: /demo/i.test(String(e.message)) ? e.message : e.message || 'Could not open the screen.' });
      }
    })();
    return () => {
      dead = true;
      try { if (rfbRef.current) rfbRef.current.disconnect(); } catch {}
      rfbRef.current = null;
    };
  }, [node, kind, vmid]);

  // the remote screen size changes as a machine boots (text console, then a desktop)
  useEffect(() => {
    if (state.phase !== 'open') return undefined;
    const t = setInterval(() => {
      const r = rfbRef.current;
      const w = r && r._fbWidth, h = r && r._fbHeight;
      if (w && h) setFb((o) => (o && o.w === w && o.h === h ? o : { w, h }));
    }, 700);
    return () => clearInterval(t);
  }, [state.phase]);
  useEffect(() => {
    // The Full screen button keeps the keyboard focus when the screen takes over, so typing went
    // nowhere: hand the keyboard back to the machine every time full screen starts or ends.
    const on = () => {
      setFull(document.fullscreenElement === wrap.current);
      setTimeout(() => { if (rfbRef.current) rfbRef.current.focus(); }, 50);
    };
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  // noVNC follows its element growing but not always shrinking back: after every zoom change, once
  // the new size is laid out, have it measure again (switching scaling off and on re-measures).
  useEffect(() => {
    const id = requestAnimationFrame(() => requestAnimationFrame(() => {
      const r = rfbRef.current;
      if (r) { r.scaleViewport = false; r.scaleViewport = true; }
    }));
    return () => cancelAnimationFrame(id);
  }, [zoom, fb && fb.w, fb && fb.h, full]);
  const pickZoom = (z) => { setZoom(z); localStorage.setItem('tandem-vnc-zoom', z); if (rfbRef.current) rfbRef.current.focus(); };
  const toggleFull = () => (document.fullscreenElement ? document.exitFullscreen() : wrap.current.requestFullscreen()).catch(() => {});
  const factor = zoom === 'fit' || !fb ? 0 : Number(zoom);
  const size = factor ? { width: Math.round(fb.w * factor), height: Math.round(fb.h * factor) } : { width: '100%', height: '100%' };
  return (
    <div className={`term vnc-wrap ${full ? 'full' : ''}`} ref={wrap}>
      <div className={`tty-status ${state.phase}`}>
        {state.phase === 'connecting' && 'Connecting to the screen…'}
        {state.phase === 'open' && 'Connected. Click the screen to type in it. Closing this window only closes the view; the machine keeps running.'}
        {(state.phase === 'closed' || state.phase === 'error') && state.message}
      </div>
      <div className="page-actions vnc-actions">
        <button type="button" className="btn sm" disabled={state.phase !== 'open'} onClick={() => rfbRef.current && rfbRef.current.sendCtrlAltDel()}>Send Ctrl+Alt+Del</button>
        <button type="button" className="btn sm" disabled={state.phase !== 'open'} onClick={() => rfbRef.current && rfbRef.current.focus()}>Give it the keyboard</button>
        <div className="seg vnc-zoom" role="group" aria-label="Zoom">
          {ZOOMS.map(([id, label]) => <button key={id} type="button" aria-pressed={zoom === id} onClick={() => pickZoom(id)}>{label}</button>)}
        </div>
        <button type="button" className="btn sm" onClick={toggleFull}>{full ? 'Exit full screen' : 'Full screen'}</button>
      </div>
      <div className={`vnc-box ${factor ? 'zoomed' : ''}`}>
        <div ref={box} style={size} />
      </div>
    </div>
  );
}
