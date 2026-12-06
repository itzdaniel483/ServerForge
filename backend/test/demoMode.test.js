const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

test('SF_DEMO starts isolated API, seeds synthetic state, and denies real control routes', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'serverforge-demo-test-'));
    const portServer = require('node:net').createServer();
    await new Promise(resolve => portServer.listen(0, '127.0.0.1', resolve));
    const port = portServer.address().port;
    await new Promise(resolve => portServer.close(resolve));
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, SF_DEMO: '1', HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir,
            SERVERS_ROOT: path.join(dir, 'servers'), BACKUPS_DIR: path.join(dir, 'backups'), CACHE_DIR: path.join(dir, 'cache'), STEAMCMD_DIR: path.join(dir, 'steamcmd') },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
    t.after(async () => { child.kill('SIGTERM'); await new Promise(resolve => child.once('exit', resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let i = 0; i < 50; i++) {
        try { if ((await fetch(`${base}/api/auth-mode`)).ok) { ready = true; break; } } catch {}
        if (child.exitCode !== null) break;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, `demo server did not start: ${logs}`);
    assert.match(logs, /ServerForge demo API/);
    assert.doesNotMatch(logs, /Cleaning up orphaned server processes|SteamCMD|scheduler/i);
    assert.deepEqual(await (await fetch(`${base}/api/auth-mode`)).json(), { authMode: 'external', demo: true, user: { username: 'Demo visitor', role: 'user' } });
    assert.match(await (await fetch(`${base}/api/art/gmod`)).text(), /<svg/);
    const home = await fetch(base);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /ServerForge/);
    const list = await (await fetch(`${base}/api/servers`)).json();
    assert.equal(list.length, 3);
    assert.ok(list.every(s => s.id.startsWith('demo-') && !('path' in s) && !('rconPassword' in s)));
    assert.equal((await fetch(`${base}/api/server/${list[0].id}/status`)).status, 200);
    assert.equal((await fetch(`${base}/api/install`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 403);
    assert.equal((await fetch(`${base}/api/server/${list[0].id}/command`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ command: 'status' }) })).status, 403);
    const start = await fetch(`${base}/api/server/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: list[1].id }) });
    assert.equal(start.status, 200);
    assert.deepEqual(await start.json(), { ok: true, status: 'running', simulated: true });
    assert.equal((await (await fetch(`${base}/api/server/${list[1].id}/status`)).json()).status, 'running');
    assert.equal((await fetch(`${base}/api/server/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: '../../etc/passwd' }) })).status, 404);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'))), ['servers']);
});
