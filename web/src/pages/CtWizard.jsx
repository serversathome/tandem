import { Secret } from '../ui.jsx';
import React, { useEffect, useRef, useState } from 'react';
import { pve } from '../api.js';
import { snap, useApi } from '../scope.jsx';
import { bytes } from '../format.js';
import { Chk, F, Num, Sel, Txt } from './VmWizard.jsx';

/* New container, step by step. Mirrors Proxmox's "Create: LXC Container" dialog;
   parameter names and allowed values were read from the Proxmox API schema. */

const STEPS = [['general', 'General'], ['template', 'Template'], ['disks', 'Disks'], ['cpu', 'CPU'], ['memory', 'Memory'], ['network', 'Network'], ['dns', 'DNS'], ['confirm', 'Confirm']];
const validName = (n) => /^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,61}[a-zA-Z0-9])?$/.test(n);
const tplName = (volid) => volid.split('/').pop().replace(/\.tar\.(zst|xz|gz|bz2)$/, '');

async function loadNode(pve, node) {
  const [stores, bridges] = await Promise.all([
    pve.get(`/nodes/${node}/storage`, { enabled: 1 }),
    pve.get(`/nodes/${node}/network`, { type: 'any_bridge' }).catch(() => []),
  ]);
  const holding = (kind) => stores.filter((x) => String(x.content || '').split(',').includes(kind) && x.active !== 0);
  const templates = (await Promise.all(holding('vztmpl').map((x) => pve.get(`/nodes/${node}/storage/${x.storage}/content`, { content: 'vztmpl' }).catch(() => [])))).flat();
  return { stores: holding('rootdir'), templates, bridges: (bridges.length ? bridges : [{ iface: 'vmbr0' }]).map((b) => b.iface) };
}

function buildBody(s) {
  const b = { vmid: Number(s.vmid), hostname: s.hostname.trim(), ostemplate: s.template, unprivileged: s.unprivileged ? 1 : 0 };
  if (s.password) b.password = s.password;
  if (s.sshKeys.trim()) b['ssh-public-keys'] = s.sshKeys.trim();
  const feats = [s.nesting && 'nesting=1', s.keyctl && s.unprivileged && 'keyctl=1', s.fuse && 'fuse=1'].filter(Boolean);
  if (feats.length) b.features = feats.join(',');
  if (s.pool) b.pool = s.pool;
  if (s.tags.trim()) b.tags = s.tags.trim().split(/[\s,;]+/).filter(Boolean).join(';');
  if (s.onboot) b.onboot = 1;
  b.rootfs = `${s.rootStorage}:${Number(s.rootSize)}`;
  s.mounts.forEach((m, i) => {
    b[`mp${i}`] = `${m.storage}:${Number(m.size)},mp=${m.path.trim()}${m.backup ? ',backup=1' : ''}${m.ro ? ',ro=1' : ''}`;
  });
  b.cores = Number(s.cores);
  if (Number(s.cpulimit) > 0) b.cpulimit = Number(s.cpulimit);
  if (s.cpuunits !== '' && Number(s.cpuunits) >= 0) b.cpuunits = Number(s.cpuunits);
  b.memory = Number(s.memory);
  b.swap = Number(s.swap);
  if (!s.nonet) {
    let n = `name=${s.ifname.trim()},bridge=${s.bridge}`;
    if (s.mac.trim()) n += `,hwaddr=${s.mac.trim().toUpperCase()}`;
    if (s.tag !== '') n += `,tag=${Number(s.tag)}`;
    if (s.firewall) n += ',firewall=1';
    if (s.ip4 === 'dhcp') n += ',ip=dhcp';
    else if (s.ip4 === 'static' && s.cidr4.trim()) n += `,ip=${s.cidr4.trim()}${s.gw4.trim() ? `,gw=${s.gw4.trim()}` : ''}`;
    if (s.ip6 === 'dhcp') n += ',ip6=dhcp';
    else if (s.ip6 === 'auto') n += ',ip6=auto';
    else if (s.ip6 === 'static' && s.cidr6.trim()) n += `,ip6=${s.cidr6.trim()}${s.gw6.trim() ? `,gw6=${s.gw6.trim()}` : ''}`;
    if (Number(s.rate) > 0) n += `,rate=${Number(s.rate)}`;
    if (Number(s.mtu) > 0) n += `,mtu=${Number(s.mtu)}`;
    if (s.linkDown) n += ',link_down=1';
    b.net0 = n;
  }
  if (s.searchdomain.trim()) b.searchdomain = s.searchdomain.trim();
  if (s.nameserver.trim()) b.nameserver = s.nameserver.trim().split(/[\s,;]+/).filter(Boolean).join(' ');
  return b;
}

function problems(s, cx) {
  const out = [];
  const add = (step, msg) => out.push({ step, msg });
  const id = Number(s.vmid);
  if (!Number.isInteger(id) || id < 100 || id > 999999999) add('general', 'The ID must be a whole number, 100 or higher.');
  else if (cx.usedIds.has(id)) add('general', `ID ${id} is already used by another virtual machine or container.`);
  if (!s.hostname.trim()) add('general', 'Give the container a name.');
  else if (!validName(s.hostname.trim())) add('general', 'The name can only contain letters, numbers, dots and dashes, and cannot start or end with a dash.');
  if (!s.password && !s.sshKeys.trim()) add('general', 'Set a password for the root user, or add an SSH key, so you can log in.');
  if (s.password && s.password.length < 5) add('general', 'The password needs at least 5 characters.');
  if (s.password !== s.password2) add('general', 'The two passwords do not match.');
  if (s.sshKeys.trim() && s.sshKeys.trim().split('\n').some((l) => l.trim() && !/^(ssh-|ecdsa-|sk-)/.test(l.trim()))) add('general', 'Each SSH key line should start with ssh-ed25519, ssh-rsa or similar.');
  if (!s.template) add('template', 'Pick a template to install.');
  if (!s.rootStorage) add('disks', 'The main disk needs a storage.');
  if (!(Number(s.rootSize) >= 1)) add('disks', 'The main disk needs a size of at least 1 GB.');
  const paths = new Set();
  s.mounts.forEach((m, i) => {
    const p = m.path.trim();
    if (!/^\/[^\s,]+$/.test(p) || p === '/') add('disks', `Extra disk ${i + 1} needs a folder inside the container, like /data.`);
    else if (paths.has(p)) add('disks', `Two extra disks use the folder ${p}.`);
    paths.add(p);
    if (!(Number(m.size) >= 1)) add('disks', `Extra disk ${i + 1} needs a size of at least 1 GB.`);
  });
  if (!(Number(s.cores) >= 1)) add('cpu', 'Cores must be at least 1.');
  if (!(Number(s.memory) >= 16)) add('memory', 'Memory must be at least 16 MiB.');
  if (!(Number(s.swap) >= 0) || s.swap === '') add('memory', 'Swap must be 0 or more.');
  if (!s.nonet) {
    if (!/^[a-zA-Z][\w.-]{0,14}$/.test(s.ifname.trim())) add('network', 'The network card name should look like eth0.');
    if (s.tag !== '' && !(Number(s.tag) >= 1 && Number(s.tag) <= 4094)) add('network', 'The VLAN tag must be between 1 and 4094.');
    if (s.mac.trim() && !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(s.mac.trim())) add('network', 'The MAC address must look like BC:24:11:AA:BB:CC.');
    if (s.ip4 === 'static') {
      if (!/^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(s.cidr4.trim())) add('network', 'The fixed IPv4 address needs its size too, like 192.168.1.50/24.');
      if (s.gw4.trim() && !/^(\d{1,3}\.){3}\d{1,3}$/.test(s.gw4.trim())) add('network', 'The IPv4 gateway should look like 192.168.1.1.');
    }
    if (s.ip6 === 'static' && !/^[0-9a-f:]+\/\d{1,3}$/i.test(s.cidr6.trim())) add('network', 'The fixed IPv6 address needs its size too, like fd00::50/64.');
  }
  if (s.nameserver.trim() && s.nameserver.trim().split(/[\s,;]+/).some((x) => !/^[0-9a-f:.]+$/i.test(x))) add('dns', 'DNS servers must be IP addresses, separated by spaces.');
  return out;
}

export default function CtWizard({ close }) {
  const { tn, pve, docker } = useApi();
  const [cx, setCx] = useState(null);
  const [loadErr, setLoadErr] = useState(null);
  const [s, setS] = useState(null);
  const [step, setStep] = useState('general');
  const [adv, setAdv] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [seen, setSeen] = useState({});
  const fileRef = useRef(null);
  const go = (id) => { setSeen((v) => ({ ...v, [step]: true })); setStep(id); };
  const set = (patch) => setS((p) => ({ ...p, ...patch }));

  useEffect(() => {
    (async () => {
      try {
        const nodes = (await pve.get('/nodes')).filter((n) => n.status === 'online').map((n) => n.node);
        if (!nodes.length) throw new Error('No Proxmox host is online.');
        const [vmid, guests, pools, nd] = await Promise.all([
          pve.get('/cluster/nextid'),
          pve.get('/cluster/resources', { type: 'vm' }).catch(() => []),
          pve.get('/pools').catch(() => []),
          loadNode(pve, nodes[0]),
        ]);
        const st = nd.stores[0] ? nd.stores[0].storage : '';
        setCx({ nodes, usedIds: new Set(guests.map((g) => Number(g.vmid))), pools: (pools || []).map((p) => p.poolid), ...nd });
        setS({
          node: nodes[0], vmid: String(vmid), hostname: '', pool: '', tags: '', onboot: true,
          unprivileged: true, nesting: true, keyctl: false, fuse: false, password: '', password2: '', sshKeys: '',
          template: nd.templates[0] ? nd.templates[0].volid : '',
          rootStorage: st, rootSize: 8, mounts: [],
          cores: 1, cpulimit: '', cpuunits: '', memory: 512, swap: 512,
          nonet: false, ifname: 'eth0', mac: '', bridge: nd.bridges[0], tag: '', firewall: true,
          ip4: 'dhcp', cidr4: '', gw4: '', ip6: 'none', cidr6: '', gw6: '', rate: '', mtu: '', linkDown: false,
          searchdomain: '', nameserver: '', start: true,
        });
      } catch (e) {
        setLoadErr(e.message || 'Could not read the Proxmox host.');
      }
    })();
  }, []);

  if (loadErr) {
    return (
      <>
        <div className="dlg-body"><h2>New container</h2><p className="wiz-problem">{loadErr}</p></div>
        <div className="dlg-foot"><button type="button" className="btn" onClick={() => close(null)}>Close</button></div>
      </>
    );
  }
  if (!s || !cx) return <div className="dlg-body"><h2>New container</h2><p className="muted">Reading what this host has to offer…</p></div>;

  const changeNode = async (node) => {
    set({ node });
    try {
      const nd = await loadNode(pve, node);
      const st = nd.stores[0] ? nd.stores[0].storage : '';
      setCx((c) => ({ ...c, ...nd }));
      setS((p) => ({ ...p, template: nd.templates[0] ? nd.templates[0].volid : '', rootStorage: st, bridge: nd.bridges[0], mounts: p.mounts.map((m) => ({ ...m, storage: st })) }));
    } catch (e) {
      setErr(e.message);
    }
  };
  const setMount = (i, patch) => set({ mounts: s.mounts.map((m, k) => (k === i ? { ...m, ...patch } : m)) });
  const loadKey = (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    if (f.size > 16384) { setErr('That file is too large to be a public key.'); return; }
    f.text().then((t) => {
      if (/PRIVATE KEY/.test(t)) { setErr('That is a private key. Choose the file ending in .pub instead; a private key should never leave your computer.'); return; }
      set({ sshKeys: (s.sshKeys.trim() ? `${s.sshKeys.trim()}\n` : '') + t.trim() });
    });
    e.target.value = '';
  };

  const storeOpts = cx.stores.map((x) => [x.storage, `${x.storage}${x.avail != null ? ` (${bytes(x.avail)} free)` : ''}`]);
  const probs = problems(s, cx);
  const bad = (id) => probs.some((p) => p.step === id);
  const idx = STEPS.findIndex((x) => x[0] === step);
  const body = buildBody(s);

  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      const upid = await pve.post(`/nodes/${s.node}/lxc`, { ...body, start: s.start ? 1 : 0 });
      close({ node: s.node, vmid: body.vmid, name: body.hostname, upid });
    } catch (e) {
      setErr(e.message || 'Proxmox refused the request.');
      setBusy(false);
    }
  };

  return (
    <div className="wiz">
      <div className="wiz-head">
        <h2>New container</h2>
        <div className="wiz-steps" role="tablist">
          {STEPS.map(([id, label], i) => (
            <button key={id} type="button" role="tab" aria-selected={step === id} className={bad(id) && (seen[id] || step === 'confirm') ? 'bad' : ''} onClick={() => go(id)}>
              <i>{i + 1}</i>{label}
            </button>
          ))}
        </div>
      </div>

      <div className="wiz-body">
        {step === 'general' && (
          <div className="wiz-grid">
            <F label="Name" help="Letters, numbers and dashes. It also becomes the hostname inside the container."><Txt value={s.hostname} onChange={(v) => set({ hostname: v })} placeholder="my-service" autoFocus /></F>
            <F label="ID" help="Every virtual machine and container has a unique number. The next free one is filled in."><Num value={s.vmid} min={100} onChange={(v) => set({ vmid: v })} /></F>
            <F label="Password for the root user" help="At least 5 characters. You log in with user root and this password."><Secret autoComplete="new-password" value={s.password} onChange={(e) => set({ password: e.target.value })} /></F>
            <F label="Type the password again"><Secret autoComplete="new-password" value={s.password2} onChange={(e) => set({ password2: e.target.value })} /></F>
            <F label="SSH public keys (optional)" wide help="One key per line. Lets you log in over SSH without the password. Only ever paste a PUBLIC key (a line starting with ssh-ed25519 or ssh-rsa).">
              <textarea rows={3} value={s.sshKeys} placeholder="ssh-ed25519 AAAA… you@laptop" onChange={(e) => set({ sshKeys: e.target.value })} style={{ fontFamily: 'var(--mono)', fontSize: 12.5, resize: 'vertical' }} />
              <input ref={fileRef} type="file" accept=".pub,text/plain" hidden onChange={loadKey} />
              <button type="button" className="btn sm" style={{ marginTop: 6 }} onClick={() => fileRef.current && fileRef.current.click()}>Load a key file (.pub)</button>
            </F>
            {cx.nodes.length > 1 && <F label="Host" help="Which Proxmox host runs it."><Sel value={s.node} onChange={changeNode} options={cx.nodes.map((n) => [n, n])} /></F>}
            {cx.pools.length > 0 && <F label="Resource pool" help="Optional group, used for permissions."><Sel value={s.pool} onChange={(v) => set({ pool: v })} options={[['', 'None'], ...cx.pools.map((p) => [p, p])]} /></F>}
            {adv && <F label="Tags" help="Optional labels, separated by spaces."><Txt value={s.tags} onChange={(v) => set({ tags: v })} placeholder="media prod" /></F>}
            <div className="span wiz-checks">
              <Chk checked={s.unprivileged} onChange={(v) => set({ unprivileged: v })} label="Unprivileged container" help="Recommended. Root inside the container is an ordinary, powerless user on the host. This cannot be changed later." />
              <Chk checked={s.nesting} onChange={(v) => set({ nesting: v })} label="Nesting" help="Needed by current Linux systems (systemd) and for running Docker inside." />
              <Chk checked={s.onboot} onChange={(v) => set({ onboot: v })} label="Start automatically when the host boots" />
              {adv && s.unprivileged && <Chk checked={s.keyctl} onChange={(v) => set({ keyctl: v })} label="Allow keyctl" help="Some Docker setups in unprivileged containers need it." />}
              {adv && <Chk checked={s.fuse} onChange={(v) => set({ fuse: v })} label="Allow FUSE mounts" help="For tools like rclone mount or mergerfs inside the container." />}
            </div>
          </div>
        )}

        {step === 'template' && (
          <div className="wiz-grid">
            {cx.templates.length ? (
              <F label="What to install" wide help="A template is a ready-made Linux system. The container is created from it in a few seconds.">
                <Sel value={s.template} onChange={(v) => set({ template: v })} options={cx.templates.map((t) => [t.volid, `${tplName(t.volid)}  (on ${t.volid.split(':')[0]})`])} />
              </F>
            ) : (
              <p className="wiz-problem span">No container templates are downloaded on this host yet. In Proxmox, open a storage, choose CT Templates, then Templates, and download one (Debian or Ubuntu are good starts).</p>
            )}
          </div>
        )}

        {step === 'disks' && (
          <div>
            <div className="wiz-grid">
              <F label="Main disk size (GB)" help="Holds the system and everything not on an extra disk. It can be grown later, not shrunk."><Num value={s.rootSize} min={1} onChange={(v) => set({ rootSize: v })} /></F>
              <F label="Keep it on"><Sel value={s.rootStorage} onChange={(v) => set({ rootStorage: v })} options={storeOpts} /></F>
            </div>
            {s.mounts.map((m, i) => (
              <div className="wiz-mount" key={i}>
                <div className="wiz-mount-head"><b>Extra disk {i + 1} (mp{i})</b><button type="button" className="btn sm" onClick={() => set({ mounts: s.mounts.filter((_, k) => k !== i) })}>Remove</button></div>
                <div className="wiz-grid three">
                  <F label="Folder inside the container"><Txt value={m.path} onChange={(v) => setMount(i, { path: v })} placeholder="/data" /></F>
                  <F label="Size (GB)"><Num value={m.size} min={1} onChange={(v) => setMount(i, { size: v })} /></F>
                  <F label="Keep it on"><Sel value={m.storage} onChange={(v) => setMount(i, { storage: v })} options={storeOpts} /></F>
                  <div className="span wiz-checks">
                    <Chk checked={m.backup} onChange={(v) => setMount(i, { backup: v })} label="Include in backups" help="Extra disks are left out of backups unless this is ticked." />
                    {adv && <Chk checked={m.ro} onChange={(v) => setMount(i, { ro: v })} label="Read-only" />}
                  </div>
                </div>
              </div>
            ))}
            <button type="button" className="btn sm" style={{ marginTop: 14 }} disabled={!storeOpts.length || s.mounts.length >= 8} onClick={() => set({ mounts: [...s.mounts, { path: '', size: 8, storage: s.rootStorage, backup: true, ro: false }] })}>Add an extra disk</button>
          </div>
        )}

        {step === 'cpu' && (
          <div className="wiz-grid">
            <F label="Cores" help="How many processor cores it may use."><Num value={s.cores} min={1} onChange={(v) => set({ cores: v })} /></F>
            {adv && <F label="CPU limit" help="Cap on processor time, in cores (for example 1.5). Empty means no limit."><Num value={s.cpulimit} min={0} placeholder="no limit" onChange={(v) => set({ cpulimit: v })} /></F>}
            {adv && <F label="CPU priority (units)" help="Its share when the host is busy, compared with other guests. Empty keeps the default of 100."><Num value={s.cpuunits} min={0} max={500000} placeholder="100" onChange={(v) => set({ cpuunits: v })} /></F>}
          </div>
        )}

        {step === 'memory' && (
          <div className="wiz-grid">
            <F label="Memory (MiB)" help={`${(Number(s.memory) / 1024 || 0).toFixed(Number(s.memory) % 1024 ? 2 : 0)} GB. 1024 MiB is 1 GB.`}><Num value={s.memory} min={16} onChange={(v) => set({ memory: v })} /></F>
            <div className="wiz-quick">
              {[0.5, 1, 2, 4, 8, 16].map((g) => <button key={g} type="button" className="btn sm" aria-pressed={Number(s.memory) === g * 1024} onClick={() => set({ memory: g * 1024 })}>{g < 1 ? '512 MB' : `${g} GB`}</button>)}
            </div>
            <F label="Swap (MiB)" help="Overflow space on disk for when memory runs out. 0 turns it off."><Num value={s.swap} min={0} onChange={(v) => set({ swap: v })} /></F>
            <div className="wiz-quick">
              {[[0, 'Off'], [512, '512 MB'], [1024, '1 GB'], [2048, '2 GB'], [4096, '4 GB']].map(([m, l]) => <button key={m} type="button" className="btn sm" aria-pressed={Number(s.swap) === m && s.swap !== ''} onClick={() => set({ swap: m })}>{l}</button>)}
            </div>
          </div>
        )}

        {step === 'network' && (
          <div className="wiz-grid">
            <div className="span"><Chk checked={s.nonet} onChange={(v) => set({ nonet: v })} label="No network card" /></div>
            {!s.nonet && (
              <>
                <F label="Connect to" help="The bridge is the virtual switch that links it to your network."><Sel value={s.bridge} onChange={(v) => set({ bridge: v })} options={cx.bridges.map((b) => [b, b])} /></F>
                <F label="VLAN tag" help="Only if your network uses VLANs."><Num value={s.tag} min={1} max={4094} placeholder="none" onChange={(v) => set({ tag: v })} /></F>
                <F label="IPv4 address" help={s.ip4 === 'dhcp' ? 'Your router hands it an address.' : s.ip4 === 'static' ? 'You choose the address, so it never changes.' : undefined}>
                  <Sel value={s.ip4} onChange={(v) => set({ ip4: v })} options={[['dhcp', 'Automatic (DHCP)'], ['static', 'Fixed (static)'], ['none', 'None']]} />
                </F>
                <F label="IPv6 address"><Sel value={s.ip6} onChange={(v) => set({ ip6: v })} options={[['none', 'None'], ['dhcp', 'Automatic (DHCP)'], ['auto', 'Automatic (SLAAC)'], ['static', 'Fixed (static)']]} /></F>
                {s.ip4 === 'static' && <F label="IPv4 address and size" help="For example 192.168.1.50/24."><Txt value={s.cidr4} onChange={(v) => set({ cidr4: v })} placeholder="192.168.1.50/24" /></F>}
                {s.ip4 === 'static' && <F label="IPv4 gateway" help="Usually your router."><Txt value={s.gw4} onChange={(v) => set({ gw4: v })} placeholder="192.168.1.1" /></F>}
                {s.ip6 === 'static' && <F label="IPv6 address and size"><Txt value={s.cidr6} onChange={(v) => set({ cidr6: v })} placeholder="fd00::50/64" /></F>}
                {s.ip6 === 'static' && <F label="IPv6 gateway"><Txt value={s.gw6} onChange={(v) => set({ gw6: v })} placeholder="fd00::1" /></F>}
                {adv && <F label="Card name inside the container"><Txt value={s.ifname} onChange={(v) => set({ ifname: v })} placeholder="eth0" /></F>}
                {adv && <F label="MAC address" help="Empty lets Proxmox make one up."><Txt value={s.mac} onChange={(v) => set({ mac: v })} placeholder="automatic" /></F>}
                {adv && <F label="Speed limit (MB/s)"><Num value={s.rate} min={0} placeholder="unlimited" onChange={(v) => set({ rate: v })} /></F>}
                {adv && <F label="MTU" help="Empty uses the bridge's value."><Num value={s.mtu} min={64} max={65535} placeholder="same as bridge" onChange={(v) => set({ mtu: v })} /></F>}
                <div className="span wiz-checks">
                  <Chk checked={s.firewall} onChange={(v) => set({ firewall: v })} label="Proxmox firewall" help="Applies the firewall rules set for this container, if any." />
                  {adv && <Chk checked={s.linkDown} onChange={(v) => set({ linkDown: v })} label="Start with the cable unplugged" />}
                </div>
              </>
            )}
          </div>
        )}

        {step === 'dns' && (
          <div className="wiz-grid">
            <F label="DNS servers" help="Empty uses the same ones as the Proxmox host. Separate several with spaces."><Txt value={s.nameserver} onChange={(v) => set({ nameserver: v })} placeholder="use host settings" /></F>
            <F label="DNS domain" help="The search domain. Empty uses the host's."><Txt value={s.searchdomain} onChange={(v) => set({ searchdomain: v })} placeholder="use host settings" /></F>
          </div>
        )}

        {step === 'confirm' && (
          <div>
            <p className="wiz-sum">
              <b>{body.hostname || 'Unnamed'}</b> (ID {s.vmid}) on {s.node}: {s.template ? tplName(s.template) : 'no template'}, {body.cores} {body.cores === 1 ? 'core' : 'cores'}, {bytes(Number(s.memory) * 1048576)} memory,{' '}
              {s.rootSize} GB on {s.rootStorage || '?'}{s.mounts.length ? ` + ${s.mounts.length} extra disk${s.mounts.length === 1 ? '' : 's'}` : ''}, {s.nonet ? 'no network' : `network on ${s.bridge}`}.
            </p>
            {probs.length > 0 && (
              <div className="wiz-problem">
                <b>Fix these before creating it:</b>
                <ul>{probs.map((p, i) => <li key={i}><button type="button" onClick={() => setStep(p.step)}>{STEPS.find((x) => x[0] === p.step)[1]}</button> {p.msg}</li>)}</ul>
              </div>
            )}
            <div className="wiz-kv">
              <div className="h"><span>Setting</span><span>Value sent to Proxmox</span></div>
              {Object.keys(body).sort().map((k) => <div key={k}><span>{k}</span><span>{k === 'password' ? '(hidden)' : String(body[k])}</span></div>)}
            </div>
            <Chk checked={s.start} onChange={(v) => set({ start: v })} label="Start it as soon as it is created" />
          </div>
        )}
        {err && <p className="wiz-problem">{err}</p>}
      </div>

      <div className="dlg-foot wiz-foot">
        <label className="wiz-adv"><input type="checkbox" checked={adv} onChange={(e) => setAdv(e.target.checked)} /> Show advanced options</label>
        <button type="button" className="btn" onClick={() => close(null)}>Cancel</button>
        <button type="button" className="btn" disabled={idx === 0} onClick={() => go(STEPS[idx - 1][0])}>Back</button>
        {step === 'confirm' ? (
          <button type="button" className="btn primary" disabled={busy || probs.length > 0} onClick={create}>{busy ? 'Creating…' : 'Create container'}</button>
        ) : (
          <button type="button" className="btn primary" onClick={() => go(STEPS[idx + 1][0])}>Next</button>
        )}
      </div>
    </div>
  );
}
