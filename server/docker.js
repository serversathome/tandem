import fs from 'node:fs';
import http from 'node:http';

// Docker Engine API client. TrueNAS's own API only knows about catalog apps,
// so to manage every container (Dockge, Portainer, plain compose, docker run)
// Tandem talks to the Docker engine directly, the way Dockge and Portainer do.
//
// Only a fixed set of operations is exposed (see `ops`). There is no generic
// passthrough, no container create and no exec, so a caller of Tandem cannot
// use it to start a privileged container or get a shell on the host.

const DEFAULT_SOCKET = '/var/run/docker.sock';

export function dockerTarget(dockerHost) {
  const h = (dockerHost || '').trim();
  if (!h) return fs.existsSync(DEFAULT_SOCKET) ? { socketPath: DEFAULT_SOCKET } : null;
  if (h.startsWith('unix://')) return { socketPath: h.slice(7) };
  if (h.startsWith('/')) return { socketPath: h };
  const u = new URL(h.replace(/^tcp:\/\//, 'http://'));
  return { host: u.hostname, port: Number(u.port) || 2375 };
}

// Docker multiplexes stdout/stderr with 8-byte frame headers unless the
// container has a TTY. Strip the headers when they are there.
function demux(buf) {
  const looksFramed = buf.length >= 8 && buf[0] <= 2 && buf[1] === 0 && buf[2] === 0 && buf[3] === 0;
  if (!looksFramed) return buf.toString('utf8');
  const out = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    const size = buf.readUInt32BE(i + 4);
    out.push(buf.subarray(i + 8, i + 8 + size));
    i += 8 + size;
  }
  return Buffer.concat(out).toString('utf8');
}

// target: where the Docker engine is (a socket or a TCP address).
// via: use this instead to reach an engine some other way. It supplies
//   request(method, path, { raw, timeout }) with the same results as below, and
//   allStats() returning { id: statsJson } for every running container at once.
//   Tandem uses it for a TrueNAS it does not run on, through that server's shell.
export function makeDocker(target, via = null) {
  const request = via ? via.request : localRequest;
  function localRequest(method, path, { raw = false, timeout = 30000 } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({ ...target, method, path, headers: { Host: 'docker', Accept: 'application/json' }, timeout }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (res.statusCode >= 200 && res.statusCode < 300) {
            if (raw) return resolve(buf);
            if (!buf.length) return resolve(null);
            try {
              return resolve(JSON.parse(buf.toString('utf8')));
            } catch {
              return resolve(null);
            }
          }
          if (res.statusCode === 304) return resolve(null); // already in that state
          let msg = `Docker answered ${res.statusCode}`;
          try {
            msg = JSON.parse(buf.toString('utf8')).message || msg;
          } catch {}
          const err = new Error(msg);
          err.status = res.statusCode;
          reject(err);
        });
      });
      req.on('timeout', () => req.destroy(new Error('Docker did not answer in time')));
      req.on('error', (e) =>
        reject(new Error(e.code === 'EACCES' ? 'Tandem is not allowed to use the Docker socket. Run the container as root (user: "0") or add it to the docker group.' : 'Cannot reach Docker: ' + e.message))
      );
      req.end();
    });
  }

  const idOk = (id) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(String(id || ''));
  const need = (id) => {
    if (!idOk(id)) throw Object.assign(new Error('Bad container id'), { status: 400 });
    return encodeURIComponent(id);
  };

  /* ---- live stats sampler: only runs while someone is looking ---- */
  const stats = new Map(); // id -> { cpu, mem, limit, rx, tx, hist: [{t,cpu,mem}], prev }
  let lastAsked = 0;
  let timer = null;
  let busy = false;

  async function sampleOne(id) {
    absorb(id, await request('GET', `/containers/${id}/stats?stream=false&one-shot=true`, { timeout: 8000 }));
  }
  function absorb(id, s) {
    if (!s || !s.cpu_stats) return;
    const total = s.cpu_stats.cpu_usage ? s.cpu_stats.cpu_usage.total_usage : 0;
    const system = s.cpu_stats.system_cpu_usage || 0;
    const cpus = s.cpu_stats.online_cpus || 1;
    const m = s.memory_stats || {};
    const cache = m.stats ? m.stats.inactive_file || m.stats.total_inactive_file || 0 : 0;
    const mem = Math.max(0, (m.usage || 0) - cache);
    let rx = 0;
    let tx = 0;
    for (const n of Object.values(s.networks || {})) {
      rx += n.rx_bytes || 0;
      tx += n.tx_bytes || 0;
    }
    const now = Date.now();
    const e = stats.get(id) || { hist: [] };
    let cpu = null;
    let rxRate = null;
    let txRate = null;
    if (e.prev && system > e.prev.system && total >= e.prev.total) {
      cpu = ((total - e.prev.total) / (system - e.prev.system)) * cpus * 100;
      const dt = (now - e.prev.t) / 1000;
      if (dt > 0) {
        rxRate = Math.max(0, (rx - e.prev.rx) / dt);
        txRate = Math.max(0, (tx - e.prev.tx) / dt);
      }
    }
    e.prev = { total, system, rx, tx, t: now };
    e.cpu = cpu;
    e.cpus = cpus;
    e.mem = mem;
    e.limit = m.limit || null;
    e.rx = rxRate;
    e.tx = txRate;
    e.seen = now;
    if (cpu != null) {
      e.hist.push({ t: now, cpu, mem });
      if (e.hist.length > 60) e.hist.shift();
    }
    stats.set(id, e);
  }

  async function sampleAll() {
    if (busy) return;
    if (Date.now() - lastAsked > 45000) {
      clearInterval(timer);
      timer = null;
      return;
    }
    busy = true;
    try {
      if (via) {
        // one round trip for every container, instead of one each
        const all = await via.allStats();
        for (const [id, st] of Object.entries(all)) absorb(id, st);
        for (const [id, e] of stats) if (Date.now() - e.seen > 90000) stats.delete(id);
        return;
      }
      const list = await request('GET', '/containers/json');
      const ids = list.map((c) => c.Id);
      let i = 0;
      const worker = async () => {
        while (i < ids.length) {
          const id = ids[i++];
          await sampleOne(id).catch(() => {});
        }
      };
      await Promise.all(Array.from({ length: 6 }, worker));
      for (const [id, e] of stats) if (Date.now() - e.seen > 60000) stats.delete(id);
    } catch {
    } finally {
      busy = false;
    }
  }

  const ops = {
    info: async () => {
      const i = await request('GET', '/info');
      return { name: i.Name, version: i.ServerVersion, containers: i.Containers, running: i.ContainersRunning, images: i.Images, cpus: i.NCPU, memory: i.MemTotal, os: i.OperatingSystem };
    },
    list: () => request('GET', '/containers/json?all=true'),
    stats: async () => {
      lastAsked = Date.now();
      if (!timer) {
        timer = setInterval(sampleAll, via ? 20000 : 8000);
        timer.unref();
        sampleAll();
      }
      const out = {};
      for (const [id, e] of stats) out[id] = { cpu: e.cpu, cpus: e.cpus, mem: e.mem, limit: e.limit, rx: e.rx, tx: e.tx, hist: e.hist };
      return out;
    },
    inspect: async ({ id }) => {
      const c = await request('GET', `/containers/${need(id)}/json`);
      // Environment values routinely hold passwords and tokens: send names only.
      if (c && c.Config && Array.isArray(c.Config.Env)) c.Config.Env = c.Config.Env.map((e) => String(e).split('=')[0]);
      return c;
    },
    logs: async ({ id, tail }) => {
      const n = Math.max(10, Math.min(2000, Number(tail) || 300));
      const buf = await request('GET', `/containers/${need(id)}/logs?stdout=1&stderr=1&tail=${n}`, { raw: true });
      return demux(buf);
    },
    start: ({ id }) => request('POST', `/containers/${need(id)}/start`),
    stop: ({ id }) => request('POST', `/containers/${need(id)}/stop?t=20`, { timeout: 60000 }),
    restart: ({ id }) => request('POST', `/containers/${need(id)}/restart?t=20`, { timeout: 60000 }),
    remove: ({ id }) => request('DELETE', `/containers/${need(id)}?v=false&force=false`),
  };

  return { ops, readOps: new Set(['info', 'list', 'stats', 'inspect', 'logs']) };
}
