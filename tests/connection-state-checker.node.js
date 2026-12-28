import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import { Response } from 'node-fetch';

import {
    isSocketAddressConnected,
    isSocketConnected,
    pollSocketConnection,
    testExports,
} from '../src/connection-state-checker.js';
import { forwardFetchResponse } from '../src/util.js';

const PORT_HEX = {
    5555: '15B3',
    5556: '15B4',
};

function createSocket(remotePort = 5555, overrides = {}) {
    return {
        destroyed: false,
        localAddress: '127.0.0.1',
        localPort: 8080,
        remoteAddress: '127.0.0.2',
        remotePort,
        ...overrides,
    };
}

function createLinuxTcpTable(entries = [{ port: 5555, state: '01' }]) {
    const header = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode';
    const rows = entries.map((entry, index) => {
        const portHex = PORT_HEX[entry.port];
        const state = entry.state ?? '01';
        return `   ${index}: 0100007F:1F90 0200007F:${portHex} ${state} 00000000:00000000 00:00000000 00000000   100        0 0`;
    });

    return [header, ...rows].join('\n');
}

function createEmptyLinuxTable() {
    return '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';
}

function createMockResponse() {
    const response = new PassThrough();
    response.statusCode = 200;
    response.statusMessage = '';
    response.socket = {};

    return response;
}

beforeEach(() => {
    mock.restoreAll();
    testExports.clearConnectionTableCache();
});

afterEach(() => {
    mock.restoreAll();
    testExports.clearConnectionTableCache();
});

describe('connection-state-checker warm-cache new connection', () => {
    test('isSocketAddressConnected detects a new socket during a warm 50 ms cache', async () => {
        mock.method(os, 'platform', () => 'linux');

        let includeSocketB = false;
        mock.method(fs.promises, 'readFile', async file => {
            if (file !== '/proc/net/tcp') {
                return createEmptyLinuxTable();
            }

            return includeSocketB
                ? createLinuxTcpTable([{ port: 5555 }, { port: 5556 }])
                : createLinuxTcpTable([{ port: 5555 }]);
        });

        const socketA = createSocket(5555);
        const addrB = testExports.getSocketAddress(createSocket(5556));

        assert.equal(await isSocketConnected(socketA), true);

        includeSocketB = true;
        assert.equal(await isSocketAddressConnected(addrB), true);
    });

    test('isSocketConnected detects a new socket during a warm 50 ms cache', async () => {
        mock.method(os, 'platform', () => 'linux');

        let includeSocketB = false;
        mock.method(fs.promises, 'readFile', async file => {
            if (file !== '/proc/net/tcp') {
                return createEmptyLinuxTable();
            }

            return includeSocketB
                ? createLinuxTcpTable([{ port: 5555 }, { port: 5556 }])
                : createLinuxTcpTable([{ port: 5555 }]);
        });

        const socketA = createSocket(5555);
        const socketB = createSocket(5556);

        assert.equal(await isSocketConnected(socketA), true);

        includeSocketB = true;
        assert.equal(await isSocketConnected(socketB), true);
    });

    test('pollSocketConnection does not fire onDisconnect for a new socket during a warm 50 ms cache', async () => {
        mock.method(os, 'platform', () => 'linux');
        mock.method(console, 'info', () => undefined);

        let includeSocketB = false;
        let expectRefreshRead = false;
        let resolveRefreshTcp6ReadDone;
        const refreshTcp6ReadDone = new Promise(resolve => {
            resolveRefreshTcp6ReadDone = resolve;
        });

        mock.method(fs.promises, 'readFile', async file => {
            if (file !== '/proc/net/tcp') {
                if (expectRefreshRead) {
                    resolveRefreshTcp6ReadDone();
                }
                return createEmptyLinuxTable();
            }

            return includeSocketB
                ? createLinuxTcpTable([{ port: 5555 }, { port: 5556 }])
                : createLinuxTcpTable([{ port: 5555 }]);
        });

        const socketA = createSocket(5555);
        const socketB = createSocket(5556);

        assert.equal(await isSocketConnected(socketA), true);

        includeSocketB = true;
        expectRefreshRead = true;

        let resolveDisconnectFired;
        const disconnectFired = new Promise(resolve => {
            resolveDisconnectFired = resolve;
        });
        const onDisconnect = mock.fn(() => {
            resolveDisconnectFired();
        });

        const stopPolling = pollSocketConnection(socketB, 50, onDisconnect);
        try {
            await Promise.race([refreshTcp6ReadDone, disconnectFired]);
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(onDisconnect.mock.callCount(), 0);
        } finally {
            stopPolling();
        }
    });

    test('forwardFetchResponse delivers streamed body on a new connection during a warm 50 ms cache', async () => {
        mock.method(os, 'platform', () => 'linux');
        mock.method(console, 'info', () => undefined);

        let includeSocketB = false;
        let expectRefreshRead = false;
        let resolveRefreshTcp6ReadDone;
        const refreshTcp6ReadDone = new Promise(resolve => {
            resolveRefreshTcp6ReadDone = resolve;
        });

        mock.method(fs.promises, 'readFile', async file => {
            if (file !== '/proc/net/tcp') {
                if (expectRefreshRead) {
                    resolveRefreshTcp6ReadDone();
                }
                return createEmptyLinuxTable();
            }

            return includeSocketB
                ? createLinuxTcpTable([{ port: 5555 }, { port: 5556 }])
                : createLinuxTcpTable([{ port: 5555 }]);
        });

        const socketA = createSocket(5555);
        const socketB = createSocket(5556);

        assert.equal(await isSocketConnected(socketA), true);

        includeSocketB = true;
        expectRefreshRead = true;

        let resolveDisconnectFired;
        const disconnectFired = new Promise(resolve => {
            resolveDisconnectFired = resolve;
        });
        const onDisconnect = mock.fn(() => {
            resolveDisconnectFired();
        });

        const response = createMockResponse();
        const chunks = [];
        response.on('data', chunk => chunks.push(Buffer.from(chunk)));
        const finished = once(response, 'finish');

        const upstreamBody = new PassThrough();
        const from = new Response(upstreamBody, {
            headers: { 'content-type': 'text/event-stream' },
        });

        await forwardFetchResponse(from, response, { socket: socketB }, onDisconnect);

        await Promise.race([refreshTcp6ReadDone, disconnectFired]);
        await new Promise(resolve => setImmediate(resolve));

        const destroyedBeforeWrite = upstreamBody.destroyed;
        if (!upstreamBody.destroyed) {
            upstreamBody.write('data: hello\n\n');
            upstreamBody.end();
        }

        await finished;

        assert.equal(onDisconnect.mock.callCount(), 0);
        assert.equal(destroyedBeforeWrite, false);
        assert.equal(Buffer.concat(chunks).toString('utf8'), 'data: hello\n\n');
    });

    test('isSocketAddressConnected still detects a genuine disconnect during a warm 50 ms cache', async () => {
        mock.method(os, 'platform', () => 'linux');
        mock.method(fs.promises, 'readFile', async file => file === '/proc/net/tcp'
            ? createLinuxTcpTable([{ port: 5555 }, { port: 5556, state: '08' }])
            : createEmptyLinuxTable());

        const socketA = createSocket(5555);
        const addrB = testExports.getSocketAddress(createSocket(5556));

        assert.equal(await isSocketConnected(socketA), true);
        assert.equal(await isSocketAddressConnected(addrB), false);
    });

    test('pollSocketConnection fires onDisconnect promptly for a genuine disconnect during a warm 50 ms cache', async () => {
        mock.method(os, 'platform', () => 'linux');
        mock.method(console, 'info', () => undefined);
        mock.method(fs.promises, 'readFile', async file => file === '/proc/net/tcp'
            ? createLinuxTcpTable([{ port: 5555 }, { port: 5556, state: '08' }])
            : createEmptyLinuxTable());

        const socketA = createSocket(5555);
        const socketB = createSocket(5556);

        assert.equal(await isSocketConnected(socketA), true);

        let resolveDisconnectFired;
        const disconnectFired = new Promise(resolve => {
            resolveDisconnectFired = resolve;
        });
        const onDisconnect = mock.fn(() => {
            resolveDisconnectFired();
        });

        const stopPolling = pollSocketConnection(socketB, 50, onDisconnect);
        try {
            let timeoutId;
            await Promise.race([
                disconnectFired,
                new Promise((_, reject) => {
                    timeoutId = setTimeout(() => reject(new Error('Timed out waiting for onDisconnect')), 250);
                    timeoutId.unref?.();
                }),
            ]).finally(() => clearTimeout(timeoutId));

            assert.equal(onDisconnect.mock.callCount(), 1);
        } finally {
            stopPolling();
        }
    });

    test('cold-cache genuine disconnect avoids a redundant second OS read', async () => {
        mock.method(os, 'platform', () => 'linux');
        const readFileMock = mock.method(fs.promises, 'readFile', async file => file === '/proc/net/tcp'
            ? createLinuxTcpTable([{ port: 5556, state: '08' }])
            : createEmptyLinuxTable());

        const addrB = testExports.getSocketAddress(createSocket(5556));

        assert.equal(await isSocketAddressConnected(addrB), false);
        assert.equal(readFileMock.mock.callCount(), 2);
    });

    test('fail-open is preserved when refresh returns an unreadable Linux proc table', async () => {
        mock.method(os, 'platform', () => 'linux');
        mock.method(console, 'debug', () => undefined);

        let rejectRefresh = false;
        mock.method(fs.promises, 'readFile', async file => {
            if (rejectRefresh) {
                throw Object.assign(new Error('denied'), { code: 'EACCES' });
            }

            return file === '/proc/net/tcp'
                ? createLinuxTcpTable([{ port: 5555 }])
                : createEmptyLinuxTable();
        });

        const socketA = createSocket(5555);
        const addrB = testExports.getSocketAddress(createSocket(5556));

        assert.equal(await isSocketConnected(socketA), true);

        rejectRefresh = true;
        assert.equal(await isSocketAddressConnected(addrB), true);
    });
});
