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
    if (method === 'tandem.realtime') {
      if (!ready) await connect();
      else await ready;
      return realtime;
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
