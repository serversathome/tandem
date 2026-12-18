import { useContext, useState } from 'react';
import { StatusCtx } from '../ctx.js';
import { ago, when } from '../format.js';
import { useLive } from '../hooks.js';
import { Btn, Loading, Page, Section, Status, Table, useUI } from '../ui.jsx';
import { F, Txt } from './VmWizard.jsx';

async function mcpAction(action, body = {}) {
  const r = await fetch('/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json', 'x-tandem': '1' }, body: JSON.stringify({ ...body, action }) });
  const j = await r.json().catch(() => ({ error: r.statusText || 'Request failed' }));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j.data;
}

const endpoint = () => `${window.location.origin}/mcp`;

function Copy({ text, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); } catch {
      const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove();
    }
    setDone(true); setTimeout(() => setDone(false), 1500);
  };
  return <Btn sm onClick={copy}>{done ? 'Copied' : label}</Btn>;
}

function Snippet({ title, code }) {
  return (
    <div style={{ marginTop: 10 }}>
      <div className="row" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}><b className="small">{title}</b><Copy text={code} /></div>
      <pre className="log" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', marginTop: 4 }}>{code}</pre>
    </div>
  );
}

// How to connect the common agents, with the token filled in when it is known.
function HowTo({ token }) {
  const t = token || '<your token>';
  return (
    <>
      <Snippet title="Claude Code (run once in a terminal)" code={`claude mcp add --transport http tandem ${endpoint()} --header "Authorization: Bearer ${t}"`} />
      <Snippet title="Codex (~/.codex/config.toml, with TANDEM_TOKEN set in your shell)" code={`[mcp_servers.tandem]\nurl = "${endpoint()}"\nbearer_token_env_var = "TANDEM_TOKEN"`} />
      <Snippet title="Anything else that speaks MCP over HTTP" code={`URL:     ${endpoint()}\nHeader:  Authorization: Bearer ${t}`} />
    </>
  );
}

// A permission's name, the same tag wherever it shows (tick list, token list, tools table).
const CatTag = ({ c }) => <span className="tag">{c ? c.name : ''}</span>;

function PermPicker({ categories, perms, setPerms }) {
  const flip = (id) => setPerms((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <div className="perm-list">
      {categories.map((c) => (
        <label key={c.id} className="perm-row">
          <input type="checkbox" checked={perms.includes(c.id)} onChange={() => flip(c.id)} />
          <CatTag c={c} />
          <span className="small">{c.label}</span>
        </label>
      ))}
    </div>
  );
}

function EditPerms({ token, categories, close }) {
  const [perms, setPerms] = useState(token.perms);
  const [error, setError] = useState('');
  const save = async (e) => {
    e.preventDefault();
    try { await mcpAction('update', { id: token.id, perms }); close(true); } catch (err) { setError(err.message); }
  };
  return (
    <form onSubmit={save}>
      <div className="dlg-body">
        <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>What may {token.name} change?</h2>
        <p className="small" style={{ margin: '0 0 6px' }}><b>It can always read everything.</b> Leave all off for a token that only looks.</p>
        <PermPicker categories={categories} perms={perms} setPerms={setPerms} />
        {error && <div className="banner bad" style={{ marginTop: 10 }}>{error}</div>}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(false)}>Cancel</button>
        <button type="submit" className="btn primary">Save</button>
      </div>
    </form>
  );
}

function NewToken({ categories, close }) {
  const [name, setName] = useState('');
  const [perms, setPerms] = useState([]);
  const [made, setMade] = useState(null);
  const [error, setError] = useState('');
  const create = async (e) => {
    e.preventDefault();
    setError('');
    try { setMade(await mcpAction('create', { name, perms })); } catch (err) { setError(err.message); }
  };
  if (made) {
    return (
      <div>
        <div className="dlg-body">
          <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>Token for {made.name}</h2>
          <div className="banner warn">Copy it now: Tandem keeps only a fingerprint of it and cannot show it again.</div>
          <Snippet title="Token" code={made.token} />
          <HowTo token={made.token} />
        </div>
        <div className="dlg-foot"><button type="button" className="btn primary" onClick={() => close(true)}>Done</button></div>
      </div>
    );
  }
  return (
    <form onSubmit={create}>
      <div className="dlg-body">
        <h2 style={{ margin: '0 0 8px', fontSize: 20 }}>New token for an AI agent</h2>
        <F label="Name" help="Which agent and where, so you know which token to remove later."><Txt value={name} autoFocus placeholder="Claude Code on my laptop" onChange={setName} /></F>
        <p className="small" style={{ margin: '14px 0 6px' }}><b>It can always read everything.</b> What else may it change? Leave all off for a token that only looks.</p>
        <PermPicker categories={categories} perms={perms} setPerms={setPerms} />
        <p className="small muted" style={{ marginTop: 10 }}>Never through an agent, whatever you tick: deleting anything, shells, adding or removing servers.</p>
        {error && <div className="banner bad" style={{ marginTop: 10 }}>{error}</div>}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn" onClick={() => close(false)}>Cancel</button>
        <button type="submit" className="btn primary" disabled={!name.trim()}>Make token</button>
      </div>
    </form>
  );
}

export function Agents() {
  const ui = useUI();
  const status = useContext(StatusCtx);
  const st = useLive(() => mcpAction('list'), [], 30000);
  const d = st.data;
  const can = !(status.user && status.user.role !== 'admin');
  const catOf = (id) => d.categories.find((c) => c.id === id);

  const create = async () => { if (await ui.custom((close) => <NewToken categories={d.categories} close={close} />)) st.reload(); };
  const change = async (t) => {
    if (await ui.custom((close) => <EditPerms token={t} categories={d.categories} close={close} />)) { ui.toast('Saved'); st.reload(); }
  };
  const remove = async (t) => {
    if (await ui.confirm({ title: `Remove the token for ${t.name}?`, body: 'The agent using it is locked out at once.', action: 'Remove', danger: true }) && (await ui.act(() => mcpAction('remove', { id: t.id }), 'Token removed'))) st.reload();
  };

  return (
    <Page
      title="AI agents"
      lede="Let Claude Code, Codex or any other AI agent that speaks MCP look at your servers, and, if you allow it, do a few safe things. Each agent gets its own token."
      actions={can && d ? <Btn kind="primary" onClick={create}>New token</Btn> : null}
    >
      <Loading state={st}>
        {d && (
          <>
            {d.readOnly && <div className="banner">Tandem is in read-only mode (READ_ONLY=true): agents can only read, whatever their tokens allow.</div>}
            <Section title="Tokens" hint="Every change an agent makes is in the container log with the token's name (docker logs tandem | grep agent:).">
              <Table
                rows={d.tokens}
                rowKey={(t) => t.id}
                empty="No tokens yet"
                emptyHint="Make one, then paste the line it gives you into your agent."
                cols={[
                  { key: 'name', head: 'Agent', cls: 'name', cell: (t) => t.name },
                  { key: 'perms', head: 'May change', cell: (t) => (t.perms.length ? <span className="tag-row">{d.categories.filter((c) => t.perms.includes(c.id)).map((c) => <CatTag key={c.id} c={c} />)}</span> : <Status tone="good">Nothing: read only</Status>) },
                  { key: 'created', head: 'Made', sort: (t) => t.created, cell: (t) => <span title={when(t.created)}>{ago(t.created)}</span> },
                  { key: 'used', head: 'Last used', sort: (t) => t.lastUsed || 0, cell: (t) => (t.lastUsed ? <span title={when(t.lastUsed)}>{ago(t.lastUsed)}</span> : <span className="muted">never</span>) },
                  { key: 'act', head: '', right: true, cell: (t) => (can ? <div className="row-actions"><Btn sm onClick={() => change(t)}>Change</Btn><Btn sm kind="danger" onClick={() => remove(t)}>Remove</Btn></div> : null) },
                ]}
              />
            </Section>
            <Section title="Connect an agent" hint="The token goes in a header. Make one above to get these lines with it filled in.">
              <HowTo />
            </Section>
            <Section title="What an agent can do" hint="Reading is always allowed. A tool that changes something needs the permission named in its Needs column, ticked for the agent's token.">
              <Table
                rows={d.tools}
                rowKey={(t) => t.name}
                cols={[
                  { key: 'name', head: 'Tool', cls: 'name mono nobreak', cell: (t) => t.name },
                  { key: 'perm', head: 'Needs', cls: 'nobreak', sort: (t) => t.perm || '', cell: (t) => (t.perm ? <CatTag c={catOf(t.perm)} /> : <span className="muted">Nothing: read only</span>) },
                  { key: 'description', head: 'What it does', cell: (t) => <span className="small wrap-text">{t.description}</span> },
                ]}
              />
            </Section>
          </>
        )}
      </Loading>
    </Page>
  );
}
