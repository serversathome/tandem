import WebSocket from 'ws';

// Persistent JSON-RPC 2.0 client for the TrueNAS middleware websocket
// (wss://host/api/current). The REST API is deprecated and going away, and
// TrueNAS revokes any API key that is sent over plain HTTP, so only https
// URLs are accepted.
// Jobs that can run for minutes or hours. TrueNAS holds the reply to a job
// call until the job ends, so for these we stop waiting after a few seconds
// and let the caller follow the job in the job list instead.
const LONG_JOBS = new Set([
  'system.reboot',
  'system.shutdown',
  'pool.scrub.scrub',
  'zpool.scrub.run',
  'replication.run',
  'cloudsync.sync',
  'app.start',
  'app.stop',
  'update.download',
  'update.run',
]);
const LONG_JOB_WAIT_MS = 6000;

export function makeTrueNAS({ url, apiKey, username, verifyTls }) {
  const base = new URL(url);
  if (base.protocol !== 'https:') {
    throw new Error('TRUENAS_URL must start with https:// (TrueNAS revokes API keys used over plain HTTP).');
  }
  const wsUrl = `wss://${base.host}/api/current`;

  let sock = null;
  let ready = null;
  let nextId = 1;
  const pending = new Map();
  let realtime = null;
  const history = []; // rolling samples built from reporting.realtime events

  function raw(method, params = [], timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      if (!sock || sock.readyState !== WebSocket.OPEN) return reject(new Error('Not connected to TrueNAS'));
      const id = nextId++;
      const timer = timeoutMs
        ? setTimeout(() => {
            pending.delete(id);
            reject(new Error(`TrueNAS did not answer ${method} in time`));
          }, timeoutMs)
        : null;
      pending.set(id, { resolve, reject, timer });
      sock.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  function connect() {
    ready = new Promise((resolve, reject) => {
      const s = new WebSocket(wsUrl, { rejectUnauthorized: verifyTls, handshakeTimeout: 15000 });
      s.on('open', async () => {
        sock = s;
        try {
          // auth.login_with_api_key works on 25.04 through 27 and is due to be
          // removed in v28. auth.login_ex is its replacement but needs the
          // name of the user the key belongs to, so it is used when
          // TRUENAS_USERNAME is set.
          let ok;
          if (username) {
            const r = await raw('auth.login_ex', [{ mechanism: 'API_KEY_PLAIN', username, api_key: apiKey }]);
            ok = r && r.response_type === 'SUCCESS';
          } else {
            ok = await raw('auth.login_with_api_key', [apiKey]);
          }
          if (!ok) throw new Error('TrueNAS rejected the API key. Check TRUENAS_API_KEY' + (username ? ' and TRUENAS_USERNAME.' : '.'));
          raw('core.subscribe', ['reporting.realtime']).catch(() => {});
          resolve();
        } catch (e) {
          reject(e);
          s.close();
        }
      });
      s.on('message', (data) => {
        let m;
        try {
          m = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (m.id != null && pending.has(m.id)) {
          const p = pending.get(m.id);
          pending.delete(m.id);
          clearTimeout(p.timer);
          if (m.error) {
            const d = m.error.data || {};
            p.reject(new Error(d.reason || m.error.message || 'TrueNAS call failed'));
          } else p.resolve(m.result);
        } else if (m.method === 'collection_update' && m.params && m.params.collection === 'reporting.realtime') {
          realtime = m.params.fields || null;
          const f = realtime;
          if (f) {
            const sum = (obj, key) => Object.values(obj || {}).reduce((a, x) => a + (Number(x && x[key]) || 0), 0);
            const mem = f.memory || {};
            history.push({
              t: Date.now(),
              cpu: f.cpu && f.cpu.cpu ? f.cpu.cpu.usage : null,
              mem: mem.physical_memory_total != null && mem.physical_memory_available != null ? mem.physical_memory_total - mem.physical_memory_available : null,
              memTotal: mem.physical_memory_total || null,
              arc: mem.arc_size != null ? mem.arc_size : null,
              rx: sum(f.interfaces, 'received_bytes_rate'),
              tx: sum(f.interfaces, 'sent_bytes_rate'),
              dr: f.disks ? Number(f.disks.read_bytes) || 0 : null,
              dw: f.disks ? Number(f.disks.write_bytes) || 0 : null,
            });
            if (history.length > 300) history.shift();
          }
        }
      });
      s.on('close', () => {
        if (sock === s) sock = null;
        ready = null;
        for (const [, p] of pending) {
          clearTimeout(p.timer);
          p.reject(new Error('Connection to TrueNAS was lost'));
        }
        pending.clear();
      });
      s.on('error', (e) => reject(new Error('Cannot reach TrueNAS: ' + e.message)));
    });
    ready.catch(() => {
      ready = null;
    });
    return ready;
  }

  async function call(method, params = []) {
    if (method === 'tandem.realtime' || method === 'tandem.history') {
      if (!ready) await connect();
      else await ready;
      return method === 'tandem.history' ? history : realtime;
    }
    if (method === 'tandem.dircounts') {
      // How many plain sub-folders each path has, so the UI only offers to
      // open folders that actually contain something.
      if (!ready) await connect();
      else await ready;
      const paths = (Array.isArray(params[0]) ? params[0] : []).slice(0, 500).map(String);
      const out = {};
      let i = 0;
      const worker = async () => {
        while (i < paths.length) {
          const p = paths[i++];
          try {
            out[p] = await raw('filesystem.listdir', [p, [['type', '=', 'DIRECTORY'], ['is_mountpoint', '=', false]], { count: true }]);
          } catch {
            out[p] = 0;
          }
        }
      };
      await Promise.all(Array.from({ length: 8 }, worker));
      return out;
    }
    if (!ready) await connect();
    else await ready;
    if (LONG_JOBS.has(method)) {
      const job = raw(method, params, 0);
      job.catch(() => {});
      return Promise.race([job, new Promise((r) => setTimeout(() => r({ tandem_job_running: true }), LONG_JOB_WAIT_MS))]);
    }
    return raw(method, params, method === 'service.control' ? 150000 : 60000);
  }

  return { call };
}
