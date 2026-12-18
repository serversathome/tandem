import { useContext, useState } from 'react';
import { notifyAction } from '../api.js';
import { StatusCtx } from '../ctx.js';
import { ago, when } from '../format.js';
import { useLive } from '../hooks.js';
import { Btn, Loading, Page, Section, Status, Switch, Table, useUI } from '../ui.jsx';
import { Chk, F, Txt } from './VmWizard.jsx';

// The services people use most, by the start of their Apprise URL.
const SERVICE = {
  ntfy: 'ntfy', ntfys: 'ntfy', gotify: 'Gotify', gotifys: 'Gotify', discord: 'Discord', tgram: 'Telegram',
  mailto: 'Email', mailtos: 'Email', pover: 'Pushover', slack: 'Slack', hassio: 'Home Assistant', hassios: 'Home Assistant',
  matrix: 'Matrix', matrixs: 'Matrix', signal: 'Signal', signals: 'Signal', msteams: 'Microsoft Teams', pbul: 'Pushbullet',
  json: 'Webhook (JSON)', jsons: 'Webhook (JSON)', form: 'Webhook (form)', forms: 'Webhook (form)', apprise: 'Apprise API', apprises: 'Apprise API',
  rocket: 'Rocket.Chat', rockets: 'Rocket.Chat', mmost: 'Mattermost', mmosts: 'Mattermost', whatsapp: 'WhatsApp', twilio: 'Twilio (SMS)',
};
const EXAMPLES = [
  ['ntfy', 'ntfys://ntfy.sh/my-secret-topic', 'or ntfy://your-server/topic for your own'],
  ['Gotify', 'gotifys://gotify.example.com/AppToken', 'the app token from Gotify, Apps'],
  ['Discord', 'discord://WebhookID/WebhookToken', 'from the channel\'s Integrations, Webhooks'],
  ['Telegram', 'tgram://BotToken/ChatID', 'a bot from @BotFather'],
  ['Email', 'mailtos://user:app-password@gmail.com', 'Gmail needs an app password'],
  ['Pushover', 'pover://UserKey@AppToken', ''],
  ['Home Assistant', 'hassios://ha.example.com/LongLivedToken', 'shows up as a persistent notification'],
];

export function Notifications() {
  const ui = useUI();
  const status = useContext(StatusCtx);
  const st = useLive(() => notifyAction('status'), [], 15000);
  const d = st.data;
  const ro = status.readOnly;
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [examples, setExamples] = useState(false);

  const add = async () => {
    setBusy(true);
    setErr('');
    try {
      await notifyAction('add', { name, url });
      setName('');
      setUrl('');
      ui.toast('Destination added. Send it a test to be sure.');
      st.reload();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const test = async (dest) => {
    const r = await ui.act(async () => {
      const out = await notifyAction('test', dest ? { id: dest.id } : {});
      if (out.demo) ui.toast('This is the demo, so nothing was really sent.');
    }, dest ? `Test sent to ${dest.name}` : 'Test sent');
    st.reload();
    return r;
  };
  const remove = async (dest) => {
    const ok = await ui.confirm({ title: `Stop sending to ${dest.name}?`, body: 'Tandem forgets this destination. Nothing changes on the service itself.', action: 'Remove', danger: true });
    if (ok && (await ui.act(() => notifyAction('remove', { id: dest.id }), 'Destination removed'))) st.reload();
  };
  const toggle = async (dest, on) => {
    if (await ui.act(() => notifyAction('update', { id: dest.id, on }))) st.reload();
  };
  const setEvent = async (id, on) => {
    if (await ui.act(() => notifyAction('events', { events: { [id]: on } }))) st.reload();
  };

  const setDays = async (n) => {
    if (await ui.act(() => notifyAction('events', { events: { snapshotDays: n } }), `Snapshots older than ${n} days will be reported`)) st.reload();
  };

  const service = (x) => SERVICE[x.service] || x.service;
  const group = (g) => (d ? d.events.filter((e) => e.group === g) : []);

  return (
    <Page
      title="Notifications"
      lede="Get a message on your phone, in chat or by email when something needs you, even with Tandem closed."
      help="Tandem watches every server in the background and sends each problem once, when it appears, and once more when it clears if you want that. It sends through Apprise, which speaks to more than 100 services: you give it an address (an Apprise URL) for each place you want messages to go."
    >
      <Loading state={st}>
        {d && (
          <>
            {!d.available && d.available !== null && <div className="banner bad"><strong>Apprise is missing from this copy of Tandem,</strong> so nothing can be sent. It is part of the official image: pull the latest one.</div>}
            {d.demo && <div className="banner">This is the demo: you can try everything here, but nothing is really sent and nothing is kept.</div>}

            <Section
              title="Where to send"
              hint="Each destination gets every notification you tick below. Switch one off to pause it without losing it."
              actions={d.destinations.length > 1 && !ro ? <Btn onClick={() => test(null)}>Test all</Btn> : null}
            >
              <Table
                rows={d.destinations}
                rowKey={(x) => x.id}
                sortable={false}
                empty="No destinations yet"
                emptyHint="Add one below. Nothing is sent until you do."
                cols={[
                  { key: 'on', head: 'On', width: 64, cell: (x) => <Switch checked={x.on} disabled={ro} label={x.on ? `Pause ${x.name}` : `Resume ${x.name}`} onChange={(v) => toggle(x, v)} /> },
                  { key: 'name', head: 'Name', cls: 'name', cell: (x) => (<>{x.name}<span className="sub">{service(x)}</span></>) },
                  { key: 'url', head: 'Address', cls: 'mono', cell: (x) => <span title="Only the start is shown: the rest usually holds a password or token">{x.shown}</span> },
                  { key: 'act', head: '', right: true, cell: (x) => !ro && (
                    <div className="row-actions">
                      <Btn sm onClick={() => test(x)}>Test</Btn>
                      <Btn sm onClick={() => remove(x)}>Remove</Btn>
                    </div>
                  ) },
                ]}
              />
              {!ro && (
                <div className="notify-add">
                  <div className="wiz-grid">
                    <F label="Name" help="Anything you like, such as Phone or Family chat">
                      <Txt value={name} onChange={setName} placeholder="Phone" />
                    </F>
                    <F label="Apprise URL" help={<>Where to send, written the Apprise way. <button type="button" className="linkish" onClick={() => setExamples((v) => !v)}>{examples ? 'Hide examples' : 'Show examples'}</button> or see <a href="https://appriseit.com/services/" target="_blank" rel="noreferrer noopener">every service Apprise supports</a>.</>}>
                      <input type="text" value={url} placeholder="ntfys://ntfy.sh/my-topic" autoComplete="off" spellCheck={false} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && url.trim()) add(); }} />
                    </F>
                  </div>
                  {examples && (
                    <table className="notify-examples">
                      <tbody>
                        {EXAMPLES.map(([svc, ex, note]) => (
                          <tr key={svc}><th>{svc}</th><td><code>{ex}</code>{note && <span className="muted small"> {note}</span>}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  {err && <div className="banner bad" style={{ marginTop: 12 }}>{err}</div>}
                  <div className="notify-add-foot">
                    <span className="muted small">The address is kept in Tandem's data folder and never shown again in full: it usually holds a password or token.</span>
                    <Btn kind="primary" disabled={busy || !url.trim()} onClick={add}>{busy ? 'Checking…' : 'Add destination'}</Btn>
                  </div>
                </div>
              )}
            </Section>

            <Section title="What to send" hint={`Problems are checked every ${d.intervals.problems} minutes, disk health every ${d.intervals.disks} hours and waiting updates every ${d.intervals.updates} hours. Changes here are saved straight away.`}>
              <div className="notify-groups">
                <div className="panel">
                  <div className="panel-title">Problems</div>
                  {group('problems').map((e) => (
                    <div key={e.id}>
                      <Chk checked={e.on} disabled={ro} label={e.label} help={e.help} onChange={(v) => setEvent(e.id, v)} />
                      {e.id === 'snapshots' && e.on && (
                        <label className="small muted snap-days">
                          Older than{' '}
                          <input type="number" min="1" max="365" disabled={ro} defaultValue={d.snapshotDays || 7} key={d.snapshotDays} aria-label="Snapshot age in days"
                            onBlur={(ev) => { const n = Number(ev.target.value); if (n !== d.snapshotDays) setDays(n); }}
                            onKeyDown={(ev) => { if (ev.key === 'Enter') ev.target.blur(); }} />{' '}
                          days
                        </label>
                      )}
                    </div>
                  ))}
                </div>
                <div className="panel">
                  <div className="panel-title">Updates</div>
                  {group('updates').map((e) => <Chk key={e.id} checked={e.on} disabled={ro} label={e.label} help={e.help} onChange={(v) => setEvent(e.id, v)} />)}
                </div>
              </div>
              <p className="muted small" style={{ margin: '12px 2px 0' }}>
                {d.lastCheck ? `Last checked ${ago(d.lastCheck)}${d.open ? `, ${d.open} problem${d.open === 1 ? '' : 's'} open right now (see Health & updates)` : ', nothing wrong'}.` : d.demo ? 'The demo does not watch its sample servers.' : 'The first check runs a minute after Tandem starts.'}
                {' '}Problems that already exist when notifications are first set up are not sent: only new ones are.
                {d.lastProblem ? ` The last check ran into a problem: ${d.lastProblem}` : ''}
                {!ro && !d.demo && <> <button type="button" className="linkish" onClick={async () => { await notifyAction('check'); ui.toast('Checking now'); setTimeout(() => st.reload(), 8000); }}>Check now</button></>}
              </p>
            </Section>

            <Section title="Recently sent" hint="The last 40 messages, newest first.">
              <Table
                rows={d.history.map((h, i) => ({ ...h, i }))}
                rowKey={(h) => `${h.t}-${h.i}`}
                empty="Nothing sent yet"
                cols={[
                  { key: 't', head: 'When', cls: 'nowrap', sort: (h) => h.t, cell: (h) => <span title={when(h.t)}>{ago(h.t)}</span> },
                  { key: 'title', head: 'Message', cls: 'name', cell: (h) => (<>{h.title}<span className="sub" style={{ whiteSpace: 'pre-line' }}>{h.body.length > 400 ? `${h.body.slice(0, 400)}…` : h.body}</span></>) },
                  { key: 'to', head: 'To', cell: (h) => h.to.map((n, k) => <span key={k} style={{ whiteSpace: 'nowrap', overflowWrap: 'normal', wordBreak: 'normal' }}>{n}{k < h.to.length - 1 ? ', ' : ''}</span>) },
                  { key: 'ok', head: 'Result', cls: 'nowrap', cell: (h) => <Status tone={h.ok ? 'good' : 'bad'}>{h.ok ? 'Sent' : `Not sent${h.result ? `: ${h.result}` : ''}`}</Status> },
                ]}
              />
            </Section>
          </>
        )}
      </Loading>
    </Page>
  );
}
