import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import YAML from 'yaml';
import { getCrashReports } from '../src/crash-diagnostics.js';
import { DATA_ROOT_OWNER_DIRECTORY, inspectDataRootOwner } from '../src/data-root-owner.js';

const app = fileURLToPath(new URL('../', import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function port() {
    const server = net.createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const result = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return result;
}
function probe(portNumber) {
    return new Promise(resolve => {
        const request = http.get({ hostname: '127.0.0.1', port: portNumber, path: '/csrf-token', timeout: 1000 }, response => {
            response.resume(); resolve(response.statusCode === 200);
        });
        request.on('error', () => resolve(false));
        request.on('timeout', () => request.destroy());
    });
}
async function waitReady(child, portNumber, output, check = () => true) {
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
        if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Server exited before ready: ${output()}`);
        if (await probe(portNumber) && check()) return;
        await sleep(250);
    }
    throw new Error(`Server did not become ready: ${output()}`);
}

function serverFixture(dataName) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-owner-server-'));
    const data = path.join(directory, dataName);
    const configPath = path.join(directory, 'config.yaml');
    const config = YAML.parse(fs.readFileSync(path.join(app, 'default/config.yaml'), 'utf8'));
    Object.assign(config, { dataRoot: data, listen: false, enableUserAccounts: false, enableDownloadableTokenizers: false,
        enableServerPlugins: false, enableServerPluginsAutoUpdate: false });
    config.browserLaunch.enabled = false;
    config.extensions.autoUpdate = false;
    config.extensions.models.autoDownload = false;
    config.performance.frontendBuild.enabled = false;
    fs.writeFileSync(configPath, YAML.stringify(config));
    return { directory, data, configPath };
}

test('server owns a fresh root, refuses overlap and reclaims a dead owner before restart', { timeout: 180000 }, async t => {
    const { directory, data, configPath } = serverFixture('new-data');
    const portNumber = await port();
    const children = [];
    t.after(async () => {
        for (const child of children) if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL'); await once(child, 'exit');
        }
        fs.rmSync(directory, { recursive: true, force: true });
    });
    let logs = '';
    const start = () => {
        const child = spawn(process.execPath, ['server.js', '--configPath', configPath, '--dataRoot', data,
            '--port', String(portNumber), '--browserLaunchEnabled', 'false'], {
            cwd: app, windowsHide: true, env: { ...process.env, NECONYAN_SUPERVISED: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
        });
        child.stdout.on('data', chunk => { logs += chunk; });
        child.stderr.on('data', chunk => { logs += chunk; });
        children.push(child);
        return child;
    };
    const first = start();
    await waitReady(first, portNumber, () => logs);
    assert.equal(inspectDataRootOwner(data).pid, first.pid);
    const second = start();
    await once(second, 'exit');
    assert.notEqual(second.exitCode, 0);
    assert.match(logs, /repair-data-identity\.js status/);
    assert.equal(inspectDataRootOwner(data).pid, first.pid);
    first.kill('SIGKILL');
    await once(first, 'exit');
    const third = start();
    await waitReady(third, portNumber, () => logs);
    assert.equal(inspectDataRootOwner(data).pid, third.pid);
    third.kill('SIGTERM');
    await once(third, 'exit');
    assert.equal(inspectDataRootOwner(data), null, 'a server stopped on purpose gives its lease up');
    fs.mkdirSync(path.join(data, '_neconyan-policy-repair'));
    const blocked = start();
    await once(blocked, 'exit');
    assert.notEqual(blocked.exitCode, 0);
    assert.match(logs, /identity repair is unfinished/);
    assert.equal(inspectDataRootOwner(data), null, 'a start that fails after taking the lease gives it up');
});

// Simulated Android app starts (AND-LEASE-01). The real server.js runs; only the platform and the app binding are faked.
const ownerModuleUrl = new URL('../src/data-root-owner.js', import.meta.url).href;
const bump = value => String(BigInt(value) + 1n);

function preload(directory, bindingWorks, platform = 'android') {
    const file = path.join(directory, `${platform}-preload.mjs`);
    fs.writeFileSync(file, `Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
process._linkedBinding = name => { if (${bindingWorks} && name === 'neconyan_fs') return {}; throw new Error('No such binding'); };
`);
    return pathToFileURL(file).href;
}

function plantDeadLease(data, change) {
    fs.mkdirSync(data, { recursive: true });
    execFileSync(process.execPath, ['--input-type=module', '-e',
        `import { acquireDataRootOwner } from ${JSON.stringify(ownerModuleUrl)}; acquireDataRootOwner(process.argv[1], 'server');`, data],
    { windowsHide: true, timeout: 10000 });
    const filename = path.join(data, DATA_ROOT_OWNER_DIRECTORY, 'owner.json');
    const value = JSON.parse(fs.readFileSync(filename, 'utf8'));
    change(value);
    fs.writeFileSync(filename, JSON.stringify(value));
    return { filename, bytes: fs.readFileSync(filename) };
}

async function runFailingStart(t, { dataName = 'data', change, preloadBinding, repairMarker = false, appEnv = { NECONYAN_ANDROID_APP: '1' }, preloadPlatform, afterPlant }) {
    const fixture = serverFixture(dataName);
    const tmp = path.join(fixture.directory, 'tmp');
    fs.mkdirSync(tmp);
    t.after(() => fs.rmSync(fixture.directory, { recursive: true, force: true }));
    const planted = plantDeadLease(fixture.data, change);
    if (repairMarker) fs.mkdirSync(path.join(fixture.data, '_neconyan-policy-repair'));
    if (afterPlant) afterPlant(fixture.data);
    const args = ['server.js', '--configPath', fixture.configPath, '--dataRoot', fixture.data,
        '--port', String(await port()), '--browserLaunchEnabled', 'false'];
    if (preloadBinding !== undefined) args.unshift('--import', preload(fixture.directory, preloadBinding, preloadPlatform));
    const child = spawn(process.execPath, args, { cwd: app, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NECONYAN_SUPERVISED: '1', ...appEnv, TMPDIR: tmp } });
    let logs = '';
    child.stdout.on('data', chunk => { logs += chunk; });
    child.stderr.on('data', chunk => { logs += chunk; });
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); } });
    await once(child, 'exit');
    return { ...fixture, tmp, child, logs, planted };
}

for (const variant of ['hostname', 'root']) {
    test(`a simulated Android app start reclaims a dead lease with a foreign ${variant}`, { timeout: 120000, skip: process.platform !== 'linux' }, async t => {
        const change = value => {
            value.platform = 'android';
            if (variant === 'hostname') value.hostname = 'foreign-host';
            else { value.root.dev = bump(value.root.dev); value.root.ino = bump(value.root.ino); }
        };
        const run = await runFailingStart(t, { change, preloadBinding: true, repairMarker: true });
        assert.notEqual(run.child.exitCode, 0);
        assert.match(run.logs, /Reclaimed a stale data folder lease \(process-ended\)/);
        assert.match(run.logs, variant === 'hostname' ? /differs: hostname\./ : /differs: root\.dev, root\.ino\./);
        assert.match(run.logs, /identity repair is unfinished/);
        assert.doesNotMatch(run.logs, /already owned/);
        assert.equal(inspectDataRootOwner(run.data), null, 'the failed start gave its reclaimed lease up when it stopped');
    });
}

test('the app marker alone keeps the strict lease checks and reports the evidence', { timeout: 120000 }, async t => {
    const run = await runFailingStart(t, { change: value => { value.hostname = 'foreign-host'; } });
    assert.notEqual(run.child.exitCode, 0);
    assert.match(run.logs, /Lease record: pid=/);
    assert.match(run.logs, /differs: hostname/);
    assert.doesNotMatch(run.logs, /repair-data-identity\.js/);
    const note = fs.readFileSync(path.join(run.tmp, 'startup-status.txt'), 'utf8');
    assert.ok(note.startsWith('Could not start Neconyan: The data folder is already owned or needs its ownership checked.'));
    assert.ok(note.includes('differs: hostname'));
    assert.ok(note.endsWith('Saved data has been kept.'));
    assert.deepEqual(fs.readFileSync(run.planted.filename), run.planted.bytes);
});

test('a Termux-like start without the app binding keeps the strict lease checks', { timeout: 120000, skip: process.platform !== 'linux' }, async t => {
    const run = await runFailingStart(t, { change: value => { value.platform = 'android'; value.hostname = 'foreign-host'; }, preloadBinding: false });
    assert.notEqual(run.child.exitCode, 0);
    assert.deepEqual(fs.readFileSync(run.planted.filename), run.planted.bytes);
    assert.equal(run.logs.split('neconyan_fs binding is missing').length - 1, 1);
});

test('a Termux-like server records its build and reopens the same data after SIGABRT', { timeout: 180000, skip: process.platform !== 'linux' }, async t => {
    const { directory, data, configPath } = serverFixture('data');
    const portNumber = await port();
    const env = { ...process.env, NECONYAN_SAFE_START: '1', TERMUX_VERSION: 'test' };
    delete env.NECONYAN_SUPERVISED;
    delete env.NECONYAN_ANDROID_APP;
    delete env.NECONYAN_IOS_APP;
    const child = spawn(process.execPath, ['--import', preload(directory, false), 'server.js', '--configPath', configPath,
        '--dataRoot', data, '--port', String(portNumber), '--browserLaunchEnabled', 'false'], {
        cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    child.stdout.on('data', chunk => { logs += chunk; });
    child.stderr.on('data', chunk => { logs += chunk; });
    t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGTERM');
            await once(child, 'exit');
        }
        fs.rmSync(directory, { recursive: true, force: true });
    });

    await waitReady(child, portNumber, () => logs);
    const owner = inspectDataRootOwner(data);
    assert.equal(owner.platform, 'android');
    assert.notEqual(owner.pid, child.pid, 'the server is supervised');
    const chat = path.join(data, 'default-user', 'chats', 'test-chat.jsonl');
    const saved = '{"name":"Test","mes":"Saved before the stop"}\n';
    fs.writeFileSync(chat, saved);
    process.kill(owner.pid, 'SIGABRT');

    await waitReady(child, portNumber, () => logs, () => {
        const replacement = inspectDataRootOwner(data);
        return replacement && replacement.pid !== owner.pid;
    });
    assert.equal(fs.readFileSync(chat, 'utf8'), saved);
    assert.match(logs, /Reclaimed a stale data folder lease \(process-ended\)/);

    const reports = getCrashReports(path.join(data, 'crash-reports'));
    assert.equal(reports.length, 1);
    const [report] = reports;
    assert.equal(report.kind, 'child-process-signal');
    assert.match(report.error.message, /A signal alone does not establish why it was sent/);
    assert.equal(report.child.pid, owner.pid);
    assert.equal(report.child.signal, 'SIGABRT');
    assert.ok(report.child.memory.samples.length >= 1);
    assert.equal(report.environment.pid, child.pid);
    assert.deepEqual(report.environment.app, {});
    const { version } = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'));
    const revision = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: app, encoding: 'utf8' }).trim();
    assert.deepEqual(report.child.app, { version, revision });
});

// Simulated iOS app starts (IOS-LEASE-01). The real server.js runs; only the platform is faked.
const iosEnv = { NECONYAN_IOS_APP: '1' };

for (const variant of ['hostname', 'root']) {
    test(`a simulated iOS app start reclaims a dead lease with a foreign ${variant}`, { timeout: 120000, skip: process.platform !== 'linux' }, async t => {
        const change = value => {
            value.platform = 'ios';
            if (variant === 'hostname') value.hostname = 'foreign-host';
            else { value.root.dev = bump(value.root.dev); value.root.ino = bump(value.root.ino); }
        };
        const run = await runFailingStart(t, { change, preloadBinding: false, preloadPlatform: 'ios', appEnv: iosEnv, repairMarker: true });
        assert.notEqual(run.child.exitCode, 0);
        assert.match(run.logs, /Reclaimed a stale data folder lease \(process-ended\)/);
        assert.match(run.logs, variant === 'hostname' ? /differs: hostname/ : /differs: root\.dev, root\.ino/);
        assert.match(run.logs, /identity repair is unfinished/);
        assert.doesNotMatch(run.logs, /already owned/);
        assert.doesNotMatch(run.logs, /iOS app marker is set/);
        assert.equal(inspectDataRootOwner(run.data), null, 'the failed start gave its reclaimed lease up when it stopped');
    });
}

test('the iOS marker with a darwin runtime outside the app container keeps the strict lease checks', { timeout: 120000, skip: process.platform !== 'linux' }, async t => {
    const run = await runFailingStart(t, { change: value => { value.platform = 'darwin'; value.hostname = 'foreign-host'; },
        preloadBinding: false, preloadPlatform: 'darwin', appEnv: iosEnv });
    assert.notEqual(run.child.exitCode, 0);
    assert.deepEqual(fs.readFileSync(run.planted.filename), run.planted.bytes);
    assert.match(run.logs, /Lease record: pid=/);
    assert.match(run.logs, /differs: hostname/);
    assert.equal(run.logs.split('iOS app marker is set').length - 1, 1);
    assert.match(run.logs, /Stop every Neconyan installation/);
    assert.ok(!fs.existsSync(path.join(run.tmp, 'startup-status.txt')));
});

test('the iOS marker on a real Linux runtime keeps the strict lease checks', { timeout: 120000, skip: process.platform !== 'linux' }, async t => {
    const run = await runFailingStart(t, { change: value => { value.hostname = 'foreign-host'; }, appEnv: iosEnv });
    assert.notEqual(run.child.exitCode, 0);
    assert.deepEqual(fs.readFileSync(run.planted.filename), run.planted.bytes);
    assert.equal(run.logs.split('iOS app marker is set').length - 1, 1);
    assert.match(run.logs, /platform linux/);
    assert.match(run.logs, /Stop every Neconyan installation/);
});

test('an iOS refusal does not print the desktop repair hint', { timeout: 120000, skip: process.platform !== 'linux' }, async t => {
    let lock;
    const run = await runFailingStart(t, { change: value => { value.platform = 'ios'; }, preloadBinding: false, preloadPlatform: 'ios', appEnv: iosEnv,
        afterPlant: data => { lock = path.join(data, DATA_ROOT_OWNER_DIRECTORY); fs.writeFileSync(path.join(lock, 'extra'), 'x'); } });
    assert.notEqual(run.child.exitCode, 0);
    assert.deepEqual(fs.readFileSync(run.planted.filename), run.planted.bytes);
    assert.deepEqual(fs.readdirSync(lock).sort(), ['extra', 'owner.json']);
    assert.equal(fs.readFileSync(path.join(lock, 'extra'), 'utf8'), 'x');
    assert.match(run.logs, /Keep Neconyan installed/);
    assert.doesNotMatch(run.logs, /Stop every Neconyan installation/);
});

// Issue 1095: a server that stops on purpose gives its lease up, however it was started and on either runtime.
// The server refuses Bun before 1.4.0, so an older one on PATH does not count.
function findBun() {
    const candidates = process.env.NECONYAN_TEST_BUN ? [process.env.NECONYAN_TEST_BUN] : [];
    try {
        candidates.push(execFileSync(process.platform === 'win32' ? 'where' : 'which', ['bun'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/)[0].trim());
    } catch { /* not on PATH */ }
    for (const candidate of candidates) {
        try {
            const [major, minor] = execFileSync(candidate, ['--version'], { encoding: 'utf8', timeout: 10000 }).trim().split('.').map(Number);
            if (major > 1 || (major === 1 && minor >= 4)) return candidate;
        } catch { /* not usable */ }
    }
    return null;
}
const bun = findBun();
const noBun = 'Bun 1.4.0 or later is not installed (set NECONYAN_TEST_BUN to its path)';
// 'child' runs the supervised server alone (NECONYAN_SUPERVISED=1); 'supervisor' runs the launcher process
// start.sh starts, which forwards the stop to its server over IPC. Bun cannot run the child alone.
const runtimes = [
    { name: 'Node', command: () => process.execPath, modes: ['child', 'supervisor'] },
    { name: 'Bun', command: () => bun, modes: ['supervisor'] },
];
function serverEnv(mode) {
    const env = { ...process.env, NECONYAN_SKIP_BROWSER_AUTO_LAUNCH: '1' };
    delete env.NECONYAN_ANDROID_APP;
    delete env.NECONYAN_IOS_APP;
    if (mode === 'child') env.NECONYAN_SUPERVISED = '1'; else delete env.NECONYAN_SUPERVISED;
    return env;
}
const serverArgs = (fixture, portNumber) => ['server.js', '--configPath', fixture.configPath, '--dataRoot', fixture.data,
    '--port', String(portNumber), '--browserLaunchEnabled', 'false'];
function collectLogs(child) {
    let logs = '';
    child.stdout.on('data', chunk => { logs += chunk; });
    child.stderr.on('data', chunk => { logs += chunk; });
    return () => logs;
}
async function startServer(command, fixture, mode) {
    const portNumber = await port();
    const child = spawn(command, serverArgs(fixture, portNumber), { cwd: app, windowsHide: true, env: serverEnv(mode), stdio: ['ignore', 'pipe', 'pipe'] });
    return { child, portNumber, output: collectLogs(child) };
}
function serverProcesses(data) {
    if (process.platform !== 'linux') return [];
    const rows = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' }).split('\n');
    return rows.filter(row => row.includes(`--dataRoot ${data}`)).map(row => Number(row.trim().split(/\s+/)[0])).filter(pid => pid !== process.pid);
}
// A fresh data root costs a copy of the bundled content on its first start, so the stop tests share one warmed root.
// They run one after another; after each, whatever it left running is killed and its lease removed for the next.
const sharedRoots = [];
let stopRootPromise;
const stopRoot = () => stopRootPromise ??= (async () => {
    const fixture = serverFixture('stop-data');
    sharedRoots.push(fixture);
    const { child, portNumber, output } = await startServer(process.execPath, fixture, 'child');
    await waitReady(child, portNumber, output);
    child.kill('SIGTERM');
    await once(child, 'exit');
    return fixture;
})();
async function stopTest(child, fixture) {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
    // A supervisor stopped by force leaves its server running.
    const left = serverProcesses(fixture.data);
    for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
    for (const deadline = Date.now() + 10000; left.length && serverProcesses(fixture.data).length && Date.now() < deadline;) await sleep(100);
    fs.rmSync(path.join(fixture.data, DATA_ROOT_OWNER_DIRECTORY), { recursive: true, force: true });
}
after(async () => {
    for (const fixture of sharedRoots) {
        await stopTest({ exitCode: 0 }, fixture);
        fs.rmSync(fixture.directory, { recursive: true, force: true });
    }
});

for (const { name, command, modes } of runtimes) {
    for (const mode of modes) {
        for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
            const skip = !command() ? noBun : signal === 'SIGHUP' && process.platform === 'win32' ? 'Windows sends no SIGHUP' : false;
            test(`a ${name} server stopped by ${signal} (${mode}) gives its lease up`, { timeout: 180000, skip }, async t => {
                const fixture = await stopRoot();
                const { child, portNumber, output } = await startServer(command(), fixture, mode);
                t.after(() => stopTest(child, fixture));
                await waitReady(child, portNumber, output);
                assert.ok(inspectDataRootOwner(fixture.data), 'the running server holds the lease');
                assert.doesNotMatch(output(), /Reclaimed a stale data folder lease/);
                child.kill(signal);
                await once(child, 'exit');
                assert.equal(child.exitCode, 0, output());
                assert.equal(inspectDataRootOwner(fixture.data), null, 'a server stopped on purpose leaves no lease behind');
            });
        }
    }

    test(`a ${name} server started again after a deliberate stop has nothing to reclaim`, { timeout: 180000, skip: !command() ? noBun : false }, async t => {
        const fixture = await stopRoot();
        const first = await startServer(command(), fixture, modes[0]);
        t.after(() => stopTest(first.child, fixture));
        await waitReady(first.child, first.portNumber, first.output);
        const firstOwner = inspectDataRootOwner(fixture.data);
        assert.ok(firstOwner);
        first.child.kill('SIGTERM');
        await once(first.child, 'exit');
        assert.equal(first.child.exitCode, 0, first.output());
        const second = await startServer(command(), fixture, modes[0]);
        t.after(() => stopTest(second.child, fixture));
        await waitReady(second.child, second.portNumber, second.output);
        assert.doesNotMatch(second.output(), /Reclaimed a stale data folder lease/);
        assert.notEqual(inspectDataRootOwner(fixture.data).pid, firstOwner.pid);
    });
}

// Ctrl+C and closing the terminal are how the launcher is stopped in practice (issue 1095).
let hasTerminal = false;
try { execFileSync('script', ['--version'], { stdio: 'ignore' }); hasTerminal = process.platform === 'linux'; } catch { /* util-linux script is not installed */ }
for (const { name, command } of runtimes) {
    for (const stop of ['Ctrl+C', 'closing the terminal']) {
        test(`${stop} stops a ${name} server run from a terminal and leaves no lease`, {
            timeout: 180000, skip: !command() ? noBun : !hasTerminal ? 'needs Linux with script (util-linux)' : false,
        }, async t => {
            const fixture = await stopRoot();
            const portNumber = await port();
            // A real pseudo-terminal with a shell in front, the way start.sh runs the server as its foreground job.
            const commandLine = `exec ${[command(), ...serverArgs(fixture, portNumber)].map(value => JSON.stringify(value)).join(' ')}`;
            const child = spawn('script', ['-qfec', `bash -c ${JSON.stringify(commandLine)}`, '/dev/null'], {
                cwd: app, env: serverEnv('supervisor'), stdio: ['pipe', 'pipe', 'pipe'],
            });
            const output = collectLogs(child);
            t.after(() => stopTest(child, fixture));
            await waitReady(child, portNumber, output);
            assert.ok(inspectDataRootOwner(fixture.data), 'the running server holds the lease');
            if (stop === 'Ctrl+C') {
                child.stdin.write('\x03');
                await once(child, 'exit');
                assert.equal(child.exitCode, 0, output());
            } else {
                // Ending the terminal program closes the pseudo-terminal; the kernel then hangs up the job in it.
                child.kill('SIGKILL');
                await once(child, 'exit');
                const deadline = Date.now() + 30000;
                while (Date.now() < deadline && (inspectDataRootOwner(fixture.data) || serverProcesses(fixture.data).length)) await sleep(250);
            }
            assert.equal(inspectDataRootOwner(fixture.data), null, 'the stopped server left no lease behind');
            assert.deepEqual(serverProcesses(fixture.data), [], 'no server is left running');
        });
    }
}

// The lease is taken before the server has its own shutdown handlers, and until then a stop signal ends the process
// by the signal itself, which runs no exit work. A stop while starting has to give the lease up as well.
async function startingServer(fixture, portNumber, isRunning) {
    // The lease appears as soon as server.js runs; the port opens at the very end of startup. The record counts
    // as held from the moment its folder exists, since it is incomplete for an instant while it is written.
    const held = () => {
        try {
            return Boolean(inspectDataRootOwner(fixture.data));
        } catch {
            return true;
        }
    };
    const deadline = Date.now() + 60000;
    while (!fs.existsSync(path.join(fixture.data, DATA_ROOT_OWNER_DIRECTORY)) && isRunning() && Date.now() < deadline) await sleep(10);
    assert.ok(held(), 'the starting server holds the lease');
    assert.equal(await probe(portNumber), false, 'the stop arrives before the server listens');
}
for (const { name, command, modes } of runtimes) {
    for (const mode of modes) {
        for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
            const skip = !command() ? noBun : signal === 'SIGHUP' && process.platform === 'win32' ? 'Windows sends no SIGHUP' : false;
            test(`a ${name} server stopped by ${signal} while it is still starting (${mode}) gives its lease up`, { timeout: 180000, skip }, async t => {
                const fixture = await stopRoot();
                const { child, portNumber, output } = await startServer(command(), fixture, mode);
                t.after(() => stopTest(child, fixture));
                await startingServer(fixture, portNumber, () => child.exitCode === null && child.signalCode === null);
                child.kill(signal);
                await once(child, 'exit');
                assert.equal(child.exitCode, 0, output());
                assert.match(output(), /was stopped while starting up\./);
                assert.equal(inspectDataRootOwner(fixture.data), null, 'a server stopped while starting leaves no lease behind');
                assert.deepEqual(serverProcesses(fixture.data), [], 'no server is left running');
            });
        }
    }

    test(`Ctrl+C while a ${name} server is still starting leaves no lease`, {
        timeout: 180000, skip: !command() ? noBun : !hasTerminal ? 'needs Linux with script (util-linux)' : false,
    }, async t => {
        const fixture = await stopRoot();
        const portNumber = await port();
        const commandLine = `exec ${[command(), ...serverArgs(fixture, portNumber)].map(value => JSON.stringify(value)).join(' ')}`;
        const child = spawn('script', ['-qfec', `bash -c ${JSON.stringify(commandLine)}`, '/dev/null'], {
            cwd: app, env: serverEnv('supervisor'), stdio: ['pipe', 'pipe', 'pipe'],
        });
        const output = collectLogs(child);
        t.after(() => stopTest(child, fixture));
        await startingServer(fixture, portNumber, () => child.exitCode === null && child.signalCode === null);
        child.stdin.write('\x03');
        await once(child, 'exit');
        assert.equal(child.exitCode, 0, output());
        assert.match(output(), /was stopped while starting up\./);
        assert.equal(inspectDataRootOwner(fixture.data), null, 'a server stopped while starting leaves no lease behind');
        assert.deepEqual(serverProcesses(fixture.data), [], 'no server is left running');
    });
}

// After a reboot Linux can report another device number for the same Btrfs subvolume, tmpfs or LVM volume.
test('a server reclaims its dead lease when the data folder reports another device number after a reboot', { timeout: 180000, skip: process.platform !== 'linux' }, async t => {
    const fixture = await stopRoot();
    const planted = plantDeadLease(fixture.data, value => { value.root.dev = bump(value.root.dev); });
    const plantedPid = JSON.parse(planted.bytes.toString('utf8')).pid;
    const { child, portNumber, output } = await startServer(process.execPath, fixture, 'child');
    t.after(() => stopTest(child, fixture));
    await waitReady(child, portNumber, output);
    assert.match(output(), /Reclaimed a stale data folder lease \(process-ended\)/);
    assert.match(output(), /differs: root\.dev\./);
    const owner = inspectDataRootOwner(fixture.data);
    assert.equal(owner.pid, child.pid);
    assert.notEqual(owner.pid, plantedPid);
});

// A refused start fails before it copies anything, so these can use fresh roots.
test('a server still refuses a dead lease that names another folder, host or platform', { timeout: 180000, skip: process.platform !== 'linux' }, async t => {
    const cases = [
        ['another folder', value => { value.root.dev = bump(value.root.dev); value.root.ino = bump(value.root.ino); }, /differs: root\.dev, root\.ino\./],
        ['another host', value => { value.root.dev = bump(value.root.dev); value.hostname = 'foreign-host'; }, /differs: hostname, root\.dev\./],
        ['another platform', value => { value.root.dev = bump(value.root.dev); value.platform = 'darwin'; }, /differs: platform, root\.dev\./],
    ];
    for (const [label, change, differs] of cases) {
        const fixture = serverFixture('data');
        const planted = plantDeadLease(fixture.data, change);
        t.after(() => fs.rmSync(fixture.directory, { recursive: true, force: true }));
        const { child, output } = await startServer(process.execPath, fixture, 'child');
        t.after(() => stopTest(child, fixture));
        await once(child, 'exit');
        assert.notEqual(child.exitCode, 0, label);
        assert.match(output(), /The data folder is already owned or needs its ownership checked/);
        assert.match(output(), differs);
        assert.match(output(), /repair-data-identity\.js status/);
        assert.deepEqual(fs.readFileSync(planted.filename), planted.bytes, label);
    }
});
