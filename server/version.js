import https from 'node:https';

// Checks whether a newer Tandem has been released, by asking GitHub for the
// latest release of the project. One small request every 12 hours; nothing
// about this installation is sent. Turn it off with UPDATE_CHECK=false.

const cmp = (a, b) => {
  const x = String(a).replace(/^v/, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const y = String(b).replace(/^v/, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};

function getJson(url, redirects = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'Tandem-update-check', Accept: 'application/vnd.github+json' }, timeout: 10000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(getJson(new URL(res.headers.location, url).toString(), redirects - 1));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

export function makeVersionCheck({ current, enabled, url }) {
  const state = { current, latest: null, available: false, url: null, notes: null, checked: null, enabled };
  async function check() {
    try {
      const r = await getJson(url);
      const tag = r.tag_name || r.name;
      if (!tag || r.draft || r.prerelease) return;
      state.latest = String(tag).replace(/^v/, '');
      state.available = cmp(state.latest, current) > 0;
      state.url = r.html_url || null;
      state.notes = typeof r.body === 'string' ? r.body.slice(0, 4000) : null;
      state.checked = new Date().toISOString();
    } catch {
      // No release yet, offline, or GitHub unreachable: stay quiet.
    }
  }
  if (enabled) {
    setTimeout(check, 3000).unref();
    setInterval(check, 12 * 3600 * 1000).unref();
  }
  return { state };
}
