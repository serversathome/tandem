import https from 'node:https';

// Catalog of the Proxmox VE Community Scripts (https://community-scripts.org),
// built straight from the project's GitHub repository: one request lists the
// scripts, then the first lines of each script give its name, tags and default
// size. Nothing is fetched until someone opens the Script library page, and
// the result is kept in memory for a day.

const REPO = 'community-scripts/ProxmoxVE';
const RAW = `https://raw.githubusercontent.com/${REPO}/main/`;
const TTL = 24 * 3600 * 1000;
const RETRY = 3600 * 1000; // sooner when the extra detail could not be read

function get(url, headers = {}, redirects = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'Tandem-script-catalog', ...headers }, timeout: 15000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).toString(), headers, redirects - 1));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => (res.statusCode >= 200 && res.statusCode < 300 ? resolve(Buffer.concat(chunks).toString('utf8')) : reject(new Error(`GitHub answered ${res.statusCode}`))));
    });
    req.on('timeout', () => req.destroy(new Error('GitHub did not answer in time')));
    req.on('error', reject);
  });
}

const pretty = (slug) => slug.split('-').map((w) => (w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ');

function parseHeader(path, text) {
  const slug = path.split('/')[1].replace(/\.sh$/, '');
  const kind = path.startsWith('vm/') ? 'vm' : 'ct';
  const v = {};
  for (const m of text.matchAll(/^var_(\w+)="\$\{var_\w+:-([^}]*)\}"/gm)) v[m[1]] = m[2];
  const app = /^APP="([^"]+)"/m.exec(text);
  const src = /^#\s*Source:\s*(\S+)/m.exec(text);
  return {
    slug, kind, path,
    name: app ? app[1] : pretty(slug.replace(/-vm$/, '')),
    tags: (v.tags || '').split(/[;,\s]+/).filter(Boolean),
    cpu: v.cpu ? Number(v.cpu) : null,
    ram: v.ram ? Number(v.ram) : null,
    disk: v.disk ? Number(v.disk) : null,
    os: v.os || null,
    version: v.version || null,
    unprivileged: v.unprivileged != null ? v.unprivileged === '1' : null,
    website: src ? src[1] : null,
  };
}

// Extra detail from the project's public scripts page: descriptions, categories, when each
// script was added and last changed, and how often each was installed in the last 30 days.
// The page carries it all as data for its own script list, so one request a day is enough.
// All of it is optional: if this fails the catalog still works without it.
const SCRIPTS_PAGE = 'https://community-scripts.org/scripts';

// The JSON object that starts at position i of a text.
function jsonAt(text, i) {
  let depth = 0;
  let quoted = false;
  for (let k = i; k < text.length; k++) {
    const c = text[k];
    if (quoted) {
      if (c === '\\') k++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{' || c === '[') depth++;
    else if ((c === '}' || c === ']') && --depth === 0) return JSON.parse(text.slice(i, k + 1));
  }
  throw new Error('incomplete data');
}

const day = (v) => Date.parse(String(v || '').replace(' ', 'T')) || null;
export function parseScriptsPage(html) {
  let text = '';
  for (const m of String(html).matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) text += JSON.parse(m[1]);
  const at = text.indexOf('"initData":{');
  if (at < 0) throw new Error('community-scripts.org changed its scripts page');
  const d = jsonAt(text, at + 11);
  const cats = new Map([...(d.categories || [])].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)).map((c) => [c.id, String(c.name)]));
  const installs = new Map((d.popularStats || []).map((x) => [x.slug, Number(x.installCount30d) || 0]));
  const bySlug = new Map();
  for (const x of d.scripts || []) {
    if (x.is_deleted || !x.slug) continue;
    const logo = /selfhst\/icons[^/]*\/(?:webp|png|svg)\/([a-z0-9-]+)\.(?:webp|png|svg)$/i.exec(String(x.logo || ''));
    bySlug.set(x.slug, {
      description: String(x.description || '').replace(/\s+/g, ' ').trim().slice(0, 400),
      categories: (x.categories || []).map((id) => cats.get(id)).filter(Boolean),
      added: day(x.script_created),
      updated: day(x.script_updated),
      icon: logo ? logo[1].toLowerCase() : null,
      dev: !!x.is_dev,
      disabled: !!x.is_disabled,
    });
  }
  if (!bySlug.size) throw new Error('community-scripts.org listed no scripts');
  return { bySlug, installs, categories: [...cats.values()] };
}

// Adds that detail to the scripts, and ranks them by installs.
export function addExtras(items, { bySlug, installs }) {
  for (const it of items) {
    const x = bySlug.get(it.slug) || bySlug.get(it.slug.replace(/-vm$/, ''));
    if (x) Object.assign(it, x);
    // exact match only: docker-vm is not the docker everyone installs
    if (installs.has(it.slug)) it.installs = installs.get(it.slug);
  }
  items.filter((it) => it.installs).sort((a, b) => b.installs - a.installs).forEach((it, k) => { it.rank = k + 1; });
}

export function makeCommunity({ enabled }) {
  const state = { items: [], loading: false, done: 0, total: 0, fetchedAt: null, error: null };
  const paths = new Set();
  let extras = null; // the last good answer from the scripts page

  async function refresh() {
    if (state.loading) return;
    state.loading = true;
    state.error = null;
    try {
      const tree = JSON.parse(await get(`https://api.github.com/repos/${REPO}/git/trees/main?recursive=1`, { Accept: 'application/vnd.github+json' }));
      const list = (tree.tree || []).map((t) => t.path).filter((p) => /^(ct|vm)\/[a-z0-9][a-z0-9-]*\.sh$/.test(p));
      state.total = list.length;
      state.done = 0;
      const items = [];
      let i = 0;
      const worker = async () => {
        while (i < list.length) {
          const p = list[i++];
          try {
            const text = await get(RAW + p, { Range: 'bytes=0-2400' });
            items.push(parseHeader(p, text));
          } catch {
            items.push(parseHeader(p, ''));
          }
          state.done++;
        }
      };
      await Promise.all(Array.from({ length: 12 }, worker));
      items.sort((a, b) => a.name.localeCompare(b.name));
      try {
        extras = parseScriptsPage(await get(SCRIPTS_PAGE, { 'User-Agent': 'Mozilla/5.0 (Tandem-script-catalog)' }));
        state.extrasError = null;
      } catch (e) {
        state.extrasError = e.message; // the details read last time, if any, are still used
      }
      if (extras) addExtras(items, extras);
      state.items = items;
      paths.clear();
      for (const it of items) paths.add(it.path);
      state.fetchedAt = Date.now();
    } catch (e) {
      state.error = e.message;
    } finally {
      state.loading = false;
    }
  }

  return {
    // Is this a script from the catalog? Used before Tandem will type its command into a shell.
    has: (path) => paths.has(path),
    command: (path) => `bash -c "$(curl -fsSL ${RAW}${path})"`,
    ops: {
      list: async () => {
        if (!enabled) return { disabled: true, items: [] };
        if (!state.loading && (!state.fetchedAt || Date.now() - state.fetchedAt > (state.extrasError ? RETRY : TTL))) refresh();
        return { items: state.items, loading: state.loading, done: state.done, total: state.total, fetchedAt: state.fetchedAt, error: state.error, repo: REPO, extras: !!extras, extrasError: state.extrasError || null, categories: extras ? extras.categories : [] };
      },
      refresh: async () => {
        if (enabled) {
          state.fetchedAt = null;
          refresh();
        }
        return { started: true };
      },
    },
  };
}

// A small fixed catalog for demo mode, so the demo never touches the network.
export function makeDemoCommunity() {
  const mk = (kind, slug, name, tags, cpu, ram, disk, os, version, website) => ({ slug, kind, path: `${kind}/${slug}.sh`, name, tags, cpu, ram, disk, os, version, unprivileged: kind === 'ct' ? true : null, website });
  const items = [
    mk('ct', 'adguard', 'AdGuard Home', ['adblock', 'dns'], 1, 512, 2, 'debian', '13', 'https://adguard.com/'),
    mk('ct', 'docker', 'Docker', ['docker', 'containers'], 2, 2048, 8, 'debian', '13', 'https://www.docker.com/'),
    mk('ct', 'homeassistant', 'Home Assistant', ['automation', 'smarthome'], 2, 2048, 16, 'debian', '13', 'https://www.home-assistant.io/'),
    mk('ct', 'immich', 'Immich', ['photos', 'media'], 4, 4096, 20, 'debian', '13', 'https://immich.app/'),
    mk('ct', 'jellyfin', 'Jellyfin', ['media'], 2, 2048, 16, 'ubuntu', '24.04', 'https://jellyfin.org/'),
    mk('ct', 'nextcloudpi', 'NextcloudPi', ['cloud', 'files'], 2, 2048, 8, 'debian', '13', 'https://nextcloudpi.com/'),
    mk('ct', 'nginxproxymanager', 'Nginx Proxy Manager', ['proxy'], 2, 1024, 4, 'debian', '13', 'https://nginxproxymanager.com/'),
    mk('ct', 'paperless-ngx', 'Paperless-ngx', ['documents'], 2, 2048, 10, 'debian', '13', 'https://docs.paperless-ngx.com/'),
    mk('ct', 'pihole', 'Pi-hole', ['adblock', 'dns'], 1, 512, 2, 'debian', '13', 'https://pi-hole.net/'),
    mk('ct', 'plex', 'Plex', ['media'], 2, 2048, 8, 'ubuntu', '24.04', 'https://www.plex.tv/'),
    mk('ct', 'uptimekuma', 'Uptime Kuma', ['monitoring'], 1, 1024, 4, 'debian', '13', 'https://uptime.kuma.pet/'),
    mk('ct', 'vaultwarden', 'Vaultwarden', ['passwords', 'security'], 4, 6144, 20, 'debian', '13', 'https://github.com/dani-garcia/vaultwarden'),
    mk('vm', 'haos-vm', 'Home Assistant OS', ['automation', 'smarthome'], null, null, null, null, null, 'https://www.home-assistant.io/'),
    mk('vm', 'debian-vm', 'Debian', ['os'], null, null, null, null, null, 'https://www.debian.org/'),
    mk('vm', 'ubuntu2404-vm', 'Ubuntu 24.04', ['os'], null, null, null, null, null, 'https://ubuntu.com/'),
    mk('vm', 'opnsense-vm', 'OPNsense', ['firewall', 'network'], null, null, null, null, null, 'https://opnsense.org/'),
  ];
  const paths = new Set(items.map((i) => i.path));
  const demoCats = [...new Set(items.map((it) => (it.tags[0] ? it.tags[0][0].toUpperCase() + it.tags[0].slice(1) : 'Other')))].filter((c) => c !== 'Other').sort();
  return {
    has: (p) => paths.has(p),
    command: (p) => `bash -c "$(curl -fsSL ${RAW}${p})"`,
    ops: { list: async () => ({ extras: true, items: items.map((it, k) => ({ ...it, description: `${it.name}, ready to run in its own ${it.kind === 'vm' ? 'virtual machine' : 'container'}. Sample description for the demo.`, categories: [it.tags[0] ? it.tags[0][0].toUpperCase() + it.tags[0].slice(1) : 'Other'], added: Date.now() - (k * 37 + 3) * 86400000, updated: Date.now() - ((k * 11) % 40) * 86400000, rank: ((k * 7) % items.length) + 1, installs: 5200 - ((k * 7) % items.length) * 320 })), categories: demoCats, extrasError: null, loading: false, done: items.length, total: items.length, fetchedAt: Date.now(), error: null, repo: REPO, demo: true }), refresh: async () => ({ started: true }) },
  };
}
