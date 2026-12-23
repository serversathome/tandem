import React, { useContext } from 'react';
import { hostCronAction } from './api.js';
import { StatusCtx } from './ctx.js';
import { useLive } from './hooks.js';
import { bytes, pct } from './format.js';
import { Meter } from './ui.jsx';

// Swap (overflow memory on disk) of every machine on one Proxmox server, by its ID.
// Containers: how much each uses of its own allowance, from Proxmox. Virtual machines:
// Proxmox cannot see inside them, but the host knows how much of each one's memory it has
// moved to its own swap; that is read over shell access, so it is missing without it.
export async function guestSwap(api, server, demo) {
  const nodes = (await api.get('/nodes')).filter((n) => n.status === 'online');
  const [lists, vms, hosts] = await Promise.all([
    Promise.all(nodes.map((n) => api.get(`/nodes/${n.node}/lxc`).catch(() => []))),
    server && (server.shell || demo) ? hostCronAction(server.id, 'vmswap').catch(() => null) : null,
    // A virtual machine has no allowance of its own: what limits it is the host's swap space.
    Promise.all(nodes.map((n) => api.get(`/nodes/${n.node}/status`).then((x) => [n.node, x.swap || {}]).catch(() => [n.node, {}]))),
  ]);
  const byNode = Object.fromEntries(hosts);
  const out = {};
  for (const c of lists.flat()) out[c.vmid] = { used: Number(c.swap) || 0, max: Number(c.maxswap) || 0 };
  for (const [id, used] of Object.entries(vms || {})) out[id] = { used, hosts: byNode };
  return out;
}

export function useGuestSwap(api, server, on = true) {
  const status = useContext(StatusCtx);
  const st = useLive(() => (on ? guestSwap(api, server, status.demo).catch(() => ({})) : Promise.resolve({})), [server && server.id, server && server.shell, on], 10000);
  return st.data || {};
}

// One machine's swap as { used, max, text, hint }, or null when it is not known.
export function swapOfGuest(g, swap) {
  if (g.status !== 'running' || !swap) return null;
  if (!swap.hosts) return { used: swap.used, max: swap.max, text: `${bytes(swap.used)} / ${bytes(swap.max)}`, hint: `Uses ${bytes(swap.used)} of the ${bytes(swap.max)} of swap this container may use.` };
  const h = swap.hosts[g.node] || {};
  const max = Number(h.total) || 0;
  return {
    used: swap.used, max, vm: true, text: max ? `${bytes(swap.used)} / ${bytes(max)}` : bytes(swap.used),
    hint: `The host has moved ${bytes(swap.used)} of this virtual machine's memory to its own swap${max ? `, which is ${bytes(max)} in size and has ${bytes(h.used)} in use by everything on the host` : ''}. Swap used inside the machine is not visible to Proxmox.`,
  };
}
export function SwapCell({ g, swap, label }) {
  if (g.status !== 'running') return label ? null : '-';
  const s = swapOfGuest(g, swap);
  if (!s) return label ? null : <span className="muted" title={g.type === 'qemu' ? 'Proxmox does not report this for virtual machines. With shell access to the host, Tandem can show how much of its memory was moved to swap.' : undefined}>-</span>;
  if (!s.max && !s.used) return label ? null : <span className="muted">Off</span>;
  return <Meter compact metric="mem" label={label} value={pct(s.used, s.max)} text={label ? bytes(s.used) : s.text} hint={s.hint} />;
}
// Where the window is too narrow for a Swap column, the same bar sits under Memory instead.
export const SwapUnder = ({ below, ...p }) => <div className={`swap-under swap-under-${below}`}><SwapCell {...p} label="Swap" /></div>;
export const swapSort = (g, swap) => (g.status === 'running' && swap ? swap.used : null);
