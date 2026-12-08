import fs from 'node:fs';

const env = process.env;

function bool(v, dflt) {
  if (v == null || v === '') return dflt;
  return /^(1|true|yes|on)$/i.test(v.trim());
}

// Every secret can also be given as NAME_FILE (Docker secrets).
function secret(name) {
  if (env[name + '_FILE']) return fs.readFileSync(env[name + '_FILE'], 'utf8').trim();
  return (env[name] || '').trim();
}

const url = (v) => (v || '').trim().replace(/\/+$/, '');

export const config = {
  port: Number(env.PORT) || 8080,
  demo: bool(env.DEMO_MODE, false),
  readOnly: bool(env.READ_ONLY, false),
  shell: bool(env.ENABLE_SHELL, false),
  communityScripts: bool(env.COMMUNITY_SCRIPTS, true),
  // Public demo: start over with fresh sample data every N minutes (0 = never).
  demoResetMinutes: Math.max(0, Number(env.DEMO_RESET_MINUTES) || 0),
  scriptIcons: bool(env.SCRIPT_ICONS, true),
  allowedHosts: (env.ALLOWED_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  updateCheck: {
    enabled: bool(env.UPDATE_CHECK, true),
    url: (env.UPDATE_CHECK_URL || `https://api.github.com/repos/${(env.TANDEM_REPO || 'serversathome/tandem').trim()}/releases/latest`).trim(),
  },
  docker: { host: (env.DOCKER_HOST || '').trim(), enabled: bool(env.DOCKER_ENABLED, true) },
  proxmox: {
    url: url(env.PROXMOX_URL),
    token: secret('PROXMOX_API_TOKEN'),
    verifyTls: bool(env.PROXMOX_VERIFY_TLS, false),
  },
  truenas: {
    url: url(env.TRUENAS_URL),
    apiKey: secret('TRUENAS_API_KEY'),
    username: (env.TRUENAS_USERNAME || '').trim(),
    verifyTls: bool(env.TRUENAS_VERIFY_TLS, false),
  },
};
