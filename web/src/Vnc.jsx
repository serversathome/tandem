import React, { useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc/core/rfb.js';
import { pve, serverOf } from './api.js';

/* The screen of a Proxmox virtual machine, inside Tandem. The browser asks Proxmox (through
   Tandem) for a one-time screen ticket, then talks the VNC protocol over a websocket that
   Tandem's server relays to Proxmox with its API token. Nothing needs to be logged in to
   Proxmox in this browser. */
export default function Vnc({ node, kind = 'qemu', vmid }) {
  const box = useRef(null);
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
  return (
    <div className="term">
      <div className={`tty-status ${state.phase}`}>
        {state.phase === 'connecting' && 'Connecting to the screen…'}
        {state.phase === 'open' && 'Connected. Click the screen to type in it. Closing this window only closes the view; the machine keeps running.'}
        {(state.phase === 'closed' || state.phase === 'error') && state.message}
      </div>
      <div className="vnc-box" ref={box} />
      <div className="page-actions" style={{ marginTop: 10 }}>
        <button type="button" className="btn sm" disabled={state.phase !== 'open'} onClick={() => rfbRef.current && rfbRef.current.sendCtrlAltDel()}>Send Ctrl+Alt+Del</button>
        <button type="button" className="btn sm" disabled={state.phase !== 'open'} onClick={() => rfbRef.current && rfbRef.current.focus()}>Give it the keyboard</button>
      </div>
    </div>
  );
}
