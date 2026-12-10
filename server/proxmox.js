import http from 'node:http';
import https from 'node:https';

// Thin client for the Proxmox VE REST API, authenticated with an API token
// ("user@realm!tokenid=secret"). Proxmox Backup Server speaks the same dialect with a
// different header, so it uses this too (auth and product say which).
export function makeProxmox({ url, token, verifyTls, auth, product = 'Proxmox', peers }) {
  const base = new URL(url);
  // A cluster answers on any of its nodes. The address the person typed comes first; when it
  // cannot be reached at all, the other nodes are tried and the one that answers is kept.
  let hosts = [base.hostname, ...(Array.isArray(peers) ? peers : []).filter((h) => h && h !== base.hostname)];
  let cur = 0;
  let lookBack = 0;
  const NO_LINK = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'EHOSTDOWN', 'ENOTFOUND', 'EAI_AGAIN']);
  const secure = base.protocol === 'https:';
  const lib = secure ? https : http;
  const agent = secure
    ? new https.Agent({ keepAlive: true, rejectUnauthorized: verifyTls })
    : new http.Agent({ keepAlive: true });

  async function request(method, path, body) {
    // while on another node, look in on the usual address once a minute and go back when it answers
    let start = cur;
    if (cur !== 0 && Date.now() > lookBack) { lookBack = Date.now() + 60000; start = 0; }
    let last;
    for (let k = 0; k < hosts.length; k++) {
      const i = (start + k) % hosts.length;
      try {
        const out = await attempt(hosts[i], method, path, body);
        if (i !== 0 && cur === 0) lookBack = Date.now() + 60000;
        cur = i;
        return out;
      } catch (e) {
        if (!e.noLink || hosts.length < 2) throw e;
        last = e;
      }
    }
    throw last;
  }

  function attempt(host, method, path, body) {
    return new Promise((resolve, reject) => {
      let fullPath = '/api2/json' + path;
      let payload = null;
      const hasBody = body && Object.keys(body).length > 0;
      if (method === 'GET' || method === 'DELETE') {
        if (hasBody) fullPath += '?' + new URLSearchParams(body).toString();
      } else {
        payload = JSON.stringify(body || {});
      }
      const headers = { Authorization: auth || 'PVEAPIToken=' + token, Accept: 'application/json' };
      if (payload != null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      const req = lib.request(
        {
          host,
          port: base.port || (secure ? 443 : 80),
          method,
          path: fullPath,
          headers,
          agent,
          timeout: 30000,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try {
              json = JSON.parse(text);
            } catch {}
            if (res.statusCode >= 200 && res.statusCode < 300) return resolve(json ? json.data : null);
            let msg = res.statusMessage || `${product} request failed`;
            if (json && json.errors) {
              msg += ': ' + Object.entries(json.errors).map(([k, v]) => `${k}: ${String(v).trim()}`).join('; ');
            }
            if (res.statusCode === 401) msg = `${product} rejected the API token (401). Check that the token was copied completely and has not expired. A server that has just joined a cluster loses its own tokens and uses the cluster's from then on.`;
            if (res.statusCode === 403) msg = `${product} says this token may not see that (403). Give the token the permission described in Tandem's setup steps.`;
            const err = new Error(msg);
            err.status = res.statusCode;
            reject(err);
          });
        }
      );
      // a machine that is switched off often swallows the connection attempt: do not wait long for it
      let knock = null;
      req.on('socket', (sock) => {
        if (!sock.connecting) return;
        knock = setTimeout(() => req.destroy(Object.assign(new Error('no answer'), { code: 'ETIMEDOUT' })), 6000);
        sock.once('connect', () => clearTimeout(knock));
      });
      req.on('close', () => clearTimeout(knock));
      req.on('timeout', () => req.destroy(Object.assign(new Error(`${product} did not answer in time`), { slow: true })));
      req.on('error', (e) => {
        const err = new Error(e.slow ? e.message : `Cannot reach ${product}: ` + e.message);
        // Never reached it: safe to ask another node. A read that got no answer is safe to repeat too.
        err.noLink = NO_LINK.has(e.code) || (method === 'GET' && (e.slow || e.code === 'ECONNRESET'));
        reject(err);
      });
      if (payload != null) req.write(payload);
      req.end();
    });
  }

  // A GET whose answer is handed over as it arrives (a file out of a backup), not parsed.
  function stream(path, query) {
    return new Promise((resolve, reject) => {
      const req = lib.request(
        { host: hosts[cur], port: base.port || (secure ? 443 : 80), method: 'GET', path: '/api2/json' + path + (query ? '?' + new URLSearchParams(query).toString() : ''), headers: { Authorization: auth || 'PVEAPIToken=' + token }, agent },
        (res) => {
          if (res.statusCode === 200) return resolve(res);
          const chunks = [];
          res.on('data', (c) => chunks.length < 20 && chunks.push(c));
          res.on('end', () => {
            let msg = res.statusMessage || `${product} request failed`;
            try { const j = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (j && j.errors) msg += ': ' + Object.values(j.errors).join('; '); } catch {}
            reject(new Error(msg));
          });
        }
      );
      req.on('error', (e) => reject(new Error(`Cannot reach ${product}: ` + e.message)));
      req.end();
    });
  }

  return {
    request,
    stream,
    // the other nodes of the cluster, learned once connected
    setPeers(list) {
      const now = hosts[cur];
      hosts = [base.hostname, ...(Array.isArray(list) ? list : []).filter((h) => h && h !== base.hostname)];
      cur = Math.max(0, hosts.indexOf(now));
    },
    // where requests are going right now (differs from the typed address after a fallback)
    liveUrl: () => `${base.protocol}//${hosts[cur].includes(':') ? `[${hosts[cur]}]` : hosts[cur]}${base.port ? ':' + base.port : ''}`,
    fellBack: () => cur !== 0,
  };
}
