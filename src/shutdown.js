import process from 'node:process';

const SHUTDOWN_TIMEOUT_MS = 10_000;

let registeredShutdownFn = null;
let isShutdownRequested = false;

export function registerGracefulShutdown(fn) {
    registeredShutdownFn = fn;
}

export function isShutdownInProgress() {
    return isShutdownRequested;
}

export function normalizeExitCode(exitCode = 0) {
    const numericExitCode = Number(exitCode ?? 0);

    return Number.isInteger(numericExitCode) ? numericExitCode : 0;
}

export function requestGracefulExit(exitCode = 0) {
    if (isShutdownRequested) return;
    isShutdownRequested = true;
    const normalizedExitCode = normalizeExitCode(exitCode);

    const forceTimeout = setTimeout(() => {
        console.error(`Graceful shutdown timed out after ${SHUTDOWN_TIMEOUT_MS}ms; forcing exit with code ${normalizedExitCode}.`);
        process.exit(normalizedExitCode);
    }, SHUTDOWN_TIMEOUT_MS);
    forceTimeout.unref?.();

    if (typeof registeredShutdownFn === 'function') {
        Promise.resolve(registeredShutdownFn(normalizedExitCode)).catch((error) => {
            console.error('Error during graceful shutdown:', error);
        });
    } else {
        process.exit(normalizedExitCode);
    }
}

let startupShutdown = null;

/**
 * Runs `stop` when this process is asked to stop before its graceful shutdown handlers exist.
 * Without a listener the signal itself ends the process, which runs no exit work, so whatever the
 * process has to give up first (its data folder lease) would stay behind. A signal that arrives
 * again while `stop` runs is ignored, and clearStartupShutdown() removes the handlers once the
 * graceful ones are in place.
 * @param {() => void} stop Gives up what the process holds, then exits
 * @param {object} [options]
 * @param {string|null} [options.message] An IPC message that also means stop, such as the supervisor's shutdown
 * @param {NodeJS.Process} [options.target] Where the events come from, for tests
 * @returns {void}
 */
export function registerStartupShutdown(stop, { message = null, target = process } = {}) {
    if (startupShutdown) return;
    let stopping = false;
    const handlers = new Map();
    const onStop = () => {
        if (stopping) return;
        stopping = true;
        stop();
    };
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    // Windows reports a closing console or Ctrl+Break as SIGBREAK and does not stop children with their parent.
    if (target.platform === 'win32') signals.push('SIGBREAK');
    for (const signal of signals) {
        handlers.set(signal, onStop);
        target.on(signal, onStop);
    }
    if (message) {
        const onMessage = (value) => {
            if (value === message) onStop();
        };
        handlers.set('message', onMessage);
        target.on('message', onMessage);
    }
    startupShutdown = { handlers, target };
}

/**
 * Removes the startup stop handlers. Call it in the same synchronous stretch that installs the
 * graceful shutdown handlers, so no stop can arrive in between.
 * @returns {void}
 */
export function clearStartupShutdown() {
    for (const [event, handler] of startupShutdown?.handlers ?? []) {
        startupShutdown.target.off(event, handler);
    }
    startupShutdown = null;
}
