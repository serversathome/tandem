import React, { useContext, useState } from 'react';
import { serverAction } from '../api.js';
import { StatusCtx } from '../ctx.js';
import { Btn, Page, Secret, Section, Status, Table, copyText, useUI } from '../ui.jsx';
import { Chk, F, Txt } from './VmWizard.jsx';

const KIND = { pve: 'Proxmox', tn: 'TrueNAS', pbs: 'Proxmox Backup Server' };

// Where to get the key, step by step, for someone who has never done it.
const STEPS = {
  pve: [
    <>Open your Proxmox web page and choose <b>Datacenter</b> in the tree on the left.</>,
    <>Go to <b>Permissions</b>, then <b>API Tokens</b>, and click <b>Add</b>.</>,
    <>User: <b>root@pam</b>. Token ID: <b>tandem</b>. Untick <b>Privilege Separation</b> so the token may do what the user may. Click <b>Add</b>.</>,
    <>Proxmox shows the <b>Token ID</b> and the <b>Secret</b> once. Copy both into the boxes below before closing that window.</>,
  ],
  pbs: [
    <>Open your backup server's web page and go to <b>Configuration</b>, then <b>Access Control</b>.</>,
    <>On the <b>API Token</b> tab click <b>Add</b>. User: <b>root@pam</b>. Token name: <b>tandem</b>. Click <b>Add</b> and copy the <b>Secret</b>: it is shown once.</>,
    <>On the <b>Permissions</b> tab click <b>Add</b>, then <b>API Token Permission</b>. Path: <b>/</b>. API Token: <b>root@pam!tandem</b>. Role: <b>Datastore Admin</b>. Leave <b>Propagate</b> ticked.</>,
    <>Do that step once more with Role <b>Audit</b>. Datastore Admin lets Tandem start and re-time the housekeeping jobs and protect a backup; Audit lets it see everything the backup server does, not only what Tandem started. Tandem never deletes a backup.</>,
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
    sshUsername: kind === 'tn' ? (old ? old.sshUsername || '' : '') : 'root',
    sshPassword: '',
    sshPort: old && old.sshPort ? String(old.sshPort) : '22',
    verifyTls: old ? old.verifyTls : false,
  });
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState(null);
  const set = (k) => (val) => { setV((s) => ({ ...s, [k]: val })); setResult(null); };
  const body = () => {
    const b = { id: old && old.id, kind, name: v.name, url: v.url, verifyTls: v.verifyTls };
    if (kind === 'pve' || kind === 'pbs') {
      // people paste either the two parts or the whole "user@realm!name=secret" (a colon instead of = on a backup server)
      const id = v.tokenId.trim();
      const sec = v.secret.trim();
      b.token = /[=:]\S/.test(id.replace(/^[^!]*!/, '')) ? id : id && sec ? `${id}${kind === 'pbs' ? ':' : '='}${sec}` : '';
      if (kind === 'pve' && !old && v.rootPassword) {
        b.rootPassword = v.rootPassword;
        b.sshUsername = v.sshUsername.trim() || 'root';
        b.sshPort = Number(v.sshPort) || 22;
      }
    } else {
      b.apiKey = v.apiKey.trim();
      b.username = v.username.trim();
      b.sshUsername = v.sshUsername.trim();
      b.sshPort = Number(v.sshPort) || 22;
      if (v.sshPassword) b.sshPassword = v.sshPassword;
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
        <h2>{old ? `Change ${old.name}` : kind === 'pbs' ? 'Add a Proxmox Backup Server' : `Add a ${KIND[kind]} server`}</h2>
        {!old && (
          <section className="form-step">
            <div className="form-step-head"><span className="form-step-n">1</span>Create a key on the server</div>
            <ol className="steps-list">{STEPS[kind].map((s, i) => <li key={i}>{s}</li>)}</ol>
          </section>
        )}
        <section className="form-step">
          <div className="form-step-head">{!old && <span className="form-step-n">2</span>}{old ? 'Connection' : 'Enter it here'}</div>
          <div className="wiz-grid">
            <F label="Address" help={kind === 'pve' ? 'For example https://192.168.1.10:8006. For a cluster, type the address of any one node: Tandem then shows every node, so add it once only.' : kind === 'pbs' ? 'For example https://192.168.1.30:8007' : 'Must start with https, for example https://192.168.1.20'}>
              <Txt value={v.url} onChange={set('url')} placeholder={kind === 'pve' ? 'https://192.168.1.10:8006' : kind === 'pbs' ? 'https://192.168.1.30:8007' : 'https://192.168.1.20'} autoFocus={!old} />
            </F>
            <F label="Name" help="What Tandem calls it. Empty uses the address.">
              <Txt value={v.name} onChange={set('name')} placeholder={kind === 'pve' ? 'pve' : kind === 'pbs' ? 'pbs' : 'truenas'} />
            </F>
            {kind !== 'tn' ? (
              <>
                <F label="Token ID" help={keep || 'Looks like root@pam!tandem'}>
                  <Txt value={v.tokenId} onChange={set('tokenId')} placeholder="root@pam!tandem" />
                </F>
                <F label="Secret" help={keep || (kind === 'pbs' ? 'The long code the backup server showed once' : 'The long code Proxmox showed once')}>
                  <Secret value={v.secret} autoComplete="off" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" onChange={(e) => set('secret')(e.target.value)} />
                </F>
              </>
            ) : (
              <>
                <F label="API key" help={keep || 'The key TrueNAS showed once'}>
                  <Secret value={v.apiKey} autoComplete="off" placeholder="1-xxxxxxxxxxxxxxxxxxxxxxxx" onChange={(e) => set('apiKey')(e.target.value)} />
                </F>
                <F label="User the key belongs to" help="For example truenas_admin or root">
                  <Txt value={v.username} onChange={set('username')} placeholder="truenas_admin" />
                </F>
              </>
            )}
          </div>
        </section>
        <section className="form-step">
          <div className="form-step-head">{!old && <span className="form-step-n">3</span>}Options</div>
          {kind === 'pve' && !old && (
            <div className="wiz-grid">
              <F label="SSH username" help="Defaults to root. Non-root users need passwordless sudo for updates, SMART tests, and scheduled tasks.">
                <Txt value={v.sshUsername} onChange={set('sshUsername')} placeholder="root" />
              </F>
              <F label="SSH password (optional)" help="Lets Tandem open the host shell, run library scripts and install updates. Used once to add Tandem's own key, then forgotten.">
                <Secret value={v.rootPassword} autoComplete="new-password" placeholder="Used once, never saved" onChange={(e) => set('rootPassword')(e.target.value)} />
              </F>
              <F label="SSH port" help="Defaults to 22.">
                <Txt value={v.sshPort} onChange={set('sshPort')} placeholder="22" inputMode="numeric" />
              </F>
            </div>
          )}
          {kind === 'tn' && (
            <div className="wiz-grid">
              <F label="SSH username" help="Optional. Defaults to the API user (or root). Non-root users need passwordless sudo for SSH replication.">
                <Txt value={v.sshUsername} onChange={set('sshUsername')} placeholder={v.username || 'root'} />
              </F>
              <F label="SSH password (optional)" help={keep || 'Used for SSH replication setup if needed.'}>
                <Secret value={v.sshPassword} autoComplete="new-password" placeholder={old ? 'Leave empty to keep saved' : 'Optional'} onChange={(e) => set('sshPassword')(e.target.value)} />
              </F>
              <F label="SSH port" help="Defaults to 22.">
                <Txt value={v.sshPort} onChange={set('sshPort')} placeholder="22" inputMode="numeric" />
              </F>
            </div>
          )}
          {kind === 'tn' && hasDocker && (
            <Chk checked={v.docker} onChange={set('docker')} label="Tandem is running on this TrueNAS" help="Shows its Docker containers under Apps, through the Docker socket you mounted. Only one server can be this one." />
          )}
          {kind === 'tn' && (
            <Chk checked={v.configCopies} onChange={set('configCopies')} label="Keep a daily copy of this server's configuration" help="Upload one to a fresh TrueNAS to get every setting back. The newest 14 are kept in Tandem's data folder, under config-copies. To download one made right now, use Download configuration on the server's Host & updates page." />
          )}
          <Chk checked={v.verifyTls} onChange={set('verifyTls')} label="Check the server's certificate" help="Leave off for a self-signed certificate, which most home servers have." />
        </section>
        {result && <div className={`banner ${result.ok ? 'good' : 'bad'}`} style={{ marginTop: 14 }}>{result.text}</div>}
        <p className="muted small form-note">Keys stay on the machine running Tandem and are never sent back to a browser. Tandem has no login, so keep it on your home network.</p>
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
  const [username, setUsername] = useState('root');
  const [pw, setPw] = useState('');
  const [port, setPort] = useState('22');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [line, setLine] = useState('');
  const [copied, setCopied] = useState('');
  const sshOpts = () => ({ port: Number(port) || 22, username: username.trim() || 'root' });
  const getLine = async () => {
    setBusy(true);
    try { setLine((await serverAction('shell-key', null, server.id)).line); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const check = async () => {
    setBusy(true);
    setError('');
    try {
      await serverAction('shell-check', null, server.id, sshOpts());
      close(true);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      await serverAction('shell-on', null, server.id, { password: pw, ...sshOpts() });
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
        <p className="muted">{server.kind === 'pbs' ? 'A backup server has no way to install updates through its API token.' : 'Proxmox does not let an API token open a root shell or install updates, which is why it keeps asking you to sign in.'} Type the <b>SSH password of {server.name}</b> once. Tandem uses it to add its own key to that server and then forgets it: the password is never saved.</p>
        <div className="wiz-grid">
          <div className="field">
            <label>SSH username</label>
            <Txt value={username} onChange={setUsername} placeholder="root" />
          </div>
          <div className="field">
            <label>SSH password of {server.name}</label>
            <Secret value={pw} autoFocus autoComplete="new-password" onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && pw && !busy) go(); }} style={{ width: '100%' }} />
          </div>
          <div className="field">
            <label>SSH port</label>
            <Txt value={port} onChange={setPort} placeholder="22" inputMode="numeric" />
          </div>
        </div>
        <div className="help" style={{ marginTop: 4 }}>Defaults to user <b>root</b> on port <b>22</b>. Non-root users need passwordless <code>sudo</code> for updates, SMART tests, and scheduled tasks.</div>
        {error && <div className="banner bad" style={{ marginTop: 12 }}>{error}</div>}
        <div className="setup-steps" style={{ marginTop: 14 }}>
          <div className="panel-title">{/did not accept that password/i.test(error) ? 'If the password is right, do it without one' : 'Or without the password'}</div>
          <p style={{ margin: '6px 0 8px' }}>{/did not accept that password/i.test(error) ? `${server.name} is refusing root passwords over SSH, which is normal when it was installed by hand on Debian or inside a container. ` : ''}Tandem can make its key first and give you one line that adds it. Nothing about how {server.name} accepts logins changes, and Tandem never sees a password.</p>
          {!line ? <button type="button" className="btn" disabled={busy} onClick={getLine}>Show me the line</button> : (
            <ol className="steps-roomy">
              <li>Open a shell on {server.name}: its own web page has one (<b>{server.kind === 'pbs' ? 'Administration, then Shell' : 'the node, then Shell'}</b>), or use the console of the machine or container it runs in.</li>
              <li>Paste this one line there and press Enter. It answers <b>Tandem key added</b>.
                <pre className="log" style={{ margin: '6px 0', whiteSpace: 'pre-wrap', wordBreak: 'break-all', userSelect: 'all' }}>{line}</pre>
                <button type="button" className="btn sm" onClick={async () => { setCopied((await copyText(line)) ? 'Copied' : 'Select the line and copy it by hand'); }}>{copied || 'Copy the line'}</button>
              </li>
              <li>Then come back here: <button type="button" className="btn sm primary" style={{ marginLeft: 8 }} disabled={busy} onClick={check}>{busy ? 'Checking…' : 'I pasted it, check now'}</button></li>
            </ol>
          )}
        </div>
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
    if (!old && kind !== 'pbs') status.select(kind, status.servers.some((x) => x.kind === kind) ? 'all' : r.server.id);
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
      lede="The Proxmox and TrueNAS servers Tandem looks after, and optionally your Proxmox Backup Server. Add as many of each as you have."
      actions={
        <>
          <Btn kind="primary" disabled={locked} onClick={() => open('pve')}>Add Proxmox</Btn>
          <Btn kind="primary" disabled={locked} onClick={() => open('tn')}>Add TrueNAS</Btn>
          <Btn disabled={locked} onClick={() => open('pbs')} title="Optional: Proxmox Backup Server, to see and manage whether your backups are verified and cleaned up">Add backup server</Btn>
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
          onContext={(s, e) => ui.menu(e, [{ label: 'Change', disabled: locked, onClick: () => open(s.kind, s) }, s.kind !== 'tn' && (s.shell ? { label: 'Remove shell access', disabled: locked, onClick: () => shellOff(s) } : { label: 'Set up shell access', disabled: locked, onClick: () => shellOn(s) }), '-', { label: 'Remove', danger: true, disabled: locked, onClick: () => remove(s) }])}
          cols={[
            { key: 'name', head: 'Name', cls: 'name', cell: (s) => (<>{s.name}{s.docker && <span className="sub">Tandem runs here (Docker apps shown)</span>}{s.kind === 'tn' && s.configCopies && <span className="sub" style={s.configCopyProblem ? { color: 'var(--bad)' } : undefined}>{s.configCopyProblem ? `Configuration copy failed: ${s.configCopyProblem}` : s.configCopy ? `Configuration copied ${s.configCopy.file.replace('.tar', '')} (${s.configCopy.count} kept)` : 'First configuration copy is on its way'}</span>}</>) },
            { key: 'kind', head: 'Kind', sort: (s) => s.kind, cell: (s) => <span className={`tag kind-${s.kind}`}>{KIND[s.kind]}</span> },
            { key: 'url', head: 'Address', cls: 'mono' },
            { key: 'shell', head: 'Shell access', sort: (s) => (s.shell ? 1 : 0), cell: (s) => (s.kind === 'tn' ? <span className="muted">Uses its API key</span> : s.shell ? <Status tone="good">Ready</Status> : <Btn sm disabled={locked} onClick={() => shellOn(s)}>Set up</Btn>) },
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
