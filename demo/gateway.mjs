// ServerForge demo gateway (claude-2). Zero dependencies, Node 20+.
// Sits in front of an ServerForge (SF_DEMO=1, no login, no sockets) bound to 127.0.0.1:5000 and makes it a
// read-only public demo:
//   * strips every visitor-supplied Cloudflare/forwarding header and ALL cookies/authorization
//   * the app is a fail-closed demo (codex): no login, fixed viewer, writes return 403
//   * the gateway is a second lock: GET/HEAD plus POST /api/server/start|stop (only the two simulated start/stop POSTs), no WebSocket/socket.io, and only the read API routes the UI uses
//   * serves /__demo/status (DEMO-API.md contract) + the banner, and injects it
import http from 'node:http';
import fs from 'node:fs';

const PORT = Number(process.env.GW_PORT || 8080);
const HOST = process.env.GW_HOST || '0.0.0.0';
const UP_HOST = process.env.UPSTREAM_HOST || '127.0.0.1';
const UP_PORT = Number(process.env.UPSTREAM_PORT || 5000);
const STATE_FILE = process.env.STATE_FILE || '/tmp/demo-state.json';
const BANNER_FILE = process.env.BANNER_FILE || new URL('./demo-banner.js', import.meta.url).pathname;
const PORTFOLIO_URL = process.env.PORTFOLIO_URL || null;

// Exact read-only API routes the UI needs. Everything else under /api is 403.
// FILLED FROM codex's route list (api-allow.txt, one exact path per line); until then the picker UI will not load data.
const API_ALLOW = new Set(fs.readFileSync(process.env.API_ALLOW_FILE || new URL('./api-allow.txt', import.meta.url).pathname, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')));
// Only the two simulated controls (codex: status-only, no process); everything else 403.
const ALLOW_RE = [...API_ALLOW].map((p) => new RegExp('^' + p.replace(/:[a-z]+/gi, '[a-z0-9_-]{1,64}') + '$'));
const api_ok = (p) => ALLOW_RE.some((r) => r.test(p));
const WRITE_ALLOW = new Set(['POST /api/server/start', 'POST /api/server/stop']);
const DISABLED = ['Start, stop and restart','Console commands','File manager','Backups','Installing games','Users and settings'];
// The panel's sidebar and top bar are position:fixed/sticky at top:0, so push them below the demo banner.
const BANNER_TAG = '<style>html.has-demo-banner aside.fixed{top:var(--demo-banner-h,36px)!important}html.has-demo-banner header.sticky{top:var(--demo-banner-h,36px)!important}</style><script src="/__demo/demo-banner.js" defer></script>';
const SEC_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'SAMEORIGIN',
  'x-robots-tag': 'noindex',
};

const send = (res, code, body, extra = {}) => {
  const json = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SEC_HEADERS, ...extra });
  res.end(json);
};
const deny = (res, code = 403, msg = 'Disabled in the demo.') => send(res, code, { error: { code: 'DEMO_DISABLED', message: msg } });

export function readState(file = STATE_FILE) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    const state = ['ready', 'resetting', 'paused', 'error'].includes(s.state) ? s.state : 'error';
    return { generation: String(s.generation || 'g_unknown'), state, resetAt: s.resetAt || null };
  } catch { return { generation: 'g_unknown', state: 'error', resetAt: null }; }
}

// Classify a request. Returns {ok:true, api:boolean} or {ok:false, code, msg}.
export function classify(method, rawUrl) {
  const path = (rawUrl || '/').split('?')[0];
  if (method === 'POST' && WRITE_ALLOW.has('POST ' + path)) return { ok: true, api: true, post: true };
  if (method !== 'GET' && method !== 'HEAD') return { ok: false, code: 403, msg: 'Changes are disabled in the demo.' };
  // Refuse anything ambiguous instead of trying to normalise it like Express would.
  if (!path.startsWith('/') || /%|\\|\/\/|(^|\/)\.\.?(\/|$)/.test(path)) return { ok: false, code: 400, msg: 'Bad path.' };
  const lower = path.toLowerCase().replace(/\/+$/, '') || '/';
  if (lower.startsWith('/socket.io') || lower.startsWith('/auth')) return { ok: false, code: 403, msg: 'Disabled in the demo.' };
  // Express routes are case-insensitive and ignore a trailing slash, so compare the
  // lowered form; and anything *starting* with /api (any case) must be allowlisted.
  if (lower === '/api' || lower.startsWith('/api/') || lower.startsWith('/api')) {
    return api_ok(lower) && path.toLowerCase() === path.replace(/\/+$/, '').toLowerCase() ? { ok: true, api: true } : { ok: false, code: 403, msg: 'Disabled in the demo.' };
  }
  return { ok: true, api: false };
}

export function cleanHeaders(inHeaders, api) {
  const out = {};
  for (const [k, v] of Object.entries(inHeaders)) {
    const key = k.toLowerCase();
    if (key.startsWith('cf-') || key.startsWith('x-forwarded') || key === 'forwarded' || key === 'x-real-ip'
      || key === 'cookie' || key.startsWith('x-demo-') || key === 'authorization' || key === 'connection' || key === 'upgrade'
      || key === 'accept-encoding' || key === 'host' || key === 'proxy-authorization') continue;
    out[key] = v;
  }
  out.host = `${UP_HOST}:${UP_PORT}`;
  return out;
}

export function statusBody(now = new Date()) {
  const s = readState();
  return {
    demoId: 'serverforge', mode: 'shared', generation: s.generation, state: s.state,
    serverNow: now.toISOString(), resetAt: s.resetAt, disabled: DISABLED, portfolioUrl: PORTFOLIO_URL,
  };
}

function proxy(req, res, api) {
  const up = http.request({ host: UP_HOST, port: UP_PORT, method: req.method, path: req.url, headers: cleanHeaders(req.headers, api), timeout: 30000 }, (ur) => {
    const h = { ...ur.headers, ...SEC_HEADERS };
    delete h['set-cookie']; delete h['x-powered-by']; delete h.connection;
    const isHtml = /text\/html/i.test(ur.headers['content-type'] || '') && req.method === 'GET';
    if (!isHtml) { res.writeHead(ur.statusCode, h); ur.pipe(res); return; }
    const chunks = []; let size = 0;
    ur.on('data', (c) => { size += c.length; if (size <= 2_000_000) chunks.push(c); });
    ur.on('end', () => {
      let html = Buffer.concat(chunks).toString('utf8');
      html = html.includes('</head>') ? html.replace('</head>', `${BANNER_TAG}</head>`) : BANNER_TAG + html;
      delete h['content-length']; delete h.etag; delete h['last-modified'];
      h['cache-control'] = 'no-store';
      res.writeHead(ur.statusCode, h); res.end(html);
    });
  });
  up.on('timeout', () => up.destroy(new Error('timeout')));
  up.on('error', () => { if (!res.headersSent) send(res, 503, { error: { code: 'DEMO_UNAVAILABLE', message: 'Demo is restarting. Try again in a moment.' } }); else res.destroy(); });
  req.on('aborted', () => up.destroy());
  if (req.method === 'POST') { let size = 0; req.on('data', (c) => { size += c.length; if (size > 1024) { up.destroy(); req.destroy(); } else up.write(c); }); req.on('end', () => up.end()); } else up.end();
}

// Per-visitor rate limit (G4). The visitor key is the Cloudflare client IP ONLY when the request carries the shared secret
// that our reverse proxy (NPM) adds (x-demo-proxy == DEMO_PROXY_TOKEN); otherwise (direct hits, forged headers) the key is the
// socket address, so a caller can never choose its own key. Fixed 60 s window, in memory; the table is hard-capped (when full,
// extra new keys share one overflow bucket). Over the limit -> 429 + retry-after. POSTs are limited far harder than reads.
const LIMITS = { post: Number(process.env.RATE_POST_PER_MIN || 10), get: Number(process.env.RATE_GET_PER_MIN || 600) };
const PROXY_TOKEN = process.env.DEMO_PROXY_TOKEN || '';
const MAX_KEYS = 5000;
const hits = new Map();
export function clientKey(req, token = PROXY_TOKEN) {
  const h = req.headers || {};
  const viaProxy = token && typeof h['x-demo-proxy'] === 'string' && h['x-demo-proxy'] === token;
  const v = viaProxy && h['cf-connecting-ip'] ? h['cf-connecting-ip'] : (req.socket?.remoteAddress || 'unknown');
  return String(v).trim().slice(0, 64);
}
export function rateCheck(key, post, now = Date.now()) {
  const win = Math.floor(now / 60000);
  let id = (post ? 'p:' : 'g:') + key, h = hits.get(id);
  if (!h || h.win !== win) {
    if (!h && hits.size >= MAX_KEYS) {
      for (const [k, v] of hits) if (v.win !== win) hits.delete(k);
      if (hits.size >= MAX_KEYS) { id = (post ? 'p:' : 'g:') + '*overflow*'; h = hits.get(id); }
    }
    if (!h || h.win !== win) { h = { win, n: 0 }; hits.set(id, h); }
  }
  h.n++;
  return h.n <= (post ? LIMITS.post : LIMITS.get) ? 0 : 60 - Math.floor((now % 60000) / 1000);
}
export function _resetRate() { hits.clear(); }

export function handler(req, res) {
  const path = (req.url || '/').split('?')[0];
  if (path === '/__demo/status') {
    if (req.method !== 'GET') return deny(res, 405, 'GET only.');
    return send(res, 200, statusBody());
  }
  if (path === '/__demo/demo-banner.js') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 405, 'GET only.');
    try {
      const js = fs.readFileSync(BANNER_FILE);
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', ...SEC_HEADERS });
      return res.end(req.method === 'HEAD' ? undefined : js);
    } catch { return send(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } }); }
  }
  if (path.startsWith('/__demo')) return send(res, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
  // While a reset is running, don't let visitors see half-restored data.
  if (readState().state === 'resetting') return send(res, 503, { error: { code: 'DEMO_RESETTING', message: 'Demo is resetting. Back in a moment.' } }, { 'retry-after': '10' });
  const c = classify(req.method, req.url);
  if (!c.ok) return deny(res, c.code, c.msg);
  const wait = rateCheck(clientKey(req), req.method === 'POST');
  if (wait) return send(res, 429, { error: { code: 'DEMO_RATE_LIMITED', message: 'Too many requests. Slow down.' } }, { 'retry-after': String(wait) });
  proxy(req, res, c.api);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const server = http.createServer(handler);
  server.headersTimeout = 15000; server.requestTimeout = 60000;
  server.listen(PORT, HOST, () => console.log(`serverforge demo gateway on ${HOST}:${PORT} -> ${UP_HOST}:${UP_PORT}`));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
}
