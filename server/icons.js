import https from 'node:https';

// App icons for the Script library. They come from the selfh.st icon collection
// (https://selfh.st/icons, served by the jsDelivr CDN), fetched by Tandem itself
// and handed to the browser from Tandem's own address, so the browser never
// talks to a third party and the page's security policy stays "self only".
// Results (hits and misses) are kept in memory.

const BASE = 'https://cdn.jsdelivr.net/gh/selfhst/icons/webp/';
const MAX = 2000;
const MISS_TTL = 6 * 3600 * 1000;
const cache = new Map(); // key -> { buf } | { miss: time }
const waiting = new Map();

function fetchOne(name) {
  return new Promise((resolve) => {
    const req = https.get(`${BASE}${name}.webp`, { headers: { 'User-Agent': 'Tandem-script-catalog' }, timeout: 8000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return resolve(null);
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 400000) req.destroy();
        else chunks.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', () => resolve(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

const clean = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

// Scripts are named like "homeassistant" while icons are named like
// "home-assistant", so try the display name first, then the script name.
function candidates(slug, name, icon) {
  const s = clean(slug).replace(/-vm$/, '');
  const n = clean(name);
  const out = [clean(icon), n, s, n.replace(/-(server|lxc|vm|ce|oss)$/, ''), s.replace(/-(server|ce|oss)$/, ''), n.replace(/-/g, '')];
  return [...new Set(out.filter(Boolean))].slice(0, 5);
}

export async function scriptIcon(slug, name, icon) {
  const key = `${clean(slug)}|${clean(name)}|${clean(icon)}`;
  if (key === '||') return null;
  const hit = cache.get(key);
  if (hit && (hit.buf || Date.now() - hit.miss < MISS_TTL)) return hit.buf || null;
  if (waiting.has(key)) return waiting.get(key);
  const job = (async () => {
    let buf = null;
    for (const c of candidates(slug, name, icon)) {
      buf = await fetchOne(c);
      if (buf && buf.length) break;
      buf = null;
    }
    if (cache.size >= MAX) cache.delete(cache.keys().next().value);
    cache.set(key, buf ? { buf } : { miss: Date.now() });
    waiting.delete(key);
    return buf;
  })();
  waiting.set(key, job);
  return job;
}
