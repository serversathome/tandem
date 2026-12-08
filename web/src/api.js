async function call(body) {
  const r = await fetch('/api/call', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tandem': '1' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({ error: r.statusText || 'Request failed' }));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j.data;
}

// Proxmox VE REST API (paths are relative to /api2/json).
export const pve = {
  get: (path, params) => call({ target: 'pve', method: 'GET', path, body: params }),
  post: (path, body) => call({ target: 'pve', method: 'POST', path, body }),
  put: (path, body) => call({ target: 'pve', method: 'PUT', path, body }),
  del: (path, params) => call({ target: 'pve', method: 'DELETE', path, body: params }),
};

// TrueNAS middleware method call, e.g. tn('pool.query').
export const tn = (method, ...params) => call({ target: 'tn', method, params });

// Docker engine operation, e.g. docker('list') or docker('restart', { id }).
export const docker = (op, args) => call({ target: 'docker', op, args });

// Community script catalog (list, refresh).
export const catalog = (op) => call({ target: 'catalog', op });

export async function getStatus() {
  const r = await fetch('/api/status');
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}
