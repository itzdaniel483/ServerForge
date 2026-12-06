// Isolated, synthetic ServerForge demo API. This module deliberately imports no
// production services (process manager, SteamCMD, RCON, filesystem managers, etc.).
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');

function start() {
    const app = express();
    const port = Number(process.env.PORT || 3000);
    const host = process.env.HOST || '127.0.0.1';
    const dataDir = path.resolve(process.env.DATA_DIR || '/tmp/serverforge-demo');
    fs.mkdirSync(dataDir, { recursive: true });
    app.disable('x-powered-by');
    app.use((req, res, next) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Referrer-Policy', 'same-origin');
        res.setHeader('Cache-Control', 'no-store');
        next();
    });
    app.use(express.json({ limit: '16kb' }));

    const seed = [
        { id: 'demo-gmod-1', name: 'Garry’s Mod Community', game: 'Garry’s Mod', gameId: 'gmod', appId: '4020', port: 27015, status: 'running', owner: 'demo', vars: { name: 'Garry’s Mod Community', port: 27015, maxPlayers: 24 }, access: [] },
        { id: 'demo-valheim-1', name: 'Valheim Explorers', game: 'Valheim', gameId: 'valheim', appId: '896660', port: 2456, status: 'stopped', owner: 'demo', vars: { name: 'Valheim Explorers', port: 2456, maxPlayers: 10 }, access: [] },
        { id: 'demo-tf2-1', name: 'Team Fortress 2', game: 'Team Fortress 2', gameId: 'tf2', appId: '232250', port: 27016, status: 'stopped', owner: 'demo', vars: { name: 'Team Fortress 2', port: 27016, maxPlayers: 24 }, access: [] },
    ];
    const stateFile = path.join(dataDir, 'state.json');
    let state;
    try {
        const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        if (!saved || !Array.isArray(saved.servers) || saved.servers.some(s => !/^demo-[a-z0-9-]+$/.test(s.id))) throw new Error('invalid demo state');
        state = saved;
    } catch {
        state = { servers: seed.map(s => ({ ...s })) };
        fs.writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600 });
    }
    const persist = () => fs.writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600 });
    const find = id => state.servers.find(s => s.id === id);

    // This is the entire public API. Unknown routes and all non-GET methods fail closed.
    app.get('/api/auth-mode', (_req, res) => res.json({ authMode: 'external', demo: true, user: { username: 'Demo visitor', role: 'user' } }));
    app.get('/api/servers', (_req, res) => res.json(state.servers.map(({ rconPassword, path: _path, args: _args, ...s }) => s)));
    app.get('/api/host', (_req, res) => res.json({ cpuPercent: 18, memory: { used: 2147483648, total: 8589934592 }, disk: { used: 42949672960, total: 214748364800 }, demo: true }));
    app.get('/api/games', (_req, res) => res.json({ nodeId: 'local', platform: 'linux', games: [] }));
    app.get('/api/art/:gameId', (_req, res) => res.type('image/svg+xml').send('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="12" fill="#1f2937"/><path d="M24 60l15-18 12 14 8-9 13 16H24z" fill="#64748b"/><circle cx="62" cy="32" r="7" fill="#94a3b8"/></svg>'));
    app.get('/api/server/:id/status', (req, res) => { const s = find(req.params.id); return s ? res.json({ status: s.status, demo: true }) : res.status(404).json({ error: 'Server not found' }); });
    app.get('/api/server/:id/logs', (req, res) => find(req.params.id) ? res.type('text/plain').send('[Demo] Sample server log. No game process is running.\n') : res.status(404).json({ error: 'Server not found' }));
    app.get('/api/server/:id/settings', (req, res) => { const s = find(req.params.id); return s ? res.json({ vars: s.vars, autoRestart: false, demo: true }) : res.status(404).json({ error: 'Server not found' }); });
    app.get('/api/server/:id/launch', (req, res) => { const s = find(req.params.id); return s ? res.json({ template: null, customArgs: [], demo: true }) : res.status(404).json({ error: 'Server not found' }); });
    app.post('/api/server/start', (req, res) => {
        const s = find(String(req.body?.id || ''));
        if (!s) return res.status(404).json({ error: 'Server not found' });
        s.status = 'running'; persist(); return res.json({ ok: true, status: s.status, simulated: true });
    });
    app.post('/api/server/stop', (req, res) => {
        const s = find(String(req.body?.id || ''));
        if (!s) return res.status(404).json({ error: 'Server not found' });
        s.status = 'stopped'; persist(); return res.json({ ok: true, status: s.status, simulated: true });
    });
    app.all('/api/*path', (_req, res) => res.status(403).json({ error: 'This action is disabled in the public demo.' }));

    const frontend = [path.join(__dirname, 'frontend/dist'), path.join(__dirname, '../frontend/dist')].find((d) => require('fs').existsSync(path.join(d, 'index.html'))) || path.join(__dirname, 'frontend/dist');   // Docker (./frontend/dist) or dev (../frontend/dist)
    app.use(express.static(frontend, { index: false, fallthrough: true }));
    app.get('/', (_req, res) => res.sendFile(path.join(frontend, 'index.html')));
    app.get('*path', (_req, res) => res.sendFile(path.join(frontend, 'index.html')));
    app.listen(port, host, () => console.log(`ServerForge demo API on ${host}:${port}`));
}

module.exports = { start };
