// Auto-updater cho codemode: cap nhat firecrawl-mcp + dependencies,
// smoke test sau khi update, rollback neu hong.
// Chay: node update.js
import { execFile } from 'node:child_process';
import { spawn } from 'node:child_process';
import { readFile, writeFile, copyFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const backupDir = path.join(dir, '.update-backup');
const log = (...a) => console.log('[update]', ...a);

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (cmd, args, timeoutMs = 180000) => new Promise((resolve) => {
    const p = execFile(cmd, args, { cwd: dir, timeout: timeoutMs, shell: true }, (error, stdout, stderr) => {
        resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr), error: error?.message });
    });
});

const smokeTest = () => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(dir, 'build', 'index.js')], {
        env: { ...process.env, CODEMODE_SERVERS: process.env.CODEMODE_SERVERS || 'C:/Users/hoang/AppData/Roaming/devin/codemode-servers.json' },
        stdio: ['pipe', 'pipe', 'ignore'],
    });
    let buf = '';
    const done = (ok, why) => { child.kill(); resolve({ ok, why }); };
    const timer = setTimeout(() => done(false, 'smoke test timeout 45s'), 45000);
    child.stdout.on('data', (d) => {
        buf += d;
        if (buf.includes('"id":2')) {
            clearTimeout(timer);
            const ok = buf.includes('"name":"exec"') && buf.includes('"name":"search"');
            done(ok, ok ? 'initialize + tools/list OK' : 'thieu exec/search tool');
        }
    });
    child.on('error', (e) => { clearTimeout(timer); done(false, 'spawn error: ' + e.message); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'updater', version: '1' } } }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
});

// 0. Kiem tra upstream codemode-mcp co ban moi khong (hiem — abandonware, nhung de phong)
const check = await run(npmCmd, ['view', 'codemode-mcp', 'version'], 30000);
if (check.ok) {
    const latest = check.stdout.trim();
    if (latest && latest !== '1.0.7') {
        log(`CANH BAO: upstream codemode-mcp co ban moi ${latest} (local dang dung 1.0.7 + patches).`);
        log('KHONG tu dong update codemode-mcp vi se mat patches — can review thu cong.');
    } else {
        log(`codemode-mcp upstream van o ${latest || '1.0.7'} — khong co gi moi (package da abandonware, patches cua ta la ban tot nhat).`);
    }
}

// 1. Backup
await mkdir(backupDir, { recursive: true });
for (const f of ['package.json', 'package-lock.json']) {
    try { await copyFile(path.join(dir, f), path.join(backupDir, f)); } catch { /* co the chua co */ }
}
log('da backup package.json + package-lock.json');

// 2. npm update (trong pham vi semver cua package.json)
log('dang chay npm update...');
const upd = await run(npmCmd, ['update', '--omit=dev', '--no-fund', '--no-audit'], 300000);
if (!upd.ok) {
    log('npm update loi (mang/registry?) — giu nguyen ban cu, khong sao:', upd.error || upd.stderr.slice(0, 200));
    process.exit(2);
}
log('npm update xong.');

// 3. Smoke test
log('dang smoke test...');
const st = await smokeTest();
if (st.ok) {
    log('SMOKE TEST PASS:', st.why);
    const fc = await run(npmCmd, ['ls', 'firecrawl-mcp', '--depth=0'], 20000);
    log('versions hien tai:', (fc.stdout.match(/firecrawl-mcp@\S+/)?.[0] || 'firecrawl-mcp?'));
    await rm(backupDir, { recursive: true, force: true });
    log('UPDATE THANH CONG');
    process.exit(0);
} else {
    log('SMOKE TEST FAIL:', st.why, '— dang rollback...');
    for (const f of ['package.json', 'package-lock.json']) {
        try { await copyFile(path.join(backupDir, f), path.join(dir, f)); } catch { }
    }
    const ci = await run(npmCmd, ['ci', '--omit=dev', '--no-fund', '--no-audit'], 300000);
    log(ci.ok ? 'ROLLBACK xong — he thong ve trang thai truoc update.' : 'ROLLBACK LOI: ' + (ci.error || ci.stderr.slice(0, 200)));
    const st2 = await smokeTest();
    log(st2.ok ? 'verify sau rollback: PASS' : 'verify sau rollback: VAN FAIL — can xem thu cong!');
    await rm(backupDir, { recursive: true, force: true });
    process.exit(1);
}
