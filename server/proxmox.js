import http from 'node:http';
import https from 'node:https';

// Thin client for the Proxmox VE REST API, authenticated with an API token
// ("user@realm!tokenid=secret"). Proxmox Backup Server speaks the same dialect with a
// different header, so it uses this too (auth and product say which).
export function makeProxmox({ url, token, verifyTls, auth, product = 'Proxmox' }) {
  const base = new URL(url);
  const secure = base.protocol === 'https:';
  const lib = secure ? https : http;
  const agent = secure
    ? new https.Agent({ keepAlive: true, rejectUnauthorized: verifyTls })
    : new http.Agent({ keepAlive: true });

  function request(method, path, body) {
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
          host: base.hostname,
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
      req.on('timeout', () => req.destroy(new Error(`${product} did not answer in time`)));
      req.on('error', (e) => reject(new Error(`Cannot reach ${product}: ` + e.message)));
      if (payload != null) req.write(payload);
      req.end();
    });
  }

  // A GET whose answer is handed over as it arrives (a file out of a backup), not parsed.
  function stream(path, query) {
    return new Promise((resolve, reject) => {
      const req = lib.request(
        { host: base.hostname, port: base.port || (secure ? 443 : 80), method: 'GET', path: '/api2/json' + path + (query ? '?' + new URLSearchParams(query).toString() : ''), headers: { Authorization: auth || 'PVEAPIToken=' + token }, agent },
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

  return { request, stream };
}
