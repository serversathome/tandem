import React, { useEffect, useState } from 'react';
import { bytes, when } from '../format.js';
import { Btn, Status } from '../ui.jsx';

// Look inside a backup on a Proxmox Backup Server and take single files or folders out
// of it, without restoring the whole machine. Proxmox VE does the reading; for a virtual
// machine it starts a small helper machine to open the disk, which takes a moment.
const b64 = (s) => btoa(unescape(encodeURIComponent(s)));
const KIND = { d: 'Folder', f: 'File', l: 'Link', v: 'Disk or archive', h: 'Link', c: 'Device', b: 'Device', p: 'Pipe', s: 'Socket' };

export function BrowseBackup({ pve, server, node, storage, volid, isVm, canDownload }) {
  const [trail, setTrail] = useState([{ text: 'Backup', filepath: b64('/') }]);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const here = trail[trail.length - 1];
  useEffect(() => {
    let alive = true;
    setRows(null);
    setError('');
    pve.get(`/nodes/${node}/storage/${storage}/file-restore/list`, { volume: volid, filepath: here.filepath }).then(
      (list) => alive && setRows((list || []).sort((a, b) => (a.leaf ? 1 : 0) - (b.leaf ? 1 : 0) || String(a.text).localeCompare(String(b.text), undefined, { numeric: true }))),
      (e) => alive && (setRows([]), setError(e.message))
    );
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here.filepath]);
  const url = (e) => `/api/restore-file?server=${encodeURIComponent(server)}&node=${encodeURIComponent(node)}&storage=${encodeURIComponent(storage)}&volume=${encodeURIComponent(volid)}&filepath=${encodeURIComponent(e.filepath)}&name=${encodeURIComponent(e.type === 'd' ? `${e.text}.zip` : e.text)}`;
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>Go into folders to find what you need, then download a file, or a whole folder as a zip. Nothing in the backup or on the machine is changed.{isVm ? ' For a virtual machine Proxmox starts a small helper machine to open its disk, so the first step into a disk can take a minute.' : ''}</p>
      <div className="crumb" style={{ marginBottom: 10 }}>
        {trail.map((t, k) => (
          <span key={k}>
            {k > 0 && <span className="muted"> / </span>}
            {k < trail.length - 1 ? <a href="#" onClick={(ev) => { ev.preventDefault(); setTrail(trail.slice(0, k + 1)); }}>{t.text}</a> : <b>{t.text}</b>}
          </span>
        ))}
      </div>
      {error && <div className="banner bad" style={{ marginBottom: 10 }}>{error}</div>}
      {rows == null ? <p className="muted">{isVm && trail.length > 1 ? 'Opening the disk. The first time takes up to a minute…' : 'Reading…'}</p> : (
        <div className="table-wrap" style={{ maxHeight: '55vh', overflow: 'auto' }}>
          <table className="t">
            <thead><tr><th>Name</th><th>Kind</th><th className="r">Size</th><th>Changed</th><th /></tr></thead>
            <tbody>
              {rows.length === 0 && !error && <tr><td colSpan={5} className="muted">Nothing in here.</td></tr>}
              {rows.map((e) => (
                <tr key={e.filepath} className={e.leaf ? '' : 'click'} onClick={e.leaf ? undefined : () => setTrail([...trail, { text: e.text, filepath: e.filepath }])}>
                  <td className="name">{e.text}</td>
                  <td>{e.leaf ? KIND[e.type] || 'File' : e.type === 'v' ? <Status tone="off">{KIND.v}</Status> : 'Folder'}</td>
                  <td className="num r">{e.size != null && e.type !== 'd' ? bytes(e.size) : ''}</td>
                  <td>{e.mtime ? when(e.mtime) : ''}</td>
                  <td className="r">{canDownload && (e.type === 'f' || e.type === 'd') ? <Btn sm onClick={() => { window.location.href = url(e); }} title={e.type === 'd' ? 'Everything inside this folder, as one zip file' : 'Save this file to your computer'}>{e.type === 'd' ? 'Download as zip' : 'Download'}</Btn> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
