import React, { useEffect, useState } from 'react';
import { pve } from '../api.js';
import { snap, useApi } from '../scope.jsx';
import { bytes } from '../format.js';

/* New virtual machine, step by step. The steps and the choices mirror Proxmox's
   own "Create: Virtual Machine" dialog (parameter names and allowed values were
   read from the Proxmox API schema), with plain-language labels and the rarely
   needed settings tucked behind "Show advanced options". */

const STEPS = [['general', 'General'], ['os', 'OS'], ['system', 'System'], ['disks', 'Disks'], ['cpu', 'CPU'], ['memory', 'Memory'], ['network', 'Network'], ['confirm', 'Confirm']];

const OS_TYPES = [
  ['l26', 'Linux (kernel 2.6 and newer, nearly every Linux)'], ['l24', 'Linux (very old, kernel 2.4)'],
  ['win11', 'Windows 11, Server 2022 / 2025'], ['win10', 'Windows 10, Server 2016 / 2019'], ['win8', 'Windows 8, Server 2012'], ['win7', 'Windows 7, Server 2008 R2'],
  ['w2k8', 'Windows Vista, Server 2008'], ['wxp', 'Windows XP, Server 2003'], ['w2k', 'Windows 2000'],
  ['solaris', 'Solaris, OpenIndiana'], ['other', 'Something else (BSD and others)'],
];
const VGA = [['', 'Default'], ['std', 'Standard VGA'], ['vmware', 'VMware compatible'], ['qxl', 'SPICE'], ['virtio', 'VirtIO-GPU'], ['virtio-gl', 'VirtIO-GPU with 3D (VirGL)'], ['serial0', 'Serial terminal only'], ['none', 'No display']];
const SCSIHW = [['virtio-scsi-single', 'VirtIO SCSI single (recommended)'], ['virtio-scsi-pci', 'VirtIO SCSI'], ['lsi', 'LSI 53C895A'], ['lsi53c810', 'LSI 53C810'], ['megasas', 'MegaRAID SAS 8708EM2'], ['pvscsi', 'VMware PVSCSI']];
const BUSES = [['scsi', 'SCSI (recommended)', 30], ['virtio', 'VirtIO Block', 15], ['sata', 'SATA', 5], ['ide', 'IDE', 3]];
const CACHES = [['', 'Default (no cache)'], ['directsync', 'Direct sync'], ['writethrough', 'Write through'], ['writeback', 'Write back'], ['unsafe', 'Write back (unsafe)'], ['none', 'No cache']];
const CPUS = [['x86-64-v2-AES', 'Default (x86-64-v2-AES)'], ['host', 'Host (same as this server, fastest)'], ['x86-64-v2', 'x86-64-v2'], ['x86-64-v3', 'x86-64-v3'], ['x86-64-v4', 'x86-64-v4'], ['kvm64', 'kvm64 (oldest, most compatible)'], ['qemu64', 'qemu64'], ['max', 'Max (everything the host can emulate)']];
const NICS = [['virtio', 'VirtIO (fastest)'], ['e1000', 'Intel E1000'], ['e1000e', 'Intel E1000E'], ['rtl8139', 'Realtek RTL8139'], ['vmxnet3', 'VMware vmxnet3']];
const FILE_STORES = ['dir', 'nfs', 'cifs', 'btrfs', 'glusterfs', 'cephfs'];

const isWin = (os) => /^w/.test(os);
const validName = (n) => /^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,61}[a-zA-Z0-9])?$/.test(n);
const newDisk = (storage, bus = 'scsi') => ({ bus, storage, size: 32, format: '', cache: '', discard: false, iothread: true, ssd: false, backup: true });

async function loadNode(pve, node) {
  const [stores, bridges] = await Promise.all([
    pve.get(`/nodes/${node}/storage`, { enabled: 1 }),
    pve.get(`/nodes/${node}/network`, { type: 'any_bridge' }).catch(() => []),
  ]);
  const holding = (kind) => stores.filter((x) => String(x.content || '').split(',').includes(kind) && x.active !== 0);
  const isos = (await Promise.all(holding('iso').map((x) => pve.get(`/nodes/${node}/storage/${x.storage}/content`, { content: 'iso' }).catch(() => [])))).flat();
  return { stores: holding('images'), isos, bridges: (bridges.length ? bridges : [{ iface: 'vmbr0' }]).map((b) => b.iface) };
}

/* Turn the answers into the exact request Proxmox expects. */
function buildBody(s) {
  const b = { vmid: Number(s.vmid), name: s.name.trim(), ostype: s.ostype };
  if (s.pool) b.pool = s.pool;
  if (s.tags.trim()) b.tags = s.tags.trim().split(/[\s,;]+/).filter(Boolean).join(';');
  if (s.onboot) b.onboot = 1;
  const used = new Set();
  if (s.media === 'iso' && s.iso) { b.ide2 = `${s.iso},media=cdrom`; used.add('ide2'); }
  if (isWin(s.ostype) && s.virtio) { b.ide0 = `${s.virtio},media=cdrom`; used.add('ide0'); }
  if (s.vga) b.vga = s.vga;
  if (s.machine) b.machine = s.machine;
  if (s.bios === 'ovmf') {
    b.bios = 'ovmf';
    if (s.efiStorage) b.efidisk0 = `${s.efiStorage}:1,efitype=4m,pre-enrolled-keys=${s.efiKeys ? 1 : 0}`;
  }
  b.scsihw = s.scsihw;
  if (s.agent) b.agent = '1';
  if (s.tpm && s.tpmStorage) b.tpmstate0 = `${s.tpmStorage}:1,version=${s.tpmVersion}`;
  const keys = [];
  s.disks.forEach((d) => {
    const max = BUSES.find((x) => x[0] === d.bus)[2];
    let i = 0;
    while (used.has(`${d.bus}${i}`) && i <= max) i += 1;
    const key = `${d.bus}${i}`;
    used.add(key);
    keys.push(key);
    let v = `${d.storage}:${Number(d.size)}`;
    if (d.format) v += `,format=${d.format}`;
    if (d.cache) v += `,cache=${d.cache}`;
    if (d.discard) v += ',discard=on';
    if (d.iothread && (d.bus === 'virtio' || (d.bus === 'scsi' && s.scsihw === 'virtio-scsi-single'))) v += ',iothread=on';
    if (d.ssd && d.bus !== 'virtio') v += ',ssd=on';
    if (!d.backup) v += ',backup=0';
    b[key] = v;
  });
  b.sockets = Number(s.sockets);
  b.cores = Number(s.cores);
  b.cpu = s.cpu;
  b.numa = s.numa ? 1 : 0;
  if (Number(s.cpulimit) > 0) b.cpulimit = Number(s.cpulimit);
  b.memory = String(Number(s.memory));
  if (!s.balloonOn) b.balloon = 0;
  else if (Number(s.balloon) > 0 && Number(s.balloon) < Number(s.memory)) b.balloon = Number(s.balloon);
  if (!s.nonet) {
    let n = s.mac.trim() ? `${s.model}=${s.mac.trim().toUpperCase()}` : s.model;
    n += `,bridge=${s.bridge}`;
    if (s.tag !== '') n += `,tag=${Number(s.tag)}`;
    if (s.firewall) n += ',firewall=1';
    if (Number(s.rate) > 0) n += `,rate=${Number(s.rate)}`;
    if (s.linkDown) n += ',link_down=1';
    b.net0 = n;
  }
  const order = [keys[0], b.ide2 && 'ide2', b.net0 && 'net0'].filter(Boolean);
  if (order.length) b.boot = `order=${order.join(';')}`;
  return b;
}

function problems(s, cx) {
  const out = [];
  const add = (step, msg) => out.push({ step, msg });
  const id = Number(s.vmid);
  if (!Number.isInteger(id) || id < 100 || id > 999999999) add('general', 'The ID must be a whole number, 100 or higher.');
  else if (cx.usedIds.has(id)) add('general', `ID ${id} is already used by another virtual machine or container.`);
  if (!s.name.trim()) add('general', 'Give the virtual machine a name.');
  else if (!validName(s.name.trim())) add('general', 'The name can only contain letters, numbers, dots and dashes, and cannot start or end with a dash.');
  if (s.media === 'iso' && !s.iso) add('os', 'Pick an install image, or choose "No install media".');
  if (s.bios === 'ovmf' && !s.efiStorage) add('system', 'UEFI needs a storage for its small settings disk.');
  if (s.tpm && !s.tpmStorage) add('system', 'The TPM needs a storage for its state.');
  const perBus = {};
  s.disks.forEach((d, i) => {
    perBus[d.bus] = (perBus[d.bus] || 0) + 1;
    if (!d.storage) add('disks', `Disk ${i + 1} needs a storage.`);
    if (!(Number(d.size) >= 1)) add('disks', `Disk ${i + 1} needs a size of at least 1 GB.`);
  });
  if ((perBus.ide || 0) > (2 - (isWin(s.ostype) && s.virtio ? 1 : 0)) + (s.media === 'iso' ? 0 : 1)) add('disks', 'Too many IDE disks. IDE has four slots and the CD drives use some of them.');
  if (!(Number(s.sockets) >= 1) || !(Number(s.cores) >= 1)) add('cpu', 'Sockets and cores must be at least 1.');
  if (!(Number(s.memory) >= 16)) add('memory', 'Memory must be at least 16 MiB.');
  if (s.balloonOn && Number(s.balloon) > Number(s.memory)) add('memory', 'The minimum memory cannot be more than the memory.');
  if (!s.nonet) {
    if (s.tag !== '' && !(Number(s.tag) >= 1 && Number(s.tag) <= 4094)) add('network', 'The VLAN tag must be between 1 and 4094.');
    if (s.mac.trim() && !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(s.mac.trim())) add('network', 'The MAC address must look like BC:24:11:AA:BB:CC.');
  }
  return out;
}

/* ---------- small form pieces ---------- */
export function F({ label, help, wide, children }) {
  return (
    <div className={`field ${wide ? 'span' : ''}`}>
      <label>{label}</label>
      {children}
      {help && <div className="help">{help}</div>}
    </div>
  );
}
export const Sel = ({ value, onChange, options, disabled }) => (
  <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
    {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
  </select>
);
export const Num = ({ value, onChange, min, max, placeholder }) => <input type="number" value={value} min={min} max={max} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
export const Txt = ({ value, onChange, placeholder, autoFocus }) => <input type="text" value={value} placeholder={placeholder} autoFocus={autoFocus} autoComplete="off" onChange={(e) => onChange(e.target.value)} />;
export function Chk({ checked, onChange, label, help, disabled }) {
  return (
    <div className="field check">
      <label>
        <input type="checkbox" checked={!!checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span>{label}{help && <span className="help" style={{ display: 'block' }}>{help}</span>}</span>
      </label>
    </div>
  );
}

export default function VmWizard({ close }) {
  const { tn, pve, docker } = useApi();
  const [cx, setCx] = useState(null);
  const [loadErr, setLoadErr] = useState(null);
  const [s, setS] = useState(null);
  const [step, setStep] = useState('general');
  const [adv, setAdv] = useState(false);
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [seen, setSeen] = useState({});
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
          node: nodes[0], vmid: String(vmid), name: '', pool: '', tags: '', onboot: false,
          media: nd.isos.length ? 'iso' : 'none', iso: nd.isos[0] ? nd.isos[0].volid : '', ostype: 'l26', virtio: '',
          vga: '', machine: '', bios: 'seabios', efiStorage: st, efiKeys: true, scsihw: 'virtio-scsi-single', agent: false, tpm: false, tpmStorage: st, tpmVersion: 'v2.0',
          disks: st ? [newDisk(st)] : [],
          sockets: 1, cores: 2, cpu: 'x86-64-v2-AES', numa: false, cpulimit: '',
          memory: 2048, balloonOn: true, balloon: '',
          nonet: false, bridge: nd.bridges[0], model: 'virtio', tag: '', mac: '', firewall: true, rate: '', linkDown: false,
          start: false,
        });
      } catch (e) {
        setLoadErr(e.message || 'Could not read the Proxmox host.');
      }
    })();
  }, []);

  if (loadErr) {
    return (
      <>
        <div className="dlg-body"><h2>New virtual machine</h2><p className="wiz-problem">{loadErr}</p></div>
        <div className="dlg-foot"><button type="button" className="btn" onClick={() => close(null)}>Close</button></div>
      </>
    );
  }
  if (!s || !cx) return <div className="dlg-body"><h2>New virtual machine</h2><p className="muted">Reading what this host has to offer…</p></div>;

  const changeNode = async (node) => {
    set({ node });
    try {
      const nd = await loadNode(pve, node);
      const st = nd.stores[0] ? nd.stores[0].storage : '';
      setCx((c) => ({ ...c, ...nd }));
      setS((p) => ({ ...p, iso: nd.isos[0] ? nd.isos[0].volid : '', media: nd.isos.length ? p.media : 'none', virtio: '', efiStorage: st, tpmStorage: st, bridge: nd.bridges[0], disks: p.disks.map((d) => ({ ...d, storage: st, format: '' })) }));
    } catch (e) {
      setErr(e.message);
    }
  };
  // Picking an operating system applies the settings that system needs, the way Proxmox does.
  const changeOs = (ostype) => {
    const patch = { ostype };
    if (isWin(ostype) !== isWin(s.ostype)) {
      const bus = isWin(ostype) ? 'sata' : 'scsi';
      patch.disks = s.disks.map((d) => ({ ...d, bus }));
      patch.model = isWin(ostype) ? 'e1000' : 'virtio';
    }
    const modern = ostype === 'win11';
    if (modern !== (s.ostype === 'win11')) Object.assign(patch, { bios: modern ? 'ovmf' : 'seabios', machine: modern ? 'q35' : '', tpm: modern });
    set(patch);
  };
  const setDisk = (i, patch) => set({ disks: s.disks.map((d, k) => (k === i ? { ...d, ...patch } : d)) });

  const storeOpts = cx.stores.map((x) => [x.storage, `${x.storage}${x.avail != null ? ` (${bytes(x.avail)} free)` : ''}`]);
  const storeType = (name) => (cx.stores.find((x) => x.storage === name) || {}).type;
  const isoOpts = cx.isos.map((t) => [t.volid, `${t.volid.split('/').pop()}  (on ${t.volid.split(':')[0]})`]);
  const probs = problems(s, cx);
  const bad = (id) => probs.some((p) => p.step === id);
  const idx = STEPS.findIndex((x) => x[0] === step);
  const body = buildBody(s);
  const win = isWin(s.ostype);
  const disk = s.disks[Math.min(sel, s.disks.length - 1)];
  const diskIdx = Math.min(sel, s.disks.length - 1);
  const diskKeys = Object.keys(body).filter((k) => /^(scsi|virtio|sata|ide)\d+$/.test(k) && !String(body[k]).includes('media=cdrom'));

  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      const upid = await pve.post(`/nodes/${s.node}/qemu`, { ...body, start: s.start ? 1 : 0 });
      close({ node: s.node, vmid: body.vmid, name: body.name, upid });
    } catch (e) {
      setErr(e.message || 'Proxmox refused the request.');
      setBusy(false);
    }
  };

  return (
    <div className="wiz">
      <div className="wiz-head">
        <h2>New virtual machine</h2>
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
            <F label="Name" help="Letters, numbers and dashes. This is the label you see in lists, not the name inside the system."><Txt value={s.name} onChange={(v) => set({ name: v })} placeholder="my-vm" autoFocus /></F>
            <F label="ID" help="Every virtual machine and container has a unique number. The next free one is filled in."><Num value={s.vmid} min={100} onChange={(v) => set({ vmid: v })} /></F>
            {cx.nodes.length > 1 && <F label="Host" help="Which Proxmox host runs it."><Sel value={s.node} onChange={changeNode} options={cx.nodes.map((n) => [n, n])} /></F>}
            {cx.pools.length > 0 && <F label="Resource pool" help="Optional group, used for permissions."><Sel value={s.pool} onChange={(v) => set({ pool: v })} options={[['', 'None'], ...cx.pools.map((p) => [p, p])]} /></F>}
            {adv && <F label="Tags" help="Optional labels, separated by spaces."><Txt value={s.tags} onChange={(v) => set({ tags: v })} placeholder="media prod" /></F>}
            <div className="span"><Chk checked={s.onboot} onChange={(v) => set({ onboot: v })} label="Start automatically when the host boots" /></div>
          </div>
        )}

        {step === 'os' && (
          <div className="wiz-grid">
            <F label="Install from" wide>
              <div className="wiz-radio">
                <label><input type="radio" checked={s.media === 'iso'} disabled={!cx.isos.length} onChange={() => set({ media: 'iso' })} /> An install image (ISO file)</label>
                <label><input type="radio" checked={s.media === 'none'} onChange={() => set({ media: 'none' })} /> No install media</label>
              </div>
              {!cx.isos.length && <div className="help">No ISO files are uploaded on this host yet. In Proxmox, open a storage, choose ISO Images, then Upload or Download from URL.</div>}
            </F>
            {s.media === 'iso' && <F label="Install image" wide help="The virtual machine boots from this disc the first time, and you finish the installation in its console."><Sel value={s.iso} onChange={(v) => set({ iso: v })} options={isoOpts} /></F>}
            <F label="What it will run" wide help="Proxmox tunes the virtual hardware for this system. Tandem also adjusts the next steps to match."><Sel value={s.ostype} onChange={changeOs} options={OS_TYPES} /></F>
            {win && (
              <F label="VirtIO drivers disc (optional)" wide help="Windows has no VirtIO drivers on its install disc, so Tandem set the disk to SATA and the network card to Intel E1000, which Windows sees without drivers. To use the faster VirtIO devices, attach the virtio-win ISO here, switch the disk and network card to VirtIO in the next steps, and load the drivers during Windows setup.">
                <Sel value={s.virtio} onChange={(v) => set({ virtio: v })} options={[['', 'None'], ...isoOpts]} />
              </F>
            )}
          </div>
        )}

        {step === 'system' && (
          <div className="wiz-grid">
            <F label="Firmware (BIOS)" help="UEFI is required by Windows 11 and by some newer systems. SeaBIOS is the classic, most compatible choice."><Sel value={s.bios} onChange={(v) => set({ bios: v })} options={[['seabios', 'SeaBIOS (classic BIOS)'], ['ovmf', 'OVMF (UEFI)']]} /></F>
            <F label="Machine type" help="q35 is the newer chipset, needed for PCIe passthrough and recommended with UEFI."><Sel value={s.machine} onChange={(v) => set({ machine: v })} options={[['', 'Default (i440fx)'], ['q35', 'q35']]} /></F>
            {s.bios === 'ovmf' && (
              <>
                <F label="Keep UEFI settings on" help="A tiny disk that remembers the boot order and Secure Boot keys."><Sel value={s.efiStorage} onChange={(v) => set({ efiStorage: v })} options={storeOpts} /></F>
                <div><Chk checked={s.efiKeys} onChange={(v) => set({ efiKeys: v })} label="Pre-enroll Secure Boot keys" help="Turns Secure Boot on with the standard Microsoft and distribution keys. Untick for systems that do not support Secure Boot." /></div>
              </>
            )}
            <div><Chk checked={s.tpm} onChange={(v) => set({ tpm: v })} label="Add a TPM (security chip)" help="Required by Windows 11." /></div>
            {s.tpm && <F label="Keep the TPM state on"><Sel value={s.tpmStorage} onChange={(v) => set({ tpmStorage: v })} options={storeOpts} /></F>}
            {s.tpm && adv && <F label="TPM version"><Sel value={s.tpmVersion} onChange={(v) => set({ tpmVersion: v })} options={[['v2.0', '2.0'], ['v1.2', '1.2']]} /></F>}
            <div><Chk checked={s.agent} onChange={(v) => set({ agent: v })} label="QEMU guest agent" help="Lets Proxmox shut the system down cleanly and show its IP addresses. You also need to install qemu-guest-agent inside it." /></div>
            <F label="Disk controller (SCSI)" help="How SCSI disks are attached. The default is the fastest."><Sel value={s.scsihw} onChange={(v) => set({ scsihw: v })} options={SCSIHW} /></F>
            {adv && <F label="Display" help="The virtual graphics card."><Sel value={s.vga} onChange={(v) => set({ vga: v })} options={VGA} /></F>}
          </div>
        )}

        {step === 'disks' && (
          <div className="wiz-disks">
            <div className="wiz-disklist">
              {s.disks.map((d, i) => (
                <div key={i} className={`wiz-disk ${i === diskIdx ? 'on' : ''}`}>
                  <button type="button" onClick={() => setSel(i)}><b>{diskKeys[i] || `disk ${i + 1}`}</b><span>{d.size || '?'} GB on {d.storage || '?'}</span></button>
                  <button type="button" className="x" aria-label="Remove this disk" title="Remove this disk" onClick={() => { set({ disks: s.disks.filter((_, k) => k !== i) }); setSel(0); }}>×</button>
                </div>
              ))}
              <button type="button" className="btn sm" disabled={!storeOpts.length || s.disks.length >= 8} onClick={() => { set({ disks: [...s.disks, newDisk(storeOpts[0][0], win ? 'sata' : 'scsi')] }); setSel(s.disks.length); }}>Add a disk</button>
              {!storeOpts.length && <p className="help">No storage on this host can hold virtual machine disks.</p>}
            </div>
            {disk ? (
              <div className="wiz-grid">
                <F label="Size (GB)"><Num value={disk.size} min={1} onChange={(v) => setDisk(diskIdx, { size: v })} /></F>
                <F label="Keep it on"><Sel value={disk.storage} onChange={(v) => setDisk(diskIdx, { storage: v, format: '' })} options={storeOpts} /></F>
                <F label="Attach as" help={win && disk.bus !== 'sata' && disk.bus !== 'ide' ? 'Windows setup only sees this disk after you load the VirtIO drivers.' : 'SCSI with the VirtIO controller is the best choice for Linux.'}><Sel value={disk.bus} onChange={(v) => setDisk(diskIdx, { bus: v })} options={BUSES.map(([v, l]) => [v, l])} /></F>
                {adv && FILE_STORES.includes(storeType(disk.storage)) && <F label="File format" help="qcow2 supports snapshots on file storage."><Sel value={disk.format} onChange={(v) => setDisk(diskIdx, { format: v })} options={[['', 'Automatic'], ['qcow2', 'QEMU image (qcow2)'], ['raw', 'Raw'], ['vmdk', 'VMware (vmdk)']]} /></F>}
                {adv && <F label="Cache" help="Leave on the default unless you know you need another mode."><Sel value={disk.cache} onChange={(v) => setDisk(diskIdx, { cache: v })} options={CACHES} /></F>}
                <div className="span wiz-checks">
                  <Chk checked={disk.discard} onChange={(v) => setDisk(diskIdx, { discard: v })} label="Give freed space back (discard)" help="Good on thin storage and SSDs." />
                  {disk.bus !== 'virtio' && <Chk checked={disk.ssd} onChange={(v) => setDisk(diskIdx, { ssd: v })} label="Present it as an SSD" />}
                  {(disk.bus === 'virtio' || (disk.bus === 'scsi' && s.scsihw === 'virtio-scsi-single')) && <Chk checked={disk.iothread} onChange={(v) => setDisk(diskIdx, { iothread: v })} label="Own IO thread" help="Faster under load." />}
                  {adv && <Chk checked={disk.backup} onChange={(v) => setDisk(diskIdx, { backup: v })} label="Include in backups" />}
                </div>
              </div>
            ) : (
              <p className="muted">This virtual machine has no disk. That is fine for a live system that runs from the install image; otherwise add one.</p>
            )}
          </div>
        )}

        {step === 'cpu' && (
          <div className="wiz-grid">
            <F label="Cores" help="How many processor cores it may use."><Num value={s.cores} min={1} onChange={(v) => set({ cores: v })} /></F>
            <F label="Sockets" help={`Leave at 1 unless the software inside is licensed per socket. Total: ${(Number(s.sockets) || 0) * (Number(s.cores) || 0)} cores.`}><Num value={s.sockets} min={1} max={4} onChange={(v) => set({ sockets: v })} /></F>
            <F label="Processor type" wide help="The default works on every host and allows moving the machine between hosts. Host is the fastest, and exposes every feature of this server's processor."><Sel value={s.cpu} onChange={(v) => set({ cpu: v })} options={CPUS} /></F>
            {adv && <F label="CPU limit" help="Cap on processor time, in cores (for example 1.5). Empty means no limit."><Num value={s.cpulimit} min={0} max={128} placeholder="no limit" onChange={(v) => set({ cpulimit: v })} /></F>}
            {adv && <div><Chk checked={s.numa} onChange={(v) => set({ numa: v })} label="Enable NUMA" help="Only useful on servers with more than one physical processor." /></div>}
          </div>
        )}

        {step === 'memory' && (
          <div className="wiz-grid">
            <F label="Memory (MiB)" help={`${(Number(s.memory) / 1024 || 0).toFixed(Number(s.memory) % 1024 ? 2 : 0)} GB. 1024 MiB is 1 GB.`}><Num value={s.memory} min={16} onChange={(v) => set({ memory: v })} /></F>
            <div className="wiz-quick">
              {[1, 2, 4, 8, 16, 32].map((g) => <button key={g} type="button" className="btn sm" aria-pressed={Number(s.memory) === g * 1024} onClick={() => set({ memory: g * 1024 })}>{g} GB</button>)}
            </div>
            <div className="span"><Chk checked={s.balloonOn} onChange={(v) => set({ balloonOn: v })} label="Let the host reclaim unused memory (ballooning)" help="Recommended. Turn it off for systems without the balloon driver, or when memory must be fixed." /></div>
            {adv && s.balloonOn && <F label="Minimum memory (MiB)" help="The least it is guaranteed when the host runs short. Empty means the same as the memory above."><Num value={s.balloon} min={0} placeholder={String(s.memory)} onChange={(v) => set({ balloon: v })} /></F>}
          </div>
        )}

        {step === 'network' && (
          <div className="wiz-grid">
            <div className="span"><Chk checked={s.nonet} onChange={(v) => set({ nonet: v })} label="No network card" /></div>
            {!s.nonet && (
              <>
                <F label="Connect to" help="The bridge is the virtual switch that links it to your network."><Sel value={s.bridge} onChange={(v) => set({ bridge: v })} options={cx.bridges.map((b) => [b, b])} /></F>
                <F label="Network card" help={win && s.model === 'virtio' ? 'Windows needs the VirtIO drivers for this card.' : undefined}><Sel value={s.model} onChange={(v) => set({ model: v })} options={NICS} /></F>
                <F label="VLAN tag" help="Only if your network uses VLANs."><Num value={s.tag} min={1} max={4094} placeholder="none" onChange={(v) => set({ tag: v })} /></F>
                {adv && <F label="MAC address" help="Empty lets Proxmox make one up."><Txt value={s.mac} onChange={(v) => set({ mac: v })} placeholder="automatic" /></F>}
                {adv && <F label="Speed limit (MB/s)"><Num value={s.rate} min={0} placeholder="unlimited" onChange={(v) => set({ rate: v })} /></F>}
                <div className="span wiz-checks">
                  <Chk checked={s.firewall} onChange={(v) => set({ firewall: v })} label="Proxmox firewall" help="Applies the firewall rules set for this machine, if any." />
                  {adv && <Chk checked={s.linkDown} onChange={(v) => set({ linkDown: v })} label="Start with the cable unplugged" />}
                </div>
              </>
            )}
          </div>
        )}

        {step === 'confirm' && (
          <div>
            <p className="wiz-sum">
              <b>{body.name || 'Unnamed'}</b> (ID {s.vmid}) on {s.node}: {body.sockets * body.cores} {body.sockets * body.cores === 1 ? 'core' : 'cores'}, {bytes(Number(s.memory) * 1048576)} memory,{' '}
              {s.disks.length ? s.disks.map((d) => `${d.size} GB on ${d.storage}`).join(' + ') : 'no disk'}, {s.nonet ? 'no network' : `network on ${s.bridge}`}.
            </p>
            {probs.length > 0 && (
              <div className="wiz-problem">
                <b>Fix these before creating it:</b>
                <ul>{probs.map((p, i) => <li key={i}><button type="button" onClick={() => setStep(p.step)}>{STEPS.find((x) => x[0] === p.step)[1]}</button> {p.msg}</li>)}</ul>
              </div>
            )}
            <div className="wiz-kv">
              <div className="h"><span>Setting</span><span>Value sent to Proxmox</span></div>
              {Object.keys(body).sort().map((k) => <div key={k}><span>{k}</span><span>{String(body[k])}</span></div>)}
            </div>
            <Chk checked={s.start} onChange={(v) => set({ start: v })} label="Start it as soon as it is created" />
            {err && <p className="wiz-problem">{err}</p>}
          </div>
        )}
      </div>

      <div className="dlg-foot wiz-foot">
        <label className="wiz-adv"><input type="checkbox" checked={adv} onChange={(e) => setAdv(e.target.checked)} /> Show advanced options</label>
        <button type="button" className="btn" onClick={() => close(null)}>Cancel</button>
        <button type="button" className="btn" disabled={idx === 0} onClick={() => go(STEPS[idx - 1][0])}>Back</button>
        {step === 'confirm' ? (
          <button type="button" className="btn primary" disabled={busy || probs.length > 0} onClick={create}>{busy ? 'Creating…' : 'Create virtual machine'}</button>
        ) : (
          <button type="button" className="btn primary" onClick={() => go(STEPS[idx + 1][0])}>Next</button>
        )}
      </div>
    </div>
  );
}
