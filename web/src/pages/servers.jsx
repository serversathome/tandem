import React, { useContext, useState } from 'react';
import { serverAction } from '../api.js';
import { StatusCtx } from '../ctx.js';
import { Btn, Page, Section, Status, Table, useUI } from '../ui.jsx';
import { Chk, F, Txt } from './VmWizard.jsx';

const KIND = { pve: 'Proxmox', tn: 'TrueNAS' };

// Where to get the key, step by step, for someone who has never done it.
const STEPS = {
  pve: [
    <>Open your Proxmox web page and choose <b>Datacenter</b> in the tree on the left.</>,
    <>Go to <b>Permissions</b>, then <b>API Tokens</b>, and click <b>Add</b>.</>,
    <>User: <b>root@pam</b>. Token ID: <b>tandem</b>. Untick <b>Privilege Separation</b> so the token may do what the user may. Click <b>Add</b>.</>,
    <>Proxmox shows the <b>Token ID</b> and the <b>Secret</b> once. Copy both into the boxes below before closing that window.</>,
  ],
  tn: [
    <>Open your TrueNAS web page and click the <b>user icon</b> at the top right.</>,
    <>Choose <b>My API Keys</b>, then <b>Add</b>.</>,
    <>Name it <b>tandem</b> and click <b>Save</b>.</>,
    <>TrueNAS shows the key once. Copy it into the box below, along with the name of the user you are signed in as.</>,
  ],
};

function ServerForm({ kind, old, hasDocker, close }) {
  const [v, setV] = useState({
    name: old ? old.name : '',
    url: old ? old.url : '',
    tokenId: '',
    secret: '',
    apiKey: '',
    username: old ? old.username : '',
    docker: old ? old.docker : false,
    configCopies: old ? !!old.configCopies : true,
    rootPassword: '',
    verifyTls: old ? old.verifyTls : false,
  });
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState(null);
  const set = (k) => (val) => { setV((s) => ({ ...s, [k]: val })); setResult(null); };
  const body = () => {
    const b = { id: old && old.id, kind, name: v.name, url: v.url, verifyTls: v.verifyTls };
    if (kind === 'pve') {
      // people paste either the two parts or the whole "user@realm!name=secret"
      const id = v.tokenId.trim();
      const sec = v.secret.trim();
      b.token = id.includes('=') ? id : id && sec ? `${id}=${sec}` : '';
      if (!old && v.rootPassword) b.rootPassword = v.rootPassword;
    } else {
      b.apiKey = v.apiKey.trim();
      b.username = v.username.trim();
      b.docker = v.docker;
      b.configCopies = v.configCopies;
    }
    return b;
  };
  const run = async (action) => {
    setBusy(action);
    setResult(null);
    try {
      const r = await serverAction(action, body());
      if (action === 'test') setResult({ ok: true, text: `Connected. ${KIND[kind]} ${r.version || ''}${r.detail ? ` · ${r.detail}` : ''}` });
      else close(r);
    } catch (e) {
      setResult({ ok: false, text: e.message });
    }
    setBusy('');
  };
  const keep = old ? 'Leave empty to keep the one already saved' : '';
  return (
    <>
      <div className="dlg-body">
        <h2>{old ? `Change ${old.name}` : `Add a ${KIND[kind]} server`}</h2>
        {!old && (
          <div className="setup-steps">
            <div className="panel-title">First, create a key on the server</div>
            <ol>{STEPS[kind].map((s, i) => <li key={i}>{s}</li>)}</ol>
          </div>
        )}
        <div className="wiz-grid">
          <F label="Address" help={kind === 'pve' ? 'What you type to open Proxmox, for example https://192.168.1.10:8006' : 'What you type to open TrueNAS. It must start with https, for example https://192.168.1.20'}>
            <Txt value={v.url} onChange={set('url')} placeholder={kind === 'pve' ? 'https://192.168.1.10:8006' : 'https://192.168.1.20'} autoFocus={!old} />
          </F>
          <F label="Name" help="What Tandem calls this server. Leave empty to use its address.">
            <Txt value={v.name} onChange={set('name')} placeholder={kind === 'pve' ? 'pve' : 'truenas'} />
          </F>
          {kind === 'pve' ? (
            <>
              <F label="Token ID" help={keep || 'Looks like root@pam!tandem'}>
                <Txt value={v.tokenId} onChange={set('tokenId')} placeholder="root@pam!tandem" />
              </F>
              <F label="Secret" help={keep || 'The long code Proxmox showed once'}>
                <input type="password" value={v.secret} autoComplete="off" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" onChange={(e) => set('secret')(e.target.value)} />
              </F>
            </>
          ) : (
            <>
              <F label="API key" help={keep || 'The key TrueNAS showed once'}>
                <input type="password" value={v.apiKey} autoComplete="off" placeholder="1-xxxxxxxxxxxxxxxxxxxxxxxx" onChange={(e) => set('apiKey')(e.target.value)} />
              </F>
              <F label="User the key belongs to" help="For example truenas_admin or root. Needed from TrueNAS 28, harmless before.">
                <Txt value={v.username} onChange={set('username')} placeholder="truenas_admin" />
              </F>
            </>
          )}
        </div>
        {kind === 'pve' && !old && (
          <div className="setup-steps" style={{ marginTop: 6 }}>
            <div className="panel-title">Optional: let Tandem open shells and install updates</div>
            <p style={{ margin: '6px 0 10px' }}>Proxmox does not let an API token open a root shell or install updates. Type this server's <b>root password</b> once and Tandem adds its own key to the server, then forgets the password. After that the script library, the host shell and updates work without signing in. You can also do this later from the Servers page.</p>
            <input type="password" value={v.rootPassword} autoComplete="new-password" placeholder="root password (optional, used once, never saved)" onChange={(e) => set('rootPassword')(e.target.value)} style={{ width: '100%' }} />
          </div>
        )}
        {kind === 'tn' && hasDocker && (
          <Chk checked={v.docker} onChange={set('docker')} label="Tandem is running on this TrueNAS" help="Shows every Docker container on it under Apps, through the Docker socket you mounted. Only one server can be this one." />
        )}
        {kind === 'tn' && (
          <Chk checked={v.configCopies} onChange={set('configCopies')} label="Keep a daily copy of this server's configuration" help="If its boot disk dies, a fresh TrueNAS with this file uploaded is back to how it was. The newest 14 are kept in Tandem's data folder (config-copies). The file contains this server's secrets, so Tandem never offers it for download: collect it from the folder." />
        )}
        <Chk checked={v.verifyTls} onChange={set('verifyTls')} label="Check the server's certificate" help="Leave off unless the server has a certificate your network trusts. Most home servers use a self-signed one, which would be refused." />
        {result && <div className={`banner ${result.ok ? 'good' : 'bad'}`} style={{ marginTop: 12 }}>{result.text}</div>}
        <p className="muted small" style={{ marginTop: 12 }}>The key is stored on the machine running Tandem and is never sent back to a browser. Tandem has no login, so anyone who can open this page can use these servers: keep it on your home network.</p>
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(null)}>Cancel</button>
        <button type="button" className="btn" disabled={!!busy} onClick={() => run('test')}>{busy === 'test' ? 'Testing…' : 'Test connection'}</button>
        <button type="button" className="btn primary" disabled={!!busy} onClick={() => run(old ? 'update' : 'add')}>{busy && busy !== 'test' ? 'Connecting…' : old ? 'Save' : 'Add server'}</button>
      </div>
    </>
  );
}

// Ask for a Proxmox server's root password once and have Tandem install its key there.
// Resolves true when shell access is ready.
export function askShell(ui, server, why) {
  return ui.custom((close) => <ShellSetup server={server} why={why} close={close} />);
}
function ShellSetup({ server, why, close }) {
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      await serverAction('shell-on', null, server.id, { password: pw });
      close(true);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <>
      <div className="dlg-body">
        <h2>Let Tandem into {server.name}'s shell</h2>
        {why && <p>{why}</p>}
        <p className="muted">Proxmox does not let an API token open a root shell or install updates, which is why it keeps asking you to sign in. Type the <b>root password of {server.name}</b> once. Tandem uses it to add its own key to that server and then forgets it: the password is never saved.</p>
        <div className="field">
          <label>Root password of {server.name}</label>
          <input type="password" value={pw} autoFocus autoComplete="new-password" onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && pw && !busy) go(); }} style={{ width: '100%' }} />
          <div className="help">It needs SSH switched on for root on that server, which is how Proxmox is installed.</div>
        </div>
        {error && <div className="banner bad" style={{ marginTop: 12 }}>{error}</div>}
        <p className="muted small" style={{ marginTop: 12 }}>The key is root on that server and is kept in Tandem's data folder next to its API token. Remove it any time from the Servers page.</p>
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(false)}>{why ? 'Not now' : 'Cancel'}</button>
        <button type="button" className="btn primary" disabled={!pw || busy} onClick={go}>{busy ? 'Setting it up…' : 'Set it up'}</button>
      </div>
    </>
  );
}

export function Servers({ add }) {
  const status = useContext(StatusCtx);
  const ui = useUI();
  const hasDocker = !!(status.dockerRaw && status.dockerRaw.configured);
  const open = async (kind, old) => {
    const r = await ui.custom((close) => <ServerForm kind={kind} old={old} hasDocker={hasDocker} close={close} />);
    if (!r) return;
    await status.refresh();
    // A second server of the same kind switches the view to "All servers".
    if (!old) status.select(kind, status.servers.some((x) => x.kind === kind) ? 'all' : r.server.id);
    ui.toast(old ? `${r.server.name} saved` : `${r.server.name} added${r.found && r.found.version ? `: ${KIND[kind]} ${r.found.version}` : ''}`);
    if (r.shellProblem) ui.toast(`${r.server.name} was added, but shell access could not be set up: ${r.shellProblem}`, 'bad');
    if (!old) window.location.hash = '/';
  };
  // "#/servers/add/pve" from the welcome screen opens the form straight away
  React.useEffect(() => {
    if (add === 'pve' || add === 'tn') {
      // Leave the "add" address straight away, so the form cannot open a second
      // time when the page redraws after the server has been saved.
      window.location.hash = '/servers';
      open(add);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [add]);
  const remove = async (s) => {
    const ok = await ui.confirm({
      title: `Remove ${s.name} from Tandem?`,
      body: `Tandem forgets this server and deletes its saved key. Nothing on the ${KIND[s.kind]} itself changes. You can add it again later.`,
      action: 'Remove',
      danger: true,
    });
    if (!ok) return;
    if (await ui.act(() => serverAction('remove', null, s.id), `${s.name} removed`)) status.refresh();
  };
  const shellOn = async (s) => { if (await askShell(ui, s)) status.refresh(); };
  const shellOff = async (s) => {
    const ok = await ui.confirm({ title: `Remove shell access to ${s.name}?`, body: 'Tandem takes its key off that server and forgets it. The script library and host shell go back to asking you to sign in, and Tandem can no longer install updates there.', action: 'Remove', danger: true });
    if (ok && (await ui.act(() => serverAction('shell-off', null, s.id), 'Shell access removed'))) status.refresh();
  };
  const locked = status.demo || status.readOnly;
  return (
    <Page
      title="Servers"
      lede="The Proxmox and TrueNAS servers Tandem looks after. Add as many of each as you have."
      actions={
        <>
          <Btn kind="primary" disabled={locked} onClick={() => open('pve')}>Add Proxmox</Btn>
          <Btn kind="primary" disabled={locked} onClick={() => open('tn')}>Add TrueNAS</Btn>
        </>
      }
    >
      {status.demo && <div className="banner">This is the demo, so its sample servers cannot be changed. In your own install this is where you add yours.</div>}
      <Section title="Connected servers">
        <Table
          rows={status.servers}
          rowKey={(s) => s.id}
          empty="No servers yet"
          emptyHint="Use the buttons above to add your first one."
          onContext={(s, e) => ui.menu(e, [{ label: 'Change', disabled: locked, onClick: () => open(s.kind, s) }, s.kind === 'pve' && (s.shell ? { label: 'Remove shell access', disabled: locked, onClick: () => shellOff(s) } : { label: 'Set up shell access', disabled: locked, onClick: () => shellOn(s) }), '-', { label: 'Remove', danger: true, disabled: locked, onClick: () => remove(s) }])}
          cols={[
            { key: 'name', head: 'Name', cls: 'name', cell: (s) => (<>{s.name}{s.docker && <span className="sub">Tandem runs here (Docker apps shown)</span>}{s.kind === 'tn' && s.configCopies && <span className="sub" style={s.configCopyProblem ? { color: 'var(--bad)' } : undefined}>{s.configCopyProblem ? `Configuration copy failed: ${s.configCopyProblem}` : s.configCopy ? `Configuration copied ${s.configCopy.file.replace('.tar', '')} (${s.configCopy.count} kept)` : 'First configuration copy is on its way'}</span>}</>) },
            { key: 'kind', head: 'Kind', sort: (s) => s.kind, cell: (s) => <span className={`tag kind-${s.kind}`}>{KIND[s.kind]}</span> },
            { key: 'url', head: 'Address', cls: 'mono' },
            { key: 'shell', head: 'Shell access', sort: (s) => (s.shell ? 1 : 0), cell: (s) => (s.kind !== 'pve' ? <span className="muted">Uses its API key</span> : s.shell ? <Status tone="good">Ready</Status> : <Btn sm disabled={locked} onClick={() => shellOn(s)}>Set up</Btn>) },
            { key: 'state', head: 'Status', sort: (s) => (s.problem ? 0 : 1), cell: (s) => (s.problem ? <Status tone="bad"><span style={{ whiteSpace: 'normal' }}>{s.problem}</span></Status> : <Status tone="good">Set up</Status>) },
            {
              key: 'act', head: '', right: true,
              cell: (s) => (
                <div className="row-actions">
                  <Btn sm disabled={locked} onClick={() => open(s.kind, s)}>Change</Btn>
                  <Btn sm kind="danger" disabled={locked} onClick={() => remove(s)}>Remove</Btn>
                </div>
              ),
            },
          ]}
        />
      </Section>
    </Page>
  );
}
