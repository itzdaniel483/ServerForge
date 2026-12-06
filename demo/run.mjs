// ServerForge public demo supervisor (claude-2). Zero dependencies, Node 20+. One container, three jobs:
//   1. run ServerForge (SF_DEMO=1) on 127.0.0.1:5000; the app generates its synthetic data from code into a throw-away DATA_DIR
//   2. run the demo gateway on :8080 (the only port exposed), which also serves /__demo/status
//   3. every hour on the hour (and on request over a local socket) wipe the data folder, regenerate and publish a new generation
// Reset hook: `node /demo/run.mjs reset` (no arguments, no input) talks to /tmp/demo-control.sock (mode 0600, never a TCP port)
// and prints one line: {"ok":true,"resetAt":"<ISO>","nextResetAt":"<ISO>"} or {"ok":false,"error":"..."}.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import crypto from 'node:crypto';
import http from 'node:http';

const ROOT = process.env.DEMO_ROOT || '/demo', APP = process.env.APP_DIR || '/app', TMP = process.env.DEMO_TMP || '/tmp';   // overridable for local tests only
const SOCK = TMP + '/demo-control.sock';
const DATA = TMP + '/demo-data', STATE = TMP + '/demo-state.json';
const APP_PORT = Number(process.env.APP_PORT || 5000);   // override for local tests only

if (process.argv[2] === 'reset') {
  const c = net.connect(SOCK);
  let out = '';
  c.on('data', (d) => { out += d; });
  c.on('end', () => { process.stdout.write(out.trim() + '\n'); process.exit(JSON.parse(out).ok ? 0 : 1); });
  c.on('error', () => { console.log('{"ok":false,"error":"demo is not running"}'); process.exit(1); });
  c.setTimeout(150000, () => { console.log('{"ok":false,"error":"timed out"}'); process.exit(1); });
} else main();

function main() {
  let app = null, state = 'resetting', generation = newGen(), resetAt = null, queue = Promise.resolve();
  const nextHour = () => new Date(Math.ceil((Date.now() + 1000) / 3600000) * 3600000).toISOString();
  function newGen() { return 'g_' + crypto.randomBytes(9).toString('base64url'); }
  function write() {
    fs.writeFileSync(STATE + '.tmp', JSON.stringify({ generation, state, resetAt }));
    fs.renameSync(STATE + '.tmp', STATE);
  }
  const health = () => new Promise((ok) => {
    const r = http.get({ host: '127.0.0.1', port: APP_PORT, path: '/', timeout: 2000 }, (x) => { x.resume(); ok(x.statusCode === 200); });
    r.on('error', () => ok(false)); r.on('timeout', () => { r.destroy(); ok(false); });
  });
  const stopApp = () => new Promise((done) => {
    if (!app) return done();
    const a = app; app = null; a.once('exit', () => done()); a.kill('SIGTERM'); setTimeout(() => a.kill('SIGKILL'), 4000);
  });
  async function reset() {
    state = 'resetting'; write();
    await stopApp();
    fs.rmSync(DATA, { recursive: true, force: true });
    fs.mkdirSync(DATA, { recursive: true });
    app = spawn('node', ['server.js'], {
      cwd: APP, stdio: 'inherit',
      env: { PATH: process.env.PATH, NODE_ENV: 'production', SF_DEMO: '1', PORT: String(APP_PORT), HOST: '127.0.0.1', HOME: DATA,
             DATA_DIR: DATA + '/data', SERVERS_ROOT: DATA + '/servers', BACKUPS_DIR: DATA + '/backups', CACHE_DIR: DATA + '/cache', STEAMCMD_DIR: DATA + '/steamcmd',
             JWT_SECRET: crypto.randomBytes(32).toString('hex') },   // new secret each reset
    });
    app.on('exit', (code) => { if (app && state === 'ready') { state = 'error'; write(); console.error('app exited', code); } });
    for (let i = 0; i < 40; i++) {
      if (await health()) { generation = newGen(); state = 'ready'; resetAt = nextHour(); write(); return { ok: true, resetAt: new Date().toISOString(), nextResetAt: resetAt }; }
      await new Promise((r) => setTimeout(r, 500));
    }
    state = 'error'; resetAt = null; write();
    return { ok: false, error: 'app did not become healthy' };
  }
  const queued = () => (queue = queue.then(reset, reset));   // concurrent resets run one after another
  fs.rmSync(SOCK, { force: true });
  net.createServer((c) => { queued().then((r) => c.end(JSON.stringify(r) + '\n')).catch(() => c.end('{"ok":false,"error":"reset failed"}\n')); })
    .listen(SOCK, () => fs.chmodSync(SOCK, 0o600));
  write();
  spawn('node', [ROOT + '/gateway.mjs'], {
    stdio: 'inherit',
    env: { PATH: process.env.PATH, GW_PORT: process.env.GW_PORT || '8080', GW_HOST: process.env.GW_HOST || '0.0.0.0', UPSTREAM_PORT: String(APP_PORT), STATE_FILE: STATE,
           BANNER_FILE: ROOT + '/demo-banner.js', PORTFOLIO_URL: process.env.PORTFOLIO_URL || '', DEMO_PROXY_TOKEN: process.env.DEMO_PROXY_TOKEN || '' },
  });
  queued();
  const tick = () => setTimeout(() => { queued(); tick(); }, Math.max(1000, Date.parse(nextHour()) - Date.now()));
  tick();
  process.on('SIGTERM', async () => { await stopApp(); process.exit(0); });
}
