import React from 'react';
import { hostCronAction } from './api.js';
import { useLive } from './hooks.js';

// The processor temperature of a server on its own hardware (see server/cputemp.js). Null for
// virtual machines and containers, and where nothing can read it, and then nothing is shown.
export function useCpuTemp(serverId, on = true, every = 10000) {
  const st = useLive(() => (on && serverId ? hostCronAction(serverId, 'temp').catch(() => null) : Promise.resolve(null)), [serverId, on], every);
  return st.data || null;
}

// Judged against the processor's own limit when it reports one; most give 95 to 100 °C.
export function tempLevel({ now, limit }) {
  const top = limit || 95;
  return now >= top - 5 ? 'bad' : now >= top - 15 ? 'warn' : 'good';
}

export function CpuTemp({ temp }) {
  if (!temp) return null;
  const lvl = tempLevel(temp);
  const title = `The processor's hottest reading.${temp.limit ? ` It slows itself down or switches off at about ${temp.limit} °C.` : ' Most processors slow themselves down at 95 to 100 °C.'}`;
  return <span className={`cpu-temp t-${lvl}`} title={title}><b>{temp.now} °C</b>{lvl === 'bad' ? ', too hot: check its fans and airflow' : lvl === 'warn' ? ', running hot' : ' processor temperature'}</span>;
}
