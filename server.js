#!/usr/bin/env bun
import path from 'node:path';
import fs from 'node:fs';
import { runSupervisor, shouldSupervise, SUPERVISED_ENV, SUPERVISOR_SHUTDOWN_MESSAGE } from './src/server-supervisor.js';
import { registerStartupShutdown } from './src/shutdown.js';
import { writeStartupNote } from './src/startup-note.js';
import { enforceSupportedBun } from './src/runtime-support.js';

// Neconyan: Bun before 1.4.0 can terminate the server from a node:vm timeout.
// Refuse to start it, before the supervisor or any data setup runs.
enforceSupportedBun();

// Supervise a child copy so restarts and transactional plugin replacement are
// owned by one process. Launcher scripts may wrap this supervisor so host-code
// updates can reload it; the supervised child boots the application.
if (shouldSupervise()) {
    await runSupervisor();
}

// The log buffer must evaluate before anything else writes to the console.
await import('./src/server-log-buffer.js');
const { installCrashHandlers, initialiseCrashDiagnostics, recordFatalError } = await import('./src/crash-diagnostics.js');
installCrashHandlers();
const { CommandLineParser } = await import('./src/command-line.js');
const { APP_NAME, formatRuntimeLabel } = await import('./src/runtime.js');
const { serverDirectory } = await import('./src/server-directory.js');

process.env.NODE_ENV ??= 'production';
console.log(`${APP_NAME} startup on ${formatRuntimeLabel()}. Environment: ${process.env.NODE_ENV ?? 'development'}. Server directory: ${serverDirectory}`);
process.chdir(serverDirectory);

// config.yaml will be set when parsing command line arguments
const cliArgs = new CommandLineParser().parse(process.argv);
globalThis.DATA_ROOT = path.resolve(cliArgs.dataRoot);
globalThis.COMMAND_LINE_ARGS = cliArgs;

let diagnosticsReady = false;
let iosAppServer = false;
try {
    const { acquireDataRootOwner, isAndroidAppServer, isIosAppServer, releaseHeldDataRootOwners } = await import('./src/data-root-owner.js');
    iosAppServer = isIosAppServer({ dataRoot: globalThis.DATA_ROOT });
    // A stop signal while the server is still starting would end the process by the signal itself, which runs
    // no exit work. So from before the lease is taken until server-main.js has its own shutdown handlers and
    // clears these, a stop gives the lease up first. One that cannot be proven its own is kept, and the release says so.
    registerStartupShutdown(() => {
        try {
            releaseHeldDataRootOwners();
            console.info(`${APP_NAME} was stopped while starting up.`);
        } finally {
            process.exit(process.exitCode === 1 ? 1 : 0);
        }
    }, { message: process.env[SUPERVISED_ENV] === '1' ? SUPERVISOR_SHUTDOWN_MESSAGE : null });
    const lease = acquireDataRootOwner(globalThis.DATA_ROOT, 'server', { androidAppServer: isAndroidAppServer(), iosAppServer });
    if (lease.reclaimed) console.info(lease.reclaimed.message);
    // Ctrl+C, a closed terminal, a restart and a failed start all end this process for good, so its lease
    // goes with it instead of waiting for the next start to reclaim it. Only a stop that lets no exit work
    // run (SIGKILL, a native crash, power loss) leaves the lease behind, and the next start reclaims that.
    process.on('exit', () => { releaseHeldDataRootOwners(); });
    try {
        fs.lstatSync(path.join(globalThis.DATA_ROOT, '_neconyan-policy-repair'));
        throw Object.assign(new Error(`An identity repair is unfinished for ${globalThis.DATA_ROOT}. Run node scripts/repair-data-identity.js status --dataRoot "${globalThis.DATA_ROOT}" and resume it before starting Neconyan.`),
            { code: 'DATA_IDENTITY_REPAIR_REQUIRED' });
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    initialiseCrashDiagnostics(globalThis.DATA_ROOT);
    diagnosticsReady = true;
    const { configureTermuxStartup } = await import('./src/termux-startup.js');
    await configureTermuxStartup(cliArgs);
    await import('./src/server-main.js');
} catch (error) {
    // The phone only learns why a start failed from this note; nothing here may alter the exit.
    writeStartupNote(error);
    if (diagnosticsReady) recordFatalError('startup-failure', error);
    console.error('A critical error has occurred while starting the server:', error);
    if (error.code === 'DATA_ROOT_OWNED' && process.env.NECONYAN_ANDROID_APP !== '1' && !iosAppServer) {
        console.error(`Stop every Neconyan installation, then inspect ownership with node scripts/repair-data-identity.js status --dataRoot "${globalThis.DATA_ROOT}".`);
    }
    process.exit(1);
}
