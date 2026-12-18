import { useContext, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { authAction } from '../api.js';
import { StatusCtx } from '../ctx.js';
import { ago, when } from '../format.js';
import { useLive } from '../hooks.js';
import { Btn, Loading, Page, Section, Status, Table, useUI } from '../ui.jsx';
import { F } from './VmWizard.jsx';

// The page shown instead of Tandem when sign-in is on (LOGIN=true) and nobody is signed in.
// With no user yet, it creates the first admin (only in the first minutes after Tandem starts).
export function SignIn({ state, onDone, preview = false }) {
  const setup = state.setup;
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [code, setCode] = useState('');
  const [token, setToken] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async (e) => {
    e.preventDefault();
    setError('');
    if (setup && password !== again) return setError('The two passwords are not the same.');
    if (preview) {
      // the demo: walk through the steps without signing anyone in
      if (!token) { setToken('preview'); setCode(''); return; }
      return setError('That is the whole sign-in. In the demo you are already signed in, so nothing was checked.');
    }
    setBusy(true);
    try {
      const r = setup ? await authAction('setup', { name, password }) : await authAction('login', token ? { token, code } : { name, password });
      if (r.needCode) { setToken(r.token); setCode(''); return; }
      onDone();
    } catch (err) {
      setError(err.message);
      if (/Start again/.test(err.message)) setToken(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={preview ? 'signin-preview' : 'signin-wrap'}>
      <form className="signin card" onSubmit={go}>
        <div className="signin-brand">Tandem</div>
        {setup && !state.setupOpen ? (
          <>
            <h1>Sign-in is on, but there is no user yet</h1>
            <p className="muted">The first admin can only be created in the first {state.setupMinutes} minutes after Tandem starts, so nobody else can claim it. Restart the Tandem container, then open this page again.</p>
          </>
        ) : (
          <>
            <h1>{setup ? 'Create the first admin' : token ? 'Two-factor code' : 'Sign in'}</h1>
            {setup && <p className="muted">Sign-in is switched on (LOGIN=true). This account can do everything and add other users.</p>}
            {token ? (
              <>
                <p className="muted">Type the 6-digit code from your authenticator app.{preview ? ' (Shown here because two-factor codes are on for this account. Type any 6 digits.)' : ''}</p>
                <input type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={7} value={code} autoFocus onChange={(e) => setCode(e.target.value)} aria-label="Code" />
              </>
            ) : (
              <>
                <label>User name<input type="text" value={name} autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} onChange={(e) => setName(e.target.value)} /></label>
                <label>Password<input type="password" value={password} autoComplete={setup ? 'new-password' : 'current-password'} onChange={(e) => setPassword(e.target.value)} /></label>
                {setup && <label>Password again<input type="password" value={again} autoComplete="new-password" onChange={(e) => setAgain(e.target.value)} /></label>}
                {setup && <p className="small muted">At least 10 characters.</p>}
                {preview && <p className="small muted">A preview: type anything to see the next step.</p>}
              </>
            )}
            {error && <div className="banner bad">{error}</div>}
            <button type="submit" className="btn primary" disabled={busy || (token ? !code.trim() : !name.trim() || !password)}>{busy ? 'One moment…' : setup ? 'Create and sign in' : token ? 'Check code' : 'Sign in'}</button>
            {token && <button type="button" className="btn" onClick={() => { setToken(null); setError(''); }}>Back</button>}
          </>
        )}
      </form>
    </div>
  );
}

// Two-factor setup: a QR code for the authenticator app, then one code to prove it works.
function TotpSetup({ close }) {
  const [start, setStart] = useState(null);
  const [img, setImg] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    authAction('totp-start').then(
      (r) => { setStart(r); QRCode.toDataURL(r.uri, { margin: 1, width: 220 }).then(setImg, () => {}); },
      (e) => setError(e.message)
    );
  }, []);
  const confirm = async (e) => {
    e.preventDefault();
    setError('');
    try {
      await authAction('totp-confirm', { code });
      close(true);
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <form onSubmit={confirm}>
      <div className="dlg-body">
        <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>Turn on two-factor codes</h2>
        <p>Scan this with your authenticator app (Google Authenticator, Aegis, 1Password, Bitwarden…), then type the code it shows.</p>
        {img && <img src={img} alt="QR code for your authenticator app" width="220" height="220" style={{ display: 'block', margin: '8px auto', borderRadius: 8, background: '#fff' }} />}
        {start && <p className="small muted" style={{ textAlign: 'center' }}>Or type this key: <code style={{ userSelect: 'all' }}>{start.secret.replace(/(.{4})/g, '$1 ').trim()}</code></p>}
        <F label="Code"><input type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} autoFocus onChange={(e) => setCode(e.target.value)} /></F>
        {error && <div className="banner bad" style={{ marginTop: 10 }}>{error}</div>}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(false)}>Cancel</button>
        <button type="submit" className="btn primary" disabled={!start || !code.trim()}>Turn on</button>
      </div>
    </form>
  );
}

// "Account": your password and two-factor codes; for admins, everyone's accounts too.
export function Account({ onSignedOut = () => window.dispatchEvent(new Event('tandem-signed-out')) }) {
  const status = useContext(StatusCtx);
  const ui = useUI();
  const me = status.user;
  const isAdmin = me && me.role === 'admin';
  const users = useLive(() => (isAdmin ? authAction('users') : Promise.resolve([])), [isAdmin], 60000);
  const mine = (users.data || []).find((u) => me && u.name === me.name);

  if (!status.login) {
    return (
      <Page title="Account" lede="Sign-in is switched off.">
        <Section title="Sign-in">
          <p>Anyone who can open Tandem can use it. That is fine behind a VPN or a reverse proxy with its own login. To give Tandem its own sign-in, set <code>LOGIN=true</code> on the container and restart it; the first visit then creates the admin account.</p>
        </Section>
      </Page>
    );
  }
  if (!me) return null;

  const demo = !!status.demo;
  const previewSignIn = () => ui.custom((close) => (
    <div>
      <SignIn state={{ setup: false }} preview onDone={() => {}} />
      <div className="dlg-foot"><button type="button" className="btn" onClick={() => close()}>Close</button></div>
    </div>
  ));
  const signOut = async () => {
    if (demo) return previewSignIn();
    await authAction('logout').catch(() => {});
    onSignedOut();
  };
  const password = async () => {
    const v = await ui.ask({ title: 'Change your password', fields: [
      { name: 'current', label: 'Current password', type: 'password', required: true },
      { name: 'password', label: 'New password', type: 'password', required: true, help: 'At least 10 characters.' },
      { name: 'again', label: 'New password again', type: 'password', required: true, same: 'password' },
    ], action: 'Change password' });
    if (!v) return;
    if (v.password !== v.again) return ui.toast('The two new passwords are not the same.', 'bad');
    if (demo) return ui.toast('In the demo there is no real password, so nothing changed. In your own Tandem you would now sign in again with the new one.');
    if (await ui.act(() => authAction('password', { current: v.current, password: v.password }), 'Password changed. Sign in again.')) onSignedOut();
  };
  const totpOn = async () => {
    if (await ui.custom((close) => <TotpSetup close={close} />)) { ui.toast('Two-factor codes are on', 'good'); users.reload(); }
  };
  const totpOff = async () => {
    const v = await ui.ask({ title: 'Turn off two-factor codes?', body: 'Signing in will need only your password again.', fields: [{ name: 'password', label: 'Your password', type: 'password', required: true }], action: 'Turn off', danger: true });
    if (v && (await ui.act(() => authAction('totp-off', { password: v.password }), 'Two-factor codes are off'))) users.reload();
  };
  const add = async () => {
    const v = await ui.ask({ title: 'Add a user', fields: [
      { name: 'name', label: 'User name', required: true },
      { name: 'role', label: 'Can', type: 'select', value: 'viewer', options: [['viewer', 'Look only (viewer)'], ['admin', 'Do everything (admin)']] },
      { name: 'password', label: 'Password', type: 'password', required: true, help: 'At least 10 characters. They can change it themselves afterwards.' },
      { name: 'again', label: 'Password again', type: 'password', required: true, same: 'password' },
    ], action: 'Add user' });
    if (!v) return;
    if (v.password !== v.again) return ui.toast('The two passwords are not the same. Nothing was added.', 'bad');
    if (await ui.act(() => authAction('add', { name: v.name, role: v.role, password: v.password }), `${v.name} added`)) users.reload();
  };
  const menu = (u) => [
    { label: u.role === 'admin' ? 'Make viewer (look only)' : 'Make admin', onClick: async () => { if (await ui.act(() => authAction('update', { name: u.name, role: u.role === 'admin' ? 'viewer' : 'admin' }), 'Role changed')) users.reload(); } },
    { label: 'Set a new password…', onClick: async () => {
      const v = await ui.ask({ title: `New password for ${u.name}`, body: 'Their open sessions end.', fields: [
        { name: 'password', label: 'New password', type: 'password', required: true, help: 'At least 10 characters.' },
        { name: 'again', label: 'New password again', type: 'password', required: true, same: 'password' },
      ], action: 'Set password' });
      if (!v) return;
      if (v.password !== v.again) return ui.toast('The two passwords are not the same. Nothing was changed.', 'bad');
      if (await ui.act(() => authAction('update', { name: u.name, password: v.password }), 'Password set')) users.reload();
    } },
    ...(!u.totp ? [{ label: u.name === me.name ? 'Turn on two-factor codes (use the button above)' : 'Turn on two-factor codes (they do it themselves on their Account page, with their phone)', disabled: true, onClick: () => {} }] : []),
    ...(u.totp ? [{ label: 'Turn off their two-factor codes', onClick: async () => {
      if (await ui.confirm({ title: `Turn off two-factor codes for ${u.name}?`, body: 'For when they lost their phone. They can set it up again from their Account page.', action: 'Turn off', danger: true }) && (await ui.act(() => authAction('update', { name: u.name, resetTotp: true }), 'Done'))) users.reload();
    } }] : []),
    { label: 'Remove…', danger: true, disabled: u.name === me.name, onClick: async () => {
      if (await ui.confirm({ title: `Remove ${u.name}?`, body: 'They are signed out and can no longer sign in.', action: 'Remove', danger: true }) && (await ui.act(() => authAction('remove', { name: u.name }), `${u.name} removed`))) users.reload();
    } },
  ];

  return (
    <Page title="Account" lede={`Signed in as ${me.name}, ${me.role === 'admin' ? 'an admin: you can do everything' : 'a viewer: you can look at everything but change nothing'}.`} actions={<Btn onClick={signOut}>Sign out</Btn>}>
      {demo && (
        <div className="banner">
          <strong>This is the demo.</strong> In your own Tandem these pages appear once you set <code>LOGIN=true</code>, and everyone signs in first. Here you are signed in as <b>demo</b> without a password, so you can try every option. Changes are pretend and are gone at the next reset.{' '}
          <Btn sm onClick={previewSignIn}>See the sign-in screen</Btn>
        </div>
      )}
      <Section title="Your sign-in">
        {me.proxy ? (
          <p>You are signed in through your reverse proxy. Change your password and two-factor codes there.</p>
        ) : (
          <div className="row-actions" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
            <Btn onClick={password}>Change password</Btn>
            {mine && mine.totp ? <Btn onClick={totpOff}>Turn off two-factor codes</Btn> : <Btn kind="primary" onClick={totpOn}>Turn on two-factor codes</Btn>}
            {mine && <Status tone={mine.totp ? 'good' : 'warn'}>{mine.totp ? 'Two-factor codes are on' : 'Password only'}</Status>}
          </div>
        )}
      </Section>
      {isAdmin && (
        <Section title="Users" hint="Admins can do everything. Viewers see everything and change nothing, like READ_ONLY=true, and get no shells." actions={<Btn kind="primary" onClick={add}>Add user</Btn>}>
          <Loading state={users}>
            <Table
              rows={users.data}
              rowKey={(u) => u.name}
              onContext={(u, e) => ui.menu(e, menu(u))}
              cols={[
                { key: 'name', head: 'User', cls: 'name', cell: (u) => (<>{u.name}{u.name === me.name && <span className="sub">you</span>}</>) },
                { key: 'role', head: 'Can', cell: (u) => (u.role === 'admin' ? 'Everything (admin)' : 'Look only (viewer)') },
                { key: 'totp', head: 'Two-factor', cell: (u) => (u.totp ? <Status tone="good">On</Status> : <span className="muted">Off</span>) },
                { key: 'seen', head: 'Last signed in', sort: (u) => u.lastSeen || 0, cell: (u) => (u.lastSeen ? <span title={when(u.lastSeen)}>{ago(u.lastSeen)}</span> : <span className="muted">never</span>) },
                { key: 'act', head: '', right: true, cell: (u) => <Btn sm onClick={(e) => ui.menu(e, menu(u))}>Change</Btn> },
              ]}
            />
          </Loading>
        </Section>
      )}
    </Page>
  );
}
