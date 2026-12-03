import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import process from 'node:process';

const SERVER_SOURCE = new URL('../server.js', import.meta.url);
const SERVER_MAIN_SOURCE = new URL('../src/server-main.js', import.meta.url);

async function loadShutdownModule() {
    jest.resetModules();
    return import('../src/shutdown.js');
}

describe('graceful shutdown', () => {
    let exitSpy;
    let consoleErrorSpy;

    beforeEach(() => {
        jest.useFakeTimers();
        exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined);
        consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
        exitSpy.mockRestore();
        consoleErrorSpy.mockRestore();
        jest.resetModules();
    });

    test('normalizes signal strings before exiting', async () => {
        const { normalizeExitCode } = await loadShutdownModule();

        expect(normalizeExitCode('SIGINT')).toBe(0);
        expect(normalizeExitCode('SIGTERM')).toBe(0);
        expect(normalizeExitCode('130')).toBe(130);
        expect(normalizeExitCode(1)).toBe(1);
    });

    test('passes a numeric exit code to registered shutdown handlers and timeout exits', async () => {
        const { registerGracefulShutdown, requestGracefulExit } = await loadShutdownModule();
        const shutdownFn = jest.fn();

        registerGracefulShutdown(shutdownFn);
        requestGracefulExit('SIGINT');

        expect(shutdownFn).toHaveBeenCalledWith(0);
        expect(exitSpy).not.toHaveBeenCalled();

        jest.runOnlyPendingTimers();

        expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('forcing exit with code 0'));
        expect(exitSpy).toHaveBeenCalledWith(0);
    });

    test('uses a numeric exit code when no shutdown handler is registered', async () => {
        const { requestGracefulExit } = await loadShutdownModule();

        requestGracefulExit('SIGTERM');

        expect(exitSpy).toHaveBeenCalledWith(0);
    });

    test('does not wire process signals directly to the exit function', () => {
        const source = readFileSync(SERVER_MAIN_SOURCE, 'utf8');

        expect(source).toContain('process.on(\'SIGINT\', () => exitProcess(0));');
        expect(source).toContain('process.on(\'SIGTERM\', () => exitProcess(0));');
        expect(source).not.toContain('process.on(\'SIGINT\', exitProcess);');
        expect(source).not.toContain('process.on(\'SIGTERM\', exitProcess);');
    });

    test('startup stop handlers stop once, ignore a repeat and step aside when cleared', async () => {
        const { registerStartupShutdown, clearStartupShutdown } = await loadShutdownModule();
        const target = new EventEmitter();
        target.platform = 'linux';
        const stop = jest.fn();

        registerStartupShutdown(stop, { target });
        expect(['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => target.listenerCount(signal))).toEqual([1, 1, 1]);
        expect(target.listenerCount('SIGBREAK')).toBe(0);
        expect(target.listenerCount('message')).toBe(0);
        target.emit('SIGTERM');
        target.emit('SIGINT');
        expect(stop).toHaveBeenCalledTimes(1);

        clearStartupShutdown();
        target.emit('SIGHUP');
        expect(stop).toHaveBeenCalledTimes(1);
        expect(['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => target.listenerCount(signal))).toEqual([0, 0, 0]);
    });

    test('a startup stop handler answers the supervisor\'s shutdown message and no other message', async () => {
        const { registerStartupShutdown } = await loadShutdownModule();
        const target = new EventEmitter();
        target.platform = 'win32';
        const stop = jest.fn();

        registerStartupShutdown(stop, { target, message: 'neconyan:shutdown' });
        expect(target.listenerCount('SIGBREAK')).toBe(1);
        target.emit('message', { type: 'neconyan:plugin-update' });
        expect(stop).not.toHaveBeenCalled();
        target.emit('message', 'neconyan:shutdown');
        expect(stop).toHaveBeenCalledTimes(1);
    });

    test('the server covers stops from before the lease onwards until its graceful shutdown handlers exist', () => {
        const serverSource = readFileSync(SERVER_SOURCE, 'utf8');
        const serverMainSource = readFileSync(SERVER_MAIN_SOURCE, 'utf8');
        const lease = serverSource.indexOf('acquireDataRootOwner(globalThis.DATA_ROOT, \'server\'');
        const startupHandlers = serverSource.indexOf('registerStartupShutdown(');
        const handover = serverMainSource.indexOf('clearStartupShutdown();');

        expect(lease).toBeGreaterThan(-1);
        // Registered before the lease exists, so no stop can land on a held lease that nothing answers for.
        expect(startupHandlers).toBeGreaterThan(serverSource.indexOf('await import(\'./src/data-root-owner.js\')'));
        expect(startupHandlers).toBeLessThan(lease);
        expect(serverSource).toContain('process.on(\'exit\', () => { releaseHeldDataRootOwners(); });');
        expect(handover).toBeGreaterThan(serverMainSource.indexOf('process.on(\'SIGHUP\', () => exitProcess(0));'));
        expect(handover).toBeGreaterThan(serverMainSource.indexOf('process.on(\'message\', (message) =>'));
    });
});
