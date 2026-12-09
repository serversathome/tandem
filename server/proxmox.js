import http from 'node:http';
import https from 'node:https';

// Thin client for the Proxmox VE REST API, authenticated with an API token
// ("user@realm!tokenid=secret").
export function makeProxmox({ url, token, verifyTls }) {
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
      const headers = { Authorization: 'PVEAPIToken=' + token, Accept: 'application/json' };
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
            let msg = res.statusMessage || 'Proxmox request failed';
            if (json && json.errors) {
              msg += ': ' + Object.entries(json.errors).map(([k, v]) => `${k}: ${String(v).trim()}`).join('; ');
            }
            if (res.statusCode === 401) msg = 'Proxmox rejected the API token (401). Check that the token was copied completely and has not expired.';
            const err = new Error(msg);
            err.status = res.statusCode;
            reject(err);
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error('Proxmox did not answer in time')));
      req.on('error', (e) => reject(new Error('Cannot reach Proxmox: ' + e.message)));
      if (payload != null) req.write(payload);
      req.end();
    });
  }

  return { request };
}
