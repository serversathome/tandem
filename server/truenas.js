import https from 'node:https';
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
  'replication.run_onetime',
  'rsynctask.run',
  'cloudsync.sync',
  'app.start',
  'app.stop',
  'app.upgrade',
  'update.download',
  'update.run',
  'vm.stop',
  'vm.restart',
  'virt.instance.start',
  'virt.instance.stop',
  'virt.instance.restart',
  'virt.instance.update',
  'container.stop',
  'cronjob.run',
  'filesystem.setperm',
  'filesystem.chown',
  'filesystem.setacl',
  'pool.export',
  'pool.expand',
]);
const LONG_JOB_WAIT_MS = 6000;

export function makeTrueNAS({ url, apiKey, username, verifyTls }) {
  const base = new URL(url);
  if (base.protocol !== 'https:') {
    throw new Error('The TrueNAS address must start with https:// (TrueNAS revokes API keys used over plain HTTP).');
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
          if (!ok) throw new Error('TrueNAS rejected the API key. Check the key' + (username ? ' and the user name it belongs to.' : '.'));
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

  // TrueNAS removed SMART results from its API, but its web shell is still
  // there. So Tandem runs a FIXED smartctl command line through that shell
  // (never anything a user typed) and reads the JSON reports back.
  async function runShell(command, timeoutMs = 60000) {
    const token = await raw('auth.generate_token', [120, {}, true, true]);
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`wss://${base.host}/websocket/shell`, { rejectUnauthorized: verifyTls, handshakeTimeout: 15000 });
      let buf = Buffer.alloc(0);
      let started = false;
      const timer = setTimeout(() => { ws.terminate(); reject(new Error('TrueNAS took too long to answer')); }, timeoutMs);
      const finish = () => { clearTimeout(timer); ws.close(); resolve(buf.toString('utf8').replace(/\r/g, '')); };
      ws.on('open', () => ws.send(JSON.stringify({ token })));
      ws.on('message', (data, isBinary) => {
        if (!started) {
          let m = {};
          try {
            m = JSON.parse(data.toString());
          } catch {}
          if (m.msg !== 'connected') { clearTimeout(timer); ws.close(); return reject(new Error((m.error && m.error.reason) || 'TrueNAS refused to open a shell for this API key')); }
          started = true;
          return setTimeout(() => ws.send(Buffer.from(command), { binary: true }), 500);
        }
        if (!isBinary) return;
        buf = Buffer.concat([buf, data]);
        if (buf.length > 16 * 1024 * 1024) { ws.terminate(); clearTimeout(timer); return reject(new Error('Too much output')); }
        if (buf.includes('TANDEM_END\r') || buf.includes('TANDEM_END\n')) finish();
      });
      ws.on('close', () => { if (started) finish(); });
      ws.on('error', (e) => { clearTimeout(timer); reject(new Error('Cannot reach TrueNAS: ' + e.message)); });
    });
  }
  const DISK_RE = /^(sd[a-z]{1,3}|nvme\d+n\d+)$/;
  // Run a command as root: directly when the key's user is root, through sudo otherwise.
  // A function, not a variable holding "sudo -n": TrueNAS users get zsh, which does not
  // split a variable into words, so the old "$S smartctl" form tried to run a program named "sudo -n".
  const SUDO = `S() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo -n "$@"; fi; };`;
  let smartCache = null;

  function digest(name, body) {
    let j;
    try {
      j = JSON.parse(body.slice(body.indexOf('{')));
    } catch {
      return { name, ok: false, error: body.trim().split('\n').slice(0, 2).join(' ').slice(0, 200) || 'No SMART data' };
    }
    const table = (j.ata_smart_attributes && j.ata_smart_attributes.table) || [];
    const rawOf = (id) => { const a = table.find((x) => x.id === id); return a ? a.raw.value : null; };
    const nv = j.nvme_smart_health_information_log || null;
    const tests = (((j.ata_smart_self_test_log || {}).standard || {}).table || []).slice(0, 12).map((t) => ({ type: t.type && t.type.string, status: t.status && t.status.string, passed: !!(t.status && t.status.passed), hours: t.lifetime_hours }));
    const nvTests = ((j.nvme_self_test_log || {}).table || []).slice(0, 12).map((t) => ({ type: t.self_test_code && t.self_test_code.string, status: t.self_test_result && t.self_test_result.string, passed: !!(t.self_test_result && t.self_test_result.value === 0), hours: t.power_on_hours }));
    const running = j.ata_smart_data && j.ata_smart_data.self_test && j.ata_smart_data.self_test.status && j.ata_smart_data.self_test.status.remaining_percent;
    return {
      name, ok: true,
      supported: !j.smart_support || j.smart_support.available !== false,
      passed: j.smart_status ? !!j.smart_status.passed : null,
      model: j.model_name, serial: j.serial_number, firmware: j.firmware_version,
      hours: j.power_on_time ? j.power_on_time.hours : null,
      cycles: j.power_cycle_count != null ? j.power_cycle_count : null,
      temp: j.temperature ? j.temperature.current : null,
      realloc: rawOf(5), pending: rawOf(197), uncorr: rawOf(198), crc: rawOf(199),
      nvme: nv ? { used: nv.percentage_used, spare: nv.available_spare, mediaErrors: nv.media_errors, warning: nv.critical_warning } : null,
      testRemaining: running != null ? running : null,
      tests: tests.length ? tests : nvTests,
      attrs: table.map((a) => ({ id: a.id, name: a.name, value: a.value, worst: a.worst, thresh: a.thresh, raw: a.raw.string, rawValue: a.raw.value, prefail: !!(a.flags && a.flags.prefailure), failed: a.when_failed && a.when_failed !== '' ? a.when_failed : null })),
      // the drive's Device Statistics log: a second, standardized set of counters
      stats: (((j.ata_device_statistics || {}).pages) || []).flatMap((p) => (p.table || []).filter((t) => !t.flags || t.flags.valid !== false).map((t) => ({ group: p.name, name: t.name, value: t.value, normalized: !!(t.flags && t.flags.normalized), alarm: !!(t.flags && t.flags.monitored_condition_met) }))),
      link: ((j.sata_phy_event_counters || {}).table || []).map((t) => ({ id: t.id, name: t.name, value: t.value })),
      nvmeLog: nv ? Object.fromEntries(Object.entries(nv).filter(([, v]) => typeof v === 'number')) : null,
      errors: j.ata_smart_error_log ? ((j.ata_smart_error_log.extended || j.ata_smart_error_log.summary || {}).count ?? null) : null,
      about: {
        family: j.model_family || null,
        form: j.form_factor ? j.form_factor.name : null,
        rpm: j.rotation_rate != null ? j.rotation_rate : null,
        speed: j.interface_speed && j.interface_speed.current ? j.interface_speed.current.string : null,
        speedMax: j.interface_speed && j.interface_speed.max ? j.interface_speed.max.string : null,
        sata: j.sata_version ? j.sata_version.string : null,
        sector: j.logical_block_size ? `${j.logical_block_size} / ${j.physical_block_size || j.logical_block_size}` : null,
        tempMin: j.temperature && j.temperature.lifetime_min ? j.temperature.lifetime_min : null,
        tempMax: j.temperature && j.temperature.lifetime_max ? j.temperature.lifetime_max : null,
        tempLimit: j.temperature && j.temperature.op_limit_max ? j.temperature.op_limit_max : null,
      },
    };
  }

  async function smartAll(force) {
    if (!force && smartCache && Date.now() - smartCache.t < 180000) return smartCache.data;
    const disks = (await raw('disk.query', [])).map((d) => d.name).filter((n) => DISK_RE.test(n));
    if (!disks.length) return [];
    const cmd = `stty -echo; ${SUDO} for d in ${disks.join(' ')}; do printf '\\nTANDEM_DISK %s\\n' $d; S smartctl -x --json=c /dev/$d 2>&1; done; printf '\\nTANDEM_END\\n'; exit\n`;
    const text = await runShell(cmd, 90000);
    const from = text.indexOf('\nTANDEM_DISK');
    const parts = (from >= 0 ? text.slice(from) : '').split('\nTANDEM_END')[0].split(/\nTANDEM_DISK (\S+)\n/);
    const data = [];
    for (let k = 1; k < parts.length; k += 2) data.push(digest(parts[k], parts[k + 1] || ''));
    smartCache = { t: Date.now(), data };
    return data;
  }
  async function smartTest(disk, kind) {
    if (!DISK_RE.test(String(disk))) throw new Error('Bad disk name');
    const t = kind === 'long' ? 'long' : 'short';
    const text = await runShell(`stty -echo; ${SUDO} printf '\\nTANDEM_OUT\\n'; S smartctl -t ${t} /dev/${disk} 2>&1; printf '\\nTANDEM_END\\n'; exit\n`, 30000);
    const out = (text.split('\nTANDEM_OUT\n')[1] || '').split('\nTANDEM_END')[0];
    smartCache = null;
    if (!/has begun|Self-test has started|test has begun/i.test(out)) throw new Error(out.trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 220) || 'The disk did not start the test');
    const eta = /Please wait (\d+) minutes/.exec(out);
    return { started: true, minutes: eta ? Number(eta[1]) : null };
  }

  // ---- Docker on this TrueNAS, without Tandem running there ----
  // The Docker engine only listens on a socket on its own machine. So for a
  // TrueNAS that Tandem does not run on, the same fixed-command shell that
  // reads disk health asks the engine instead: curl to the local socket, the
  // answer sent back base64-encoded. The paths come from Tandem's own fixed
  // list of operations (docker.js), never from the browser.
  const SOCK = '/var/run/docker.sock';
  const dockerCache = new Map(); // path -> { t, out }
  let dockerRefused = null; // { t, why } after the server said no
  let dockerBusy = 0;
  const dockerWait = [];
  async function oneAtATime(fn) {
    // a few shells at most, however many buttons were pressed
    if (dockerBusy >= 2) await new Promise((r) => dockerWait.push(r));
    dockerBusy++;
    try {
      return await fn();
    } finally {
      dockerBusy--;
      const next = dockerWait.shift();
      if (next) next();
    }
  }
  function shellOutput(text) {
    const body = (text.split('\nTANDEM_OUT\n')[1] || '').split('\nTANDEM_END')[0];
    const out = Buffer.from(body.replace(/\s+/g, ''), 'base64');
    // sudo's complaint arrives inside the encoded answer, so look for it after decoding
    if (/a password is required|not in the sudoers|may not run sudo/i.test(out.subarray(0, 400).toString('utf8') + body.slice(0, 400))) {
      throw new Error("the user this API key belongs to is not allowed to run Docker commands. In TrueNAS: Credentials, Users, edit that user, and tick \"Allow all sudo commands with no password\". Or use a key that belongs to root.");
    }
    return out;
  }
  async function dockerRequest(method, path, { raw: wantRaw = false, timeout = 30000 } = {}) {
    if (!/^\/[A-Za-z0-9/_.?=&%-]*$/.test(path) || !['GET', 'POST', 'DELETE'].includes(method)) throw new Error('Bad Docker request');
    const ttl = method !== 'GET' ? 0 : path === '/info' ? 60000 : 4000;
    const hit = dockerCache.get(path);
    if (ttl && hit && Date.now() - hit.t < ttl) return hit.out;
    if (!ttl) dockerCache.clear();
    // A refusal (no sudo rights, Docker off) is remembered for a minute, so a page that
    // keeps asking does not open a new shell on that server every few seconds.
    if (dockerRefused && Date.now() - dockerRefused.t < 60000) throw new Error(dockerRefused.why);
    if (!ready) await connect();
    else await ready;
    const secs = Math.ceil(timeout / 1000);
    const cmd = `stty -echo; ${SUDO} printf '\\nTANDEM_OUT\\n'; S curl -s --max-time ${secs} -X ${method} --unix-socket ${SOCK} -w '\\nTANDEM_CODE %{http_code}' 'http://d${path}' 2>&1 | base64 -w0; printf '\\nTANDEM_END\\n'; exit\n`;
    let buf;
    try {
      buf = shellOutput(await oneAtATime(() => runShell(cmd, timeout + 15000)));
    } catch (e) {
      if (/not allowed to run Docker/.test(e.message)) dockerRefused = { t: Date.now(), why: e.message };
      throw e;
    }
    dockerRefused = null;
    const mark = buf.lastIndexOf('\nTANDEM_CODE ');
    const code = mark >= 0 ? Number(buf.subarray(mark + 13).toString().trim()) : 0;
    const data = mark >= 0 ? buf.subarray(0, mark) : buf;
    if (!code) throw new Error('Docker did not answer on this TrueNAS. Apps may be switched off there, or the pool that holds them is not set.');
    let out = null;
    if (code >= 200 && code < 300) {
      if (wantRaw) out = data;
      else if (data.length) {
        try {
          out = JSON.parse(data.toString('utf8'));
        } catch {}
      }
    } else if (code !== 304) {
      let msg = `Docker answered ${code}`;
      try {
        msg = JSON.parse(data.toString('utf8')).message || msg;
      } catch {}
      throw Object.assign(new Error(msg), { status: code });
    }
    if (ttl) dockerCache.set(path, { t: Date.now(), out });
    return out;
  }
  // Usage numbers for every running container in one go: { id: stats }.
  async function dockerAllStats() {
    if (!ready) await connect();
    else await ready;
    const cmd = `stty -echo; ${SUDO} printf '\\nTANDEM_OUT\\n'; for i in $(S curl -s --max-time 10 --unix-socket ${SOCK} 'http://d/containers/json' | python3 -c 'import json,sys; print(" ".join(c["Id"] for c in json.load(sys.stdin)))' 2>/dev/null); do printf '%s ' "$i"; S curl -s --max-time 6 --unix-socket ${SOCK} "http://d/containers/$i/stats?stream=false&one-shot=true"; echo; done 2>&1 | base64 -w0; printf '\\nTANDEM_END\\n'; exit\n`;
    const text = shellOutput(await oneAtATime(() => runShell(cmd, 90000))).toString('utf8');
    const out = {};
    for (const line of text.split('\n')) {
      const sp = line.indexOf(' ');
      if (sp < 12) continue;
      try {
        out[line.slice(0, sp)] = JSON.parse(line.slice(sp + 1));
      } catch {}
    }
    return out;
  }

  async function call(method, params = []) {
    if (method === 'tandem.realtime' || method === 'tandem.history') {
      if (!ready) await connect();
      else await ready;
      return method === 'tandem.history' ? history : realtime;
    }
    if (method === 'tandem.smart' || method === 'tandem.smarttest') {
      if (!ready) await connect();
      else await ready;
      return method === 'tandem.smart' ? smartAll(!!params[0]) : smartTest(params[0], params[1]);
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
    const out = await raw(method, params, method === 'service.control' ? 150000 : 60000);
    // A job method answers with a job number straight away and does the work afterwards,
    // so the real outcome (including a refusal) has to be read from the job itself.
    if (typeof out === 'number' && (await isJob(method))) return waitJob(method, out, LONG_JOBS.has(method) ? LONG_JOB_WAIT_MS : 120000);
    return out;
  }

  const jobMethods = new Map(); // service -> Set of its job methods (null when it could not be read)
  async function isJob(method) {
    const svc = method.slice(0, method.lastIndexOf('.'));
    if (!jobMethods.has(svc)) {
      try {
        const m = await raw('core.get_methods', [svc]);
        jobMethods.set(svc, new Set(Object.keys(m || {}).filter((k) => m[k] && m[k].job)));
      } catch {
        jobMethods.set(svc, null);
      }
    }
    const set = jobMethods.get(svc);
    return set ? set.has(method) : LONG_JOBS.has(method);
  }
  async function waitJob(method, id, maxMs) {
    const start = Date.now();
    let delay = 200;
    for (;;) {
      const found = await raw('core.get_jobs', [[['id', '=', id]]]);
      const job = Array.isArray(found) ? found[0] : null;
      if (!job || job.method !== method) return id; // not a job after all: hand back what TrueNAS said
      if (job.state === 'SUCCESS') return job.result === undefined ? null : job.result;
      if (job.state === 'FAILED' || job.state === 'ABORTED') {
        const err = new Error(String(job.error || `TrueNAS reported the job as ${job.state.toLowerCase()}`).trim());
        err.status = 422;
        throw err;
      }
      if (Date.now() - start > maxMs) return { tandem_job_running: true, job: id };
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(1500, Math.round(delay * 1.5));
    }
  }

  // Fetch a file TrueNAS generates (its configuration backup, for one): ask for a
  // one-time download link, then collect it over https.
  async function download(method, args, filename) {
    if (!ready) await connect();
    else await ready;
    const got = await raw('core.download', [method, args, filename]);
    const link = Array.isArray(got) ? got[1] : null;
    if (!link) throw new Error('TrueNAS did not offer a download.');
    return new Promise((resolve, reject) => {
      const req = https.get({ host: base.hostname, port: base.port || 443, path: link, rejectUnauthorized: verifyTls, timeout: 120000 }, (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => { size += c.length; if (size > 256 * 1024 * 1024) req.destroy(new Error('File too large')); else chunks.push(c); });
        res.on('end', () => (res.statusCode === 200 ? resolve(Buffer.concat(chunks)) : reject(new Error(`TrueNAS answered ${res.statusCode} for the download`))));
      });
      req.on('timeout', () => req.destroy(new Error('The download took too long')));
      req.on('error', reject);
    });
  }

  // Drop the connection for good (the server was removed or its details changed).
  function close() {
    try {
      if (sock) sock.close();
    } catch {}
    sock = null;
    ready = null;
  }

  return { call, close, download, docker: { request: dockerRequest, allStats: dockerAllStats } };
}
