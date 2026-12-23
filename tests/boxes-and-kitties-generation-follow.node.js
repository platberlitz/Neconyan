/* global globalThis */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createApi } from '../public/scripts/boxes-and-kitties/api.js';
import { followGeneration, submit } from '../public/scripts/boxes-and-kitties/generation-follow.js';
import { generationTicket } from '../src/boxes-and-kitties/generation-records.js';

function jsonRes(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

test('BK02: GM replay ticket exposes gmId and submit hydrates { gm, copy }', async () => {
    const ticket = generationTicket({
        id: 'job_gm',
        type: 'bk.generate',
        owner: 'default-user',
        state: 'completed',
        bk: { schema: 'bk.gen/1', kind: 'gm', stage: 'done', statusVersion: 2, attempt: 1, gmId: 'gm_42', result: { copy: 'Adapted.' } },
    });
    assert.equal(ticket.gmId, 'gm_42');

    const prevFetch = globalThis.fetch;
    globalThis.fetch = async url => {
        const u = String(url);
        if (u.endsWith('/gms')) return jsonRes({ replay: true, generation: ticket }, 202);
        if (u.endsWith('/generations/job_gm')) return jsonRes({ generation: ticket });
        if (u.endsWith('/gms/gm_42')) return jsonRes({ gm: { id: 'gm_42', name: 'Pip' } });
        throw new Error(`unexpected fetch: ${u}`);
    };
    try {
        const api = createApi(() => ({}));
        const out = await submit(api, '/gms', { name: 'Pip' });
        assert.deepEqual(out.gm, { id: 'gm_42', name: 'Pip' });
        assert.equal(out.copy, 'Adapted.');
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('BK03: failed replay ticket carrying campaignId rejects instead of returning stale campaign', async () => {
    const prevFetch = globalThis.fetch;
    const failed = {
        operationId: 'job_stale',
        kind: 'turn',
        status: 'failed',
        reason: 'stale_state',
        error: 'The story moved on.',
        campaignId: 'camp_old',
        statusVersion: 3,
    };
    globalThis.fetch = async url => {
        const u = String(url);
        if (u.includes('/choose')) return jsonRes({ replay: true, generation: failed }, 202);
        if (u.includes('/generations/job_stale')) return jsonRes({ generation: failed });
        if (u.includes('/campaigns/camp_old')) throw new Error('must not read stale campaign');
        throw new Error(`unexpected fetch: ${u}`);
    };
    try {
        const api = createApi(() => ({}));
        await assert.rejects(
            () => submit(api, '/campaigns/camp_old/choose', {}),
            err => err.code === 'stale_state' || /moved on/i.test(err.message),
        );
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('BK04: truncated ok JSON throws so submit retries with the same submission key', async () => {
    const prevFetch = globalThis.fetch;
    const keys = [];
    let calls = 0;
    globalThis.fetch = async (url, init) => {
        calls += 1;
        keys.push(init?.headers?.['X-BK-Submission']);
        if (calls === 1) {
            return new Response('{"truncated":', {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        return jsonRes({ ok: true, result: 'recovered' });
    };
    try {
        const api = createApi(() => ({}));
        const out = await submit(api, '/personas/suggest', { personaId: 'p.png' });
        assert.equal(out.ok, true);
        assert.equal(calls, 2);
        assert.ok(keys[0] && keys[0] === keys[1], 'same submission key reused across retry');
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('BK05: aborting during submit sends /stop with a fresh non-aborted signal', async () => {
    const prevFetch = globalThis.fetch;
    const ac = new AbortController();
    let stopSignalAborted = null;
    const ticket = { operationId: 'job_stop', kind: 'turn', status: 'running', statusVersion: 1 };
    globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.includes('/choose')) return jsonRes({ generation: ticket }, 202);
        if (u.includes('/generations/job_stop/stop')) {
            stopSignalAborted = init?.signal ? init.signal.aborted : false;
            return jsonRes({ generation: { ...ticket, status: 'cancelled' } });
        }
        if (u.includes('/generations/job_stop')) {
            ac.abort();
            const err = new Error('aborted');
            err.name = 'AbortError';
            throw err;
        }
        throw new Error(`unexpected fetch: ${u}`);
    };
    try {
        const api = createApi(() => ({ signal: ac.signal }));
        await assert.rejects(() => submit(api, '/campaigns/c/choose', {}, true, ac.signal));
        assert.equal(stopSignalAborted, false, 'stop POST must not inherit aborted caller signal');
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('BK11: followGeneration without explicit signal rethrows AbortError instead of looping forever', async () => {
    let polls = 0;
    const api = {
        call: async () => {
            polls += 1;
            const err = new Error('aborted');
            err.name = 'AbortError';
            throw err;
        },
    };
    await assert.rejects(
        () => followGeneration(api, { operationId: 'job_abort', status: 'running' }),
        err => err.name === 'AbortError',
    );
    assert.equal(polls, 1);
});
