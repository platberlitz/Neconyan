import { afterAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { getNativeAppLifecycle, NATIVE_APP_LIFECYCLE_EVENT } from '../public/scripts/native-app-lifecycle.js';
import {
    beginRoleplaySave, bindRoleplayAccount, confirmRoleplayOverwrite, finishRoleplaySave,
    getRoleplaySourceId, parseRoleplayRead, rememberRoleplayRead, roleplayAccountStamp, sendRoleplayLifecycle,
    sendRoleplaySave, setRoleplaySaveAttemptTimeoutMs, setRoleplaySaveRetryDelays,
} from '../public/scripts/roleplay-save-chain.js';

const mockWindow = typeof global.window === 'undefined' ? new EventTarget() : null;
if (mockWindow) global.window = mockWindow;
const setNativeAppState = state => {
    getNativeAppLifecycle();
    global.window.dispatchEvent(new CustomEvent(NATIVE_APP_LIFECYCLE_EVENT, { detail: { state } }));
};

const account = { accountId: '11111111-1111-4111-8111-111111111111', dataEpoch: 1 };
const locator = { group: false, avatar: 'Nova.png', chat: 'Source' };
const source = { instanceId: '22222222-2222-4222-8222-222222222222', revision: 1, rawHash: 'a'.repeat(64) };
const evidence = { account, source };
const payload = () => ({ avatar_url: locator.avatar, file_name: locator.chat, chat: [{ chat_metadata: {} }, { mes: 'queued text' }] });
const response = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
const readResponse = value => ({ ok: true, headers: { get: () => JSON.stringify(value) }, json: async () => [] });
const acknowledged = (body, overrides = {}) => {
    const request = JSON.parse(body);
    return response(200, { ok: true, integrity: 'saved', roleplay: { account: request.roleplay.account,
        operationKey: request.roleplay.operationKey, changed: true,
        source: { instanceId: request.roleplay.source?.instanceId || source.instanceId,
            revision: (request.roleplay.source?.revision || 0) + 1, rawHash: 'b'.repeat(64) }, ...overrides } });
};

let owner;
let run = 0;
beforeEach(() => {
    owner = `save-chain-${++run}`;
    bindRoleplayAccount(owner, account);
    // Three quick sends per save, so tests stay fast; the recovery tests set longer waits themselves.
    setRoleplaySaveRetryDelays([0, 0]);
});
afterAll(() => {
    setRoleplaySaveRetryDelays();
});

describe('protected browser save authority', () => {
    test('link evidence is the exact applied editor identity and does not establish missing authority', () => {
        expect(getRoleplaySourceId(locator)).toBeNull();
        rememberRoleplayRead(locator, evidence);
        expect(getRoleplaySourceId(locator)).toBe(source.instanceId);
        expect(getRoleplaySourceId({ ...locator, chat: 'Other' })).toBeNull();
        expect(getRoleplaySourceId({ ...locator, avatar: 'Other.png' })).toBeNull();
    });
    test('validates the read account and exact locator without normalising Unicode names', () => {
        const unicode = { group: true, chat: 'お話 🐾' };
        const read = readResponse({ account, locator: unicode, vacancy: 0 });
        expect(parseRoleplayRead(read, unicode)).toEqual({ account, vacancy: 0 });
        expect(() => parseRoleplayRead(read, { ...unicode, chat: 'Other' })).toThrow();
        expect(() => parseRoleplayRead(readResponse({ account, locator, source: { ...source, revision: '1' } }), locator)).toThrow();
        expect(() => parseRoleplayRead(readResponse({ account, locator, source, vacancy: 0 }), locator)).toThrow();
    });

    test('missing read authority never triggers an automatic load or a save', async () => {
        const token = beginRoleplaySave(locator, { operationKey: 'missing-read' });
        const send = jest.fn();
        const load = jest.fn();
        await expect(sendRoleplaySave(token, payload(), send, load)).rejects.toMatchObject({ code: 'ROLEPLAY_READ_REQUIRED' });
        finishRoleplaySave(token);
        expect(send).not.toHaveBeenCalled();
        expect(load).not.toHaveBeenCalled();
    });

    test('lost responses retry the immutable body and original operation key', async () => {
        rememberRoleplayRead(locator, evidence);
        const token = beginRoleplaySave(locator, { operationKey: 'same-request' });
        const data = payload();
        const sent = [];
        const result = await sendRoleplaySave(token, data, async body => {
            sent.push(body);
            data.chat[1].mes = 'later edit';
            if (sent.length === 1) throw new Error('lost response');
            return acknowledged(body);
        });
        finishRoleplaySave(token);
        expect(result.ok).toBe(true);
        expect(sent).toHaveLength(2);
        expect(sent[1]).toBe(sent[0]);
        expect(JSON.parse(sent[0])).toMatchObject({ chat: [{}, { mes: 'queued text' }], roleplay: { account, operationKey: 'same-request', source } });
    });

    test('a queued successor advances only from its own fully settled predecessor', async () => {
        rememberRoleplayRead(locator, evidence);
        const first = beginRoleplaySave(locator, { operationKey: 'first' });
        const second = beginRoleplaySave(locator, { operationKey: 'second' });
        expect(rememberRoleplayRead(locator, { account, source: { ...source, revision: 50 } })).toBe(false);
        const sendSecond = jest.fn(async body => acknowledged(body, { source: { ...source, revision: 3, rawHash: 'c'.repeat(64) } }));
        const waiting = sendRoleplaySave(second, payload(), sendSecond);
        await sendRoleplaySave(first, payload(), async body => acknowledged(body));
        await Promise.resolve();
        expect(sendSecond).not.toHaveBeenCalled();
        finishRoleplaySave(first);
        await expect(waiting).resolves.toMatchObject({ ok: true });
        finishRoleplaySave(second);
        expect(JSON.parse(sendSecond.mock.calls[0][0]).roleplay.source).toEqual({ ...source, revision: 2, rawHash: 'b'.repeat(64) });
    });

    test('a definitive refusal does not consume or refresh its original source', async () => {
        rememberRoleplayRead(locator, evidence);
        const first = beginRoleplaySave(locator, { operationKey: 'refused' });
        const second = beginRoleplaySave(locator, { operationKey: 'after-refusal' });
        await expect(sendRoleplaySave(first, payload(), async () => response(409, { error: 'destructive', reason: 'shrink' })))
            .resolves.toMatchObject({ ok: false, status: 409 });
        finishRoleplaySave(first);
        const send = jest.fn(async body => acknowledged(body));
        await sendRoleplaySave(second, payload(), send);
        finishRoleplaySave(second);
        expect(JSON.parse(send.mock.calls[0][0]).roleplay.source).toEqual(source);
    });

    test('a fresh read after the queue settles replaces the old completed source', async () => {
        rememberRoleplayRead(locator, evidence);
        const first = beginRoleplaySave(locator, { operationKey: 'completed' });
        await sendRoleplaySave(first, payload(), async body => acknowledged(body));
        await finishRoleplaySave(first);
        const latest = { ...source, revision: 5, rawHash: 'e'.repeat(64) };
        expect(rememberRoleplayRead(locator, { account, source: latest })).toBe(true);
        const second = beginRoleplaySave(locator, { operationKey: 'from-latest-read' });
        const send = jest.fn(async body => acknowledged(body));
        await sendRoleplaySave(second, payload(), send);
        await finishRoleplaySave(second);
        expect(JSON.parse(send.mock.calls[0][0]).roleplay.source).toEqual(latest);
    });

    test('an undispatched cancellation preserves its predecessor acknowledgement', async () => {
        rememberRoleplayRead(locator, evidence);
        const first = beginRoleplaySave(locator, { operationKey: 'before-cancel' });
        const cancelled = beginRoleplaySave(locator, { operationKey: 'cancelled-before-send' });
        const third = beginRoleplaySave(locator, { operationKey: 'after-cancel' });
        await sendRoleplaySave(first, payload(), async body => acknowledged(body));
        await finishRoleplaySave(first);
        await finishRoleplaySave(cancelled);
        const send = jest.fn(async body => acknowledged(body, { source: { ...source, revision: 3, rawHash: 'c'.repeat(64) } }));
        await sendRoleplaySave(third, payload(), send);
        await finishRoleplaySave(third);
        expect(JSON.parse(send.mock.calls[0][0]).roleplay.source).toEqual({ ...source, revision: 2, rawHash: 'b'.repeat(64) });
    });

    test('explicit overwrite gets a new key and queued successors wait for that final result', async () => {
        rememberRoleplayRead(locator, evidence);
        const first = beginRoleplaySave(locator, { operationKey: 'stale-attempt' });
        const second = beginRoleplaySave(locator, { operationKey: 'after-confirmation' });
        const current = { account, source: { ...source, revision: 7, rawHash: 'd'.repeat(64) } };
        const refused = await sendRoleplaySave(first, payload(), async () => response(400, { error: 'integrity', roleplay: current }));
        expect(refused.status).toBe(400);
        expect(() => confirmRoleplayOverwrite(first, 'stale-attempt')).toThrow();
        confirmRoleplayOverwrite(first, 'confirmed-overwrite');
        const forced = jest.fn(async body => acknowledged(body));
        await sendRoleplaySave(first, payload(), forced);
        const send = jest.fn(async body => acknowledged(body, { source: { ...source, revision: 9, rawHash: 'c'.repeat(64) } }));
        const waiting = sendRoleplaySave(second, payload(), send);
        await Promise.resolve();
        expect(send).not.toHaveBeenCalled();
        finishRoleplaySave(first);
        await waiting;
        finishRoleplaySave(second);
        expect(JSON.parse(forced.mock.calls[0][0])).toMatchObject({ force: true, roleplay: { operationKey: 'confirmed-overwrite', source: current.source } });
        expect(JSON.parse(send.mock.calls[0][0]).roleplay.source.revision).toBe(8);
    });

    test('unknown outcomes block successors, overwrite and fresh reads rather than rebasing', async () => {
        rememberRoleplayRead(locator, evidence);
        const first = beginRoleplaySave(locator, { operationKey: 'unknown' });
        const second = beginRoleplaySave(locator, { operationKey: 'blocked-successor' });
        const failed = jest.fn(async () => { throw new Error('offline'); });
        await expect(sendRoleplaySave(first, payload(), failed)).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN' });
        expect(failed).toHaveBeenCalledTimes(3);
        expect(new Set(failed.mock.calls.map(([body]) => body)).size).toBe(1);
        expect(() => confirmRoleplayOverwrite(first, 'unsafe-force')).toThrow();
        finishRoleplaySave(first);
        expect(rememberRoleplayRead(locator, { account, source: { ...source, revision: 99 } })).toBe(false);
        const send = jest.fn(async () => { throw new Error('still offline'); });
        await expect(sendRoleplaySave(second, payload(), send)).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN' });
        finishRoleplaySave(second);
        // The successor only asks again about the unconfirmed save, with its exact body and key. Its own edits never travel.
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toBe(failed.mock.calls[0][0]);
        expect(rememberRoleplayRead(locator, { account, source: { ...source, revision: 99 } })).toBe(false);
    });

    test('explicit background read/edit work keeps that read even after another save', async () => {
        rememberRoleplayRead(locator, evidence);
        const first = beginRoleplaySave(locator, { operationKey: 'queued-first' });
        const second = beginRoleplaySave(locator, { operationKey: 'explicit-background', evidence });
        await sendRoleplaySave(first, payload(), async body => acknowledged(body));
        finishRoleplaySave(first);
        const send = jest.fn(async () => response(400, { error: 'integrity', roleplay: { account, source: { ...source, revision: 2 } } }));
        await sendRoleplaySave(second, payload(), send);
        finishRoleplaySave(second);
        expect(JSON.parse(send.mock.calls[0][0]).roleplay.source).toEqual(source);
    });

    for (const queued of [false, true]) {
        test(`background work never refreshes ${queued ? 'queued' : 'later'} editor authority`, async () => {
            rememberRoleplayRead(locator, evidence);
            const background = beginRoleplaySave(locator, { operationKey: 'background', evidence });
            const editor = queued ? beginRoleplaySave(locator, { operationKey: 'editor' }) : null;
            await sendRoleplaySave(background, payload(), async body => acknowledged(body));
            const active = editor ?? beginRoleplaySave(locator, { operationKey: 'editor' });
            const send = jest.fn(async () => response(400, { error: 'integrity' }));
            const pending = sendRoleplaySave(active, payload(), send);
            await finishRoleplaySave(background);
            await expect(pending).resolves.toMatchObject({ ok: false, status: 400 });
            await finishRoleplaySave(active);
            expect(JSON.parse(send.mock.calls[0][0]).roleplay.source).toEqual(source);
        });
    }

    test('a created destination gives no editor authority before an applied read', async () => {
        const created = beginRoleplaySave(locator, { operationKey: 'create-only', create: true });
        await sendRoleplaySave(created, payload(), async body => acknowledged(body),
            async () => readResponse({ account, locator, vacancy: 0 }));
        await finishRoleplaySave(created);
        const editor = beginRoleplaySave(locator, { operationKey: 'editor-after-create' });
        await expect(sendRoleplaySave(editor, payload(), jest.fn())).rejects.toMatchObject({ code: 'ROLEPLAY_READ_REQUIRED' });
        await finishRoleplaySave(editor);
    });

    test('group navigation changes raw authority without advancing semantic revision', async () => {
        const group = { kind: 'group', groupId: 'group' };
        rememberRoleplayRead(group, evidence);
        const first = beginRoleplaySave(group, { operationKey: 'group-navigation' });
        const send = jest.fn(async body => {
            const request = JSON.parse(body);
            return response(200, { ok: true, roleplay: { account, operationKey: request.roleplay.operationKey,
                changed: false, rawChanged: true, source: { ...source, rawHash: 'b'.repeat(64) } } });
        });
        await expect(sendRoleplaySave(first, { id: 'group', name: 'Same group' }, send)).resolves.toMatchObject({ ok: true });
        await finishRoleplaySave(first);
        const next = beginRoleplaySave(group, { operationKey: 'group-edit' });
        const second = jest.fn(async body => {
            const request = JSON.parse(body);
            return response(200, { ok: true, roleplay: { account, operationKey: request.roleplay.operationKey,
                changed: true, rawChanged: true, source: { ...source, revision: 2, rawHash: 'c'.repeat(64) } } });
        });
        await sendRoleplaySave(next, { id: 'group', name: 'Edited group' }, second);
        await finishRoleplaySave(next);
        expect(JSON.parse(second.mock.calls[0][0]).roleplay.source).toEqual({ ...source, rawHash: 'b'.repeat(64) });
    });

    test('a background group continuation uses its frozen predecessor without advancing editor authority', async () => {
        const group = { kind: 'group', groupId: 'group' };
        rememberRoleplayRead(group, evidence);
        const foreground = beginRoleplaySave(group, { operationKey: 'foreground' });
        const background = beginRoleplaySave(group, { operationKey: 'background', after: foreground });
        const first = async body => {
            const request = JSON.parse(body);
            return response(200, { ok: true, roleplay: { account, operationKey: request.roleplay.operationKey,
                changed: true, rawChanged: true, source: { ...source, revision: 2, rawHash: 'b'.repeat(64) } } });
        };
        const queued = jest.fn(async body => {
            const request = JSON.parse(body);
            return response(200, { ok: true, roleplay: { account, operationKey: request.roleplay.operationKey,
                changed: true, rawChanged: true, source: { ...source, revision: 3, rawHash: 'c'.repeat(64) } } });
        });
        const waiting = sendRoleplaySave(background, { id: 'group' }, queued);
        await sendRoleplaySave(foreground, { id: 'group' }, first);
        await finishRoleplaySave(foreground);
        await waiting;
        await finishRoleplaySave(background);
        expect(JSON.parse(queued.mock.calls[0][0]).roleplay.source).toEqual({ ...source, revision: 2, rawHash: 'b'.repeat(64) });
        const editor = beginRoleplaySave(group, { operationKey: 'stale-editor' });
        const refusal = jest.fn(async () => response(409, { error: 'roleplay_source_changed' }));
        await sendRoleplaySave(editor, { id: 'group' }, refusal);
        await finishRoleplaySave(editor);
        expect(JSON.parse(refusal.mock.calls[0][0]).roleplay.source).toEqual({ ...source, revision: 2, rawHash: 'b'.repeat(64) });
    });

    test('only explicit new destinations can discover a vacancy before writing', async () => {
        const created = beginRoleplaySave(locator, { operationKey: 'create', create: true });
        const load = jest.fn(async () => readResponse({ account, locator, vacancy: 3 }));
        const send = jest.fn(async body => acknowledged(body));
        await sendRoleplaySave(created, payload(), send, load);
        finishRoleplaySave(created);
        expect(load).toHaveBeenCalledTimes(1);
        expect(JSON.parse(send.mock.calls[0][0]).roleplay).toEqual({ account, operationKey: 'create', vacancy: 3 });
    });

    test('an occupied create destination requires explicit confirmation, not automatic overwrite', async () => {
        const token = beginRoleplaySave(locator, { operationKey: 'occupied-create', create: true });
        const send = jest.fn(async body => acknowledged(body));
        const load = jest.fn(async () => readResponse({ account, locator, source }));
        await expect(sendRoleplaySave(token, payload(), send, load)).resolves.toMatchObject({ status: 400, data: { error: 'integrity', roleplay: evidence } });
        expect(send).not.toHaveBeenCalled();
        confirmRoleplayOverwrite(token, 'overwrite-occupied');
        await sendRoleplaySave(token, payload(), send, load);
        finishRoleplaySave(token);
        expect(JSON.parse(send.mock.calls[0][0])).toMatchObject({ force: true, roleplay: { source, operationKey: 'overwrite-occupied' } });
        expect(load).toHaveBeenCalledTimes(1);
    });

    test('a same-handle epoch change cannot refresh old queued authority', async () => {
        rememberRoleplayRead(locator, evidence);
        const captured = roleplayAccountStamp();
        const token = beginRoleplaySave(locator, { operationKey: 'old-epoch' });
        expect(bindRoleplayAccount(owner, { ...account, dataEpoch: 2 })).toBe(false);
        expect(bindRoleplayAccount(owner, account)).toBe(false);
        expect(() => parseRoleplayRead(readResponse({ account, locator, source }), locator, captured)).toThrow();
        const send = jest.fn();
        await expect(sendRoleplaySave(token, payload(), send)).rejects.toMatchObject({ code: 'ROLEPLAY_ACCOUNT_CHANGED' });
        finishRoleplaySave(token);
        expect(send).not.toHaveBeenCalled();
    });

    test('an account change while a response is in flight never updates the new account', async () => {
        rememberRoleplayRead(locator, evidence);
        const captured = roleplayAccountStamp();
        const token = beginRoleplaySave(locator, { operationKey: 'in-flight' });
        const send = jest.fn(async body => {
            bindRoleplayAccount('another-profile', account);
            return acknowledged(body);
        });
        await expect(sendRoleplaySave(token, payload(), send)).rejects.toMatchObject({ code: 'ROLEPLAY_ACCOUNT_CHANGED' });
        finishRoleplaySave(token);
        expect(send).toHaveBeenCalledTimes(1);
        expect(() => parseRoleplayRead(readResponse({ account, locator, source }), locator, captured)).toThrow();
    });

    for (const [name, overrides] of [
        ['wrong key', { operationKey: 'someone-else' }],
        ['wrong revision', { source: { ...source, revision: 50 } }],
        ['wrong account', { account: { ...account, dataEpoch: 2 } }],
    ]) {
        test(`a successful HTTP status with ${name} is not an acknowledgement`, async () => {
            rememberRoleplayRead(locator, evidence);
            const token = beginRoleplaySave(locator, { operationKey: 'must-match' });
            const send = jest.fn(async body => acknowledged(body, overrides));
            await expect(sendRoleplaySave(token, payload(), send)).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN' });
            finishRoleplaySave(token);
            expect(send).toHaveBeenCalledTimes(3);
            expect(rememberRoleplayRead(locator, evidence)).toBe(false);
        });
    }
});

describe('a save that meets writes of the server itself', () => {
    const refusal = revision => response(400, { error: 'integrity', roleplay: { account, source: { ...source, revision, rawHash: 'c'.repeat(64) } },
        serverWrites: [{ count: 1, settings: [['variables', [], [{ turn: revision }]]], rows: [], tail: null, append: [] }] });
    const send = async (answers, { catchUp = jest.fn(() => true), data = payload(), key = 'caught-up' } = {}) => {
        rememberRoleplayRead(locator, evidence);
        const token = beginRoleplaySave(locator, { operationKey: key });
        const sent = [];
        const result = await sendRoleplaySave(token, data, async body => {
            sent.push(JSON.parse(body));
            return answers(sent.length, body);
        }, undefined, { catchUp });
        finishRoleplaySave(token);
        return { result, sent, catchUp };
    };

    test('is sent once more over the version it carried, under a key of its own', async () => {
        const { result, sent, catchUp } = await send((count, body) => count === 1 ? refusal(2) : acknowledged(body));
        expect(result.ok).toBe(true);
        expect(catchUp).toHaveBeenCalledTimes(1);
        expect(sent.map(body => [body.roleplay.source.revision, body.roleplay.operationKey])).toEqual([[1, 'caught-up'], [2, 'caught-up~1']]);
        expect(sent[1].chat).toEqual([{ chat_metadata: { variables: { turn: 2 } } }, { mes: 'queued text' }]);
    });

    test('says, for the server log, that it caught up and over which version it was first sent', async () => {
        const plain = revision => response(400, { error: 'integrity', roleplay: { account, source: { ...source, revision, rawHash: 'c'.repeat(64) } },
            serverWrites: [{ count: 1, settings: [], rows: [], tail: null, append: [] }] });
        const { sent } = await send((count, body) => count < 3 ? plain(count + 1) : acknowledged(body));
        expect(sent.map(body => body.roleplay.catchUp)).toEqual([undefined, { round: 1, from: source }, { round: 2, from: source }]);
    });

    test('does not say it caught up when it is an overwrite', async () => {
        rememberRoleplayRead(locator, evidence);
        const token = beginRoleplaySave(locator, { operationKey: 'overwrite-after-catch-up' });
        const sent = [];
        const catchUp = jest.fn(() => catchUp.mock.calls.length === 1);
        const refused = await sendRoleplaySave(token, payload(), async body => {
            sent.push(JSON.parse(body));
            return refusal(sent.length + 1);
        }, undefined, { catchUp });
        expect(refused.ok).toBe(false);
        expect(sent.map(body => body.roleplay.catchUp?.round)).toEqual([undefined, 1]);
        confirmRoleplayOverwrite(token, 'confirmed-overwrite');
        await sendRoleplaySave(token, { ...payload(), force: true }, async body => {
            sent.push(JSON.parse(body));
            return acknowledged(body);
        }, undefined, { catchUp });
        finishRoleplaySave(token);
        expect(sent.at(-1)).toMatchObject({ force: true, roleplay: { operationKey: 'confirmed-overwrite' } });
        expect(sent.at(-1).roleplay.catchUp).toBeUndefined();
    });

    test('is refused as before when the page cannot carry them, or the server does not name them', async () => {
        const declined = await send(() => refusal(2), { catchUp: jest.fn(() => false) });
        expect(declined.result).toMatchObject({ ok: false, data: { error: 'integrity' } });
        expect(declined.sent).toHaveLength(1);
        const unnamed = await send(() => response(400, { error: 'integrity', roleplay: { account, source: { ...source, revision: 2 } } }));
        expect(unnamed.result.ok).toBe(false);
        expect(unnamed.catchUp).not.toHaveBeenCalled();
    });

    test('stops after five rounds, and never carries anything into a forced save', async () => {
        const chased = await send(count => response(400, { error: 'integrity', roleplay: { account, source: { ...source, revision: count + 1, rawHash: 'c'.repeat(64) } },
            serverWrites: [{ count: 1, settings: [], rows: [], tail: null, append: [] }] }));
        expect(chased.result.ok).toBe(false);
        expect(chased.sent).toHaveLength(6);
        const forced = await send(() => refusal(2), { data: { ...payload(), force: true } });
        expect(forced.result.ok).toBe(false);
        expect(forced.catchUp).not.toHaveBeenCalled();
    });
});

describe('unconfirmed save recovery', () => {
    const hashFor = revision => String(revision % 10).repeat(64);
    // A server that applies each save on top of the version it names, and replays a receipt for a key it already applied.
    const ackNext = body => {
        const request = JSON.parse(body);
        const revision = request.roleplay.source.revision + 1;
        return response(200, { ok: true, integrity: 'saved', roleplay: { account: request.roleplay.account,
            operationKey: request.roleplay.operationKey, changed: true,
            source: { instanceId: request.roleplay.source.instanceId, revision, rawHash: hashFor(revision) } } });
    };
    const keyOf = body => JSON.parse(body).roleplay.operationKey;
    const offline = async () => { throw new Error('offline'); };

    async function blockedChain(key = 'unconfirmed') {
        rememberRoleplayRead(locator, evidence);
        const first = beginRoleplaySave(locator, { operationKey: key });
        const failed = jest.fn(offline);
        await expect(sendRoleplaySave(first, payload(), failed)).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN' });
        await finishRoleplaySave(first);
        return { first, firstBody: failed.mock.calls[0][0] };
    }

    test('the default resend window rides out a server restart, and the waits are validated', () => {
        setRoleplaySaveRetryDelays();
        const defaults = setRoleplaySaveRetryDelays([0]);
        expect(defaults.reduce((total, delay) => total + delay, 0)).toBeGreaterThanOrEqual(10_000);
        expect(() => setRoleplaySaveRetryDelays([-1])).toThrow(TypeError);
        expect(() => setRoleplaySaveRetryDelays([Number.NaN])).toThrow(TypeError);
    });

    test('an outage longer than 0.75 s still lands with the same body and operation key', async () => {
        setRoleplaySaveRetryDelays([100, 200, 300, 400]);
        rememberRoleplayRead(locator, evidence);
        const token = beginRoleplaySave(locator, { operationKey: 'through-restart' });
        const started = Date.now();
        const send = jest.fn(async body => {
            if (Date.now() - started < 800) {
                if (send.mock.calls.length % 2) throw new Error('connection reset');
                return response(503, { error: 'roleplay_recovery_required', code: 'ELOCKED' });
            }
            return ackNext(body);
        });
        await expect(sendRoleplaySave(token, payload(), send)).resolves.toMatchObject({ ok: true });
        await finishRoleplaySave(token);
        expect(Date.now() - started).toBeGreaterThanOrEqual(800);
        expect(send.mock.calls.length).toBeGreaterThan(3);
        expect(new Set(send.mock.calls.map(([body]) => body)).size).toBe(1);
        expect(keyOf(send.mock.calls[0][0])).toBe('through-restart');
        expect(rememberRoleplayRead(locator, evidence)).toBe(true);
    });

    test('a blocked chain unblocks when the server confirms the unconfirmed key', async () => {
        const { firstBody } = await blockedChain('landed-before-the-drop');
        const second = beginRoleplaySave(locator, { operationKey: 'after-confirmed' });
        const load = jest.fn();
        const send = jest.fn(async body => ackNext(body));
        await expect(sendRoleplaySave(second, payload(), send, load)).resolves.toMatchObject({ ok: true });
        await finishRoleplaySave(second);
        expect(send.mock.calls.map(([body]) => keyOf(body))).toEqual(['landed-before-the-drop', 'after-confirmed']);
        expect(send.mock.calls[0][0]).toBe(firstBody);
        expect(JSON.parse(send.mock.calls[1][0]).roleplay.source).toEqual({ ...source, revision: 2, rawHash: hashFor(2) });
        expect(load).not.toHaveBeenCalled();
        expect(getRoleplaySourceId(locator)).toBe(source.instanceId);
        expect(rememberRoleplayRead(locator, { account, source: { ...source, revision: 3, rawHash: hashFor(3) } })).toBe(true);
    });

    test('a queued successor waiting on the blocked save also recovers once', async () => {
        rememberRoleplayRead(locator, evidence);
        const first = beginRoleplaySave(locator, { operationKey: 'queued-unknown' });
        const second = beginRoleplaySave(locator, { operationKey: 'queued-second' });
        const third = beginRoleplaySave(locator, { operationKey: 'queued-third' });
        await expect(sendRoleplaySave(first, payload(), offline)).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN' });
        await finishRoleplaySave(first);
        const send = jest.fn(async body => ackNext(body));
        const waitingThird = sendRoleplaySave(third, payload(), send);
        await expect(sendRoleplaySave(second, payload(), send)).resolves.toMatchObject({ ok: true });
        await finishRoleplaySave(second);
        await expect(waitingThird).resolves.toMatchObject({ ok: true });
        await finishRoleplaySave(third);
        expect(send.mock.calls.map(([body]) => keyOf(body))).toEqual(['queued-unknown', 'queued-second', 'queued-third']);
        expect(JSON.parse(send.mock.calls[2][0]).roleplay.source.revision).toBe(3);
    });

    test('a refused key unblocks only when the server still holds the exact pre-failure version', async () => {
        await blockedChain('never-landed');
        const second = beginRoleplaySave(locator, { operationKey: 'after-refusal' });
        const load = jest.fn(async () => readResponse({ account, locator, source }));
        const send = jest.fn(async body => keyOf(body) === 'never-landed'
            ? response(409, { error: 'destructive', reason: 'shrink' })
            : ackNext(body));
        await expect(sendRoleplaySave(second, payload(), send, load)).resolves.toMatchObject({ ok: true });
        await finishRoleplaySave(second);
        expect(load).toHaveBeenCalledTimes(1);
        expect(JSON.parse(send.mock.calls[1][0]).roleplay.source).toEqual(source);
    });

    test('a server that moved to another version keeps the chain blocked instead of rebasing', async () => {
        await blockedChain('diverged');
        const moved = { ...source, revision: 4, rawHash: 'd'.repeat(64) };
        const load = jest.fn(async () => readResponse({ account, locator, source: moved }));
        const send = jest.fn(async () => response(400, { error: 'integrity', roleplay: { account, source: moved } }));
        for (const key of ['diverged-second', 'diverged-third']) {
            const token = beginRoleplaySave(locator, { operationKey: key });
            await expect(sendRoleplaySave(token, payload(), send, load)).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN' });
            await finishRoleplaySave(token);
        }
        expect(send.mock.calls.map(([body]) => keyOf(body))).toEqual(['diverged', 'diverged']);
        expect(load).toHaveBeenCalledTimes(2);
        expect(getRoleplaySourceId(locator)).toBeNull();
        expect(rememberRoleplayRead(locator, { account, source: moved })).toBe(false);
    });

    test('an unreachable server or an unverifiable reply keeps the chain blocked until a real acknowledgement', async () => {
        const { firstBody } = await blockedChain('unreachable');
        const load = jest.fn(async () => readResponse({ account, locator, source }));
        const replies = [
            offline,
            async () => response(503, { error: 'roleplay_recovery_required', code: 'ROLEPLAY_RECOVERY_REQUIRED' }),
            async body => acknowledged(body, { source: { ...source, revision: 50 } }),
        ];
        for (const [index, reply] of replies.entries()) {
            const token = beginRoleplaySave(locator, { operationKey: `still-blocked-${index}` });
            const send = jest.fn(reply);
            await expect(sendRoleplaySave(token, payload(), send, load)).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN' });
            await finishRoleplaySave(token);
            expect(send).toHaveBeenCalledTimes(1);
            expect(send.mock.calls[0][0]).toBe(firstBody);
        }
        expect(load).not.toHaveBeenCalled();
        const token = beginRoleplaySave(locator, { operationKey: 'finally-back' });
        const send = jest.fn(async body => ackNext(body));
        await expect(sendRoleplaySave(token, payload(), send, load)).resolves.toMatchObject({ ok: true });
        await finishRoleplaySave(token);
        expect(send.mock.calls.map(([body]) => keyOf(body))).toEqual(['unreachable', 'finally-back']);
        expect(JSON.parse(send.mock.calls[1][0]).roleplay.source.revision).toBe(2);
    });

    test('an unconfirmed save says whether the server was unreachable, answered with an error or is still being checked', async () => {
        const notJson = status => async () => ({ ok: false, status, json: async () => { throw new SyntaxError('Unexpected token <'); } });
        const cases = [
            [offline, 'unreachable'],
            [notJson(502), 'unreachable'],
            [async () => response(504, null), 'unreachable'],
            [async () => response(503, { error: 'roleplay_recovery_required', code: 'ELOCKED' }), 'server'],
            [async () => response(500, { error: 'boom' }), 'server'],
            [notJson(500), 'server'],
            [async body => acknowledged(body, { operationKey: 'someone-else' }), 'verifying'],
        ];
        for (const [index, [reply, reason]] of cases.entries()) {
            const target = { ...locator, chat: `Reason ${index}` };
            expect(rememberRoleplayRead(target, { account, source: { ...source, instanceId: `33333333-3333-4333-8333-00000000000${index}` } })).toBe(true);
            const token = beginRoleplaySave(target, { operationKey: `reason-${index}` });
            await expect(sendRoleplaySave(token, { ...payload(), file_name: target.chat }, jest.fn(reply))).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN', reason });
            await finishRoleplaySave(token);
        }
    });

    test('a blocked chain says whether the server was unreachable, answered with an error or is still being checked', async () => {
        await blockedChain('reason-blocked');
        const offlineAgain = beginRoleplaySave(locator, { operationKey: 'reason-offline' });
        await expect(sendRoleplaySave(offlineAgain, payload(), jest.fn(offline))).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN', reason: 'unreachable' });
        await finishRoleplaySave(offlineAgain);
        const busy = beginRoleplaySave(locator, { operationKey: 'reason-busy' });
        const send = jest.fn(async () => response(503, { error: 'roleplay_recovery_required', code: 'ELOCKED' }));
        await expect(sendRoleplaySave(busy, payload(), send)).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN', reason: 'server' });
        await finishRoleplaySave(busy);
        expect(send).toHaveBeenCalledTimes(1);
        const unverified = beginRoleplaySave(locator, { operationKey: 'reason-unverified' });
        await expect(sendRoleplaySave(unverified, payload(), jest.fn(async body => acknowledged(body, { operationKey: 'someone-else' }))))
            .rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN', reason: 'verifying' });
        await finishRoleplaySave(unverified);
    });

    test('a blocked chain whose saved copy changed elsewhere says so', async () => {
        await blockedChain('reason-changed');
        const moved = { ...source, revision: 9, rawHash: 'e'.repeat(64) };
        const load = jest.fn(async () => readResponse({ account, locator, source: moved }));
        const token = beginRoleplaySave(locator, { operationKey: 'reason-changed-second' });
        const send = jest.fn(async () => response(400, { error: 'integrity', roleplay: { account, source: moved } }));
        await expect(sendRoleplaySave(token, payload(), send, load)).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN', reason: 'changed' });
        await finishRoleplaySave(token);
        expect(load).toHaveBeenCalledTimes(1);
        const noReader = beginRoleplaySave(locator, { operationKey: 'reason-changed-no-reader' });
        await expect(sendRoleplaySave(noReader, payload(), send)).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN', reason: 'verifying' });
        await finishRoleplaySave(noReader);
    });

    test('a refused key with no way to read the server stays blocked', async () => {
        await blockedChain('no-reader');
        const token = beginRoleplaySave(locator, { operationKey: 'no-reader-second' });
        const send = jest.fn(async () => response(409, { error: 'destructive', reason: 'shrink' }));
        await expect(sendRoleplaySave(token, payload(), send)).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN' });
        await finishRoleplaySave(token);
        expect(send).toHaveBeenCalledTimes(1);
    });

    test('concurrent saves share one recovery check', async () => {
        await blockedChain('shared-check');
        const background = beginRoleplaySave(locator, { operationKey: 'background-check', evidence: { account, source: { ...source, revision: 2, rawHash: hashFor(2) } } });
        const editor = beginRoleplaySave(locator, { operationKey: 'editor-check' });
        const send = jest.fn(async body => ackNext(body));
        const backgroundSave = sendRoleplaySave(background, payload(), send);
        const editorSave = sendRoleplaySave(editor, payload(), send);
        await expect(backgroundSave).resolves.toMatchObject({ ok: true });
        await finishRoleplaySave(background);
        await expect(editorSave).resolves.toMatchObject({ ok: true });
        await finishRoleplaySave(editor);
        expect(send.mock.calls.filter(([body]) => keyOf(body) === 'shared-check')).toHaveLength(1);
        expect(send.mock.calls.map(([body]) => keyOf(body))).toEqual(['shared-check', 'background-check', 'editor-check']);
    });

    test('an account change during recovery is reported, not hidden as an unconfirmed save', async () => {
        await blockedChain('account-swap');
        const token = beginRoleplaySave(locator, { operationKey: 'account-swap-second' });
        const send = jest.fn(async () => response(409, { error: 'account_changed', code: 'ROLEPLAY_ACCOUNT_CHANGED' }));
        await expect(sendRoleplaySave(token, payload(), send)).rejects.toMatchObject({ code: 'ROLEPLAY_ACCOUNT_CHANGED' });
        await finishRoleplaySave(token);
    });

    test('a deliberate fresh open resets a settled blocked chain while default refresh reads still refuse', async () => {
        await blockedChain('reopen-after-block');
        const freshSource = { ...source, revision: 2, rawHash: hashFor(2) };
        const freshRead = { account, source: freshSource };

        // Background refreshes must still refuse while blocked so unsaved edits are never overwritten.
        expect(rememberRoleplayRead(locator, freshRead)).toBe(false);
        expect(getRoleplaySourceId(locator)).toBeNull();

        // A deliberate fresh open (after close/reopen) adopts the server head and discards stale unsettled attempts.
        expect(rememberRoleplayRead(locator, freshRead, { resetBlocked: true })).toBe(true);
        expect(getRoleplaySourceId(locator)).toBe(freshSource.instanceId);

        const next = beginRoleplaySave(locator, { operationKey: 'after-reopen' });
        const send = jest.fn(async body => ackNext(body));
        await expect(sendRoleplaySave(next, payload(), send)).resolves.toMatchObject({ ok: true });
        await finishRoleplaySave(next);
        expect(send).toHaveBeenCalledTimes(1);
        expect(keyOf(send.mock.calls[0][0])).toBe('after-reopen');
        expect(JSON.parse(send.mock.calls[0][0]).roleplay.source).toEqual(freshSource);
    });

    test('a fresh open still refuses while a save is actively in flight', async () => {
        rememberRoleplayRead(locator, evidence);
        let release;
        const token = beginRoleplaySave(locator, { operationKey: 'in-flight-reopen' });
        const save = sendRoleplaySave(token, payload(), () => new Promise(resolve => { release = resolve; }));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(rememberRoleplayRead(locator, evidence, { resetBlocked: true })).toBe(false);
        release(acknowledged(JSON.stringify({ roleplay: { account, operationKey: 'in-flight-reopen', source } })));
        await expect(save).resolves.toMatchObject({ ok: true });
        await finishRoleplaySave(token);
        expect(rememberRoleplayRead(locator, evidence, { resetBlocked: true })).toBe(true);
    });

    test('pauses save retries while the native app is backgrounded and confirms immediately on resume', async () => {
        rememberRoleplayRead(locator, evidence);
        setRoleplaySaveRetryDelays([0, 0]);
        const token = beginRoleplaySave(locator, { operationKey: 'bg-save' });
        let attempts = 0;
        const send = jest.fn(async body => {
            attempts++;
            if (attempts === 1) {
                setNativeAppState('stopped');
                throw new TypeError('Failed to fetch');
            }
            return ackNext(body);
        });
        try {
            const pending = sendRoleplaySave(token, payload(), send);
            await new Promise(resolve => setTimeout(resolve, 25));
            // Still paused off-screen: must not burn foreground retries or fail the save.
            expect(send).toHaveBeenCalledTimes(1);
            setNativeAppState('resumed');
            await expect(pending).resolves.toMatchObject({ ok: true });
            await finishRoleplaySave(token);
            expect(send).toHaveBeenCalledTimes(2);
            expect(getRoleplaySourceId(locator)).toBe(source.instanceId);

            // Follow-up save (second reply / swipe / regen) succeeds without blocking.
            const followUp = beginRoleplaySave(locator, { operationKey: 'bg-follow-up' });
            const nextSend = jest.fn(async body => ackNext(body));
            await expect(sendRoleplaySave(followUp, payload(), nextSend)).resolves.toMatchObject({ ok: true });
            await finishRoleplaySave(followUp);
            expect(JSON.parse(nextSend.mock.calls[0][0]).roleplay.source.revision).toBe(2);
        } finally {
            setNativeAppState('resumed');
        }
    });

    test('wakes a sleeping retry backoff early when the native app returns to the foreground', async () => {
        rememberRoleplayRead(locator, evidence);
        setRoleplaySaveRetryDelays([5000]);
        const token = beginRoleplaySave(locator, { operationKey: 'wake-backoff' });
        let attempts = 0;
        const send = jest.fn(async body => {
            attempts++;
            if (attempts === 1) throw new TypeError('Failed to fetch');
            return ackNext(body);
        });
        try {
            const started = Date.now();
            const pending = sendRoleplaySave(token, payload(), send);
            await new Promise(resolve => setTimeout(resolve, 20));
            expect(send).toHaveBeenCalledTimes(1);
            setNativeAppState('paused');
            await new Promise(resolve => setTimeout(resolve, 40));
            expect(send).toHaveBeenCalledTimes(1);
            setNativeAppState('resumed');
            await expect(pending).resolves.toMatchObject({ ok: true });
            await finishRoleplaySave(token);
            expect(Date.now() - started).toBeLessThan(1500);
        } finally {
            setNativeAppState('resumed');
        }
    });

    test('recovering an unconfirmed create save establishes the head for the follow-up save', async () => {
        const createdLocator = { group: false, avatar: 'Nova.png', chat: 'FreshChat' };
        const createdId = '44444444-4444-4444-8444-444444444444';
        const vacancy = { account, locator: createdLocator, vacancy: 0 };
        setRoleplaySaveRetryDelays([0]);

        const createToken = beginRoleplaySave(createdLocator, { operationKey: 'create-first', create: true });
        await expect(sendRoleplaySave(
            createToken,
            { avatar_url: createdLocator.avatar, file_name: createdLocator.chat, chat: [{ chat_metadata: {} }, { mes: 'hello' }] },
            async () => { throw new TypeError('Failed to fetch'); },
            async () => readResponse(vacancy),
        )).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN' });
        await finishRoleplaySave(createToken);

        const followUp = beginRoleplaySave(createdLocator, { operationKey: 'after-create-recovery' });
        const send = jest.fn(async body => {
            const request = JSON.parse(body);
            const rev = request.roleplay.source ? request.roleplay.source.revision + 1 : 1;
            return response(200, {
                ok: true,
                integrity: `i-${rev}`,
                roleplay: {
                    account: request.roleplay.account,
                    operationKey: request.roleplay.operationKey,
                    changed: true,
                    source: { instanceId: createdId, revision: rev, rawHash: hashFor(rev) },
                },
            });
        });
        await expect(sendRoleplaySave(
            followUp,
            { avatar_url: createdLocator.avatar, file_name: createdLocator.chat, chat: [{ chat_metadata: {} }, { mes: 'hello' }, { mes: 'second' }] },
            send,
            async () => readResponse(vacancy),
        )).resolves.toMatchObject({ ok: true });
        await finishRoleplaySave(followUp);
        expect(send.mock.calls.map(([body]) => keyOf(body))).toEqual(['create-first', 'after-create-recovery']);
        expect(JSON.parse(send.mock.calls[1][0]).roleplay.source.revision).toBe(1);
    });

    test('aborts a hung save request after the per-attempt timeout, retries with the same key, and never blocks reopen', async () => {
        const previousTimeout = setRoleplaySaveAttemptTimeoutMs(30);
        const previousDelays = setRoleplaySaveRetryDelays([0]);
        rememberRoleplayRead(locator, evidence);

        try {
            const first = beginRoleplaySave(locator, { operationKey: 'hung-timeout-retry' });
            const signals = [];
            let attempts = 0;
            const send = jest.fn((body, _stamp, _kind, signal) => {
                attempts++;
                signals.push(signal);
                if (attempts === 1) return new Promise(() => {});
                return Promise.resolve(acknowledged(body));
            });

            await expect(sendRoleplaySave(first, payload(), send)).resolves.toMatchObject({ ok: true });
            await finishRoleplaySave(first);
            expect(send).toHaveBeenCalledTimes(2);
            expect(signals[0]?.aborted).toBe(true);
            expect(keyOf(send.mock.calls[0][0])).toBe('hung-timeout-retry');
            expect(keyOf(send.mock.calls[1][0])).toBe('hung-timeout-retry');

            // Even if every attempt hangs, the chain settles cleanly so a fresh reopen can reset it.
            const stuck = beginRoleplaySave(locator, { operationKey: 'hung-all-attempts' });
            const hangSend = jest.fn(() => new Promise(() => {}));
            await expect(sendRoleplaySave(stuck, payload(), hangSend)).rejects.toMatchObject({
                code: 'ROLEPLAY_SAVE_UNCERTAIN',
                reason: 'unreachable',
            });
            await finishRoleplaySave(stuck);
            expect(hangSend).toHaveBeenCalledTimes(2);

            const reloaded = { ...source, revision: 2, rawHash: 'e'.repeat(64) };
            expect(rememberRoleplayRead(locator, { account, source: reloaded })).toBe(false);
            expect(rememberRoleplayRead(locator, { account, source: reloaded }, { resetBlocked: true })).toBe(true);
        } finally {
            setRoleplaySaveAttemptTimeoutMs(previousTimeout);
            setRoleplaySaveRetryDelays(previousDelays);
        }
    });

    test('aborts a hung save socket when returning from background without burning a foreground retry attempt', async () => {
        const previousTimeout = setRoleplaySaveAttemptTimeoutMs(5000);
        const previousDelays = setRoleplaySaveRetryDelays([]);
        rememberRoleplayRead(locator, evidence);

        try {
            const first = beginRoleplaySave(locator, { operationKey: 'hung-across-stop-resume' });
            const signals = [];
            let attempts = 0;
            const send = jest.fn((body, _stamp, _kind, signal) => {
                attempts++;
                signals.push(signal);
                if (attempts === 1) return new Promise(() => {});
                return Promise.resolve(acknowledged(body));
            });

            const pending = sendRoleplaySave(first, payload(), send);
            await new Promise(resolve => setTimeout(resolve, 15));
            expect(send).toHaveBeenCalledTimes(1);
            expect(signals[0]?.aborted).toBe(false);

            setNativeAppState('stopped');
            await new Promise(resolve => setTimeout(resolve, 15));
            setNativeAppState('resumed');

            await expect(pending).resolves.toMatchObject({ ok: true });
            await finishRoleplaySave(first);
            expect(signals[0]?.aborted).toBe(true);
            expect(send).toHaveBeenCalledTimes(2);
            expect(keyOf(send.mock.calls[0][0])).toBe('hung-across-stop-resume');
            expect(keyOf(send.mock.calls[1][0])).toBe('hung-across-stop-resume');
        } finally {
            setRoleplaySaveAttemptTimeoutMs(previousTimeout);
            setRoleplaySaveRetryDelays(previousDelays);
            setNativeAppState('resumed');
        }
    });

    test('treats non-JSON 4xx responses (except 408 and 429) as definitive refusals without locking the chat', async () => {
        rememberRoleplayRead(locator, evidence);
        const htmlRefusal = status => ({ ok: false, status, json: async () => { throw new SyntaxError('Unexpected token <'); } });

        for (const status of [401, 403, 404, 413]) {
            const token = beginRoleplaySave(locator, { operationKey: `html-${status}` });
            const send = jest.fn(async () => htmlRefusal(status));
            await expect(sendRoleplaySave(token, payload(), send)).resolves.toEqual({ ok: false, status, data: null });
            await finishRoleplaySave(token);
            expect(send).toHaveBeenCalledTimes(1);
        }

        // Chat remains unblocked so a normal follow-up save still succeeds immediately.
        const next = beginRoleplaySave(locator, { operationKey: 'after-html-4xx' });
        const sendNext = jest.fn(async body => acknowledged(body));
        await expect(sendRoleplaySave(next, payload(), sendNext)).resolves.toMatchObject({ ok: true });
        await finishRoleplaySave(next);
        expect(sendNext).toHaveBeenCalledTimes(1);

        // 408 and 429 stay retriable even without JSON error bodies.
        for (const status of [408, 429]) {
            rememberRoleplayRead(locator, { account, source: { ...source, revision: status, rawHash: `${status}`.padEnd(64, 'a') } });
            const token = beginRoleplaySave(locator, { operationKey: `retriable-${status}` });
            let calls = 0;
            const send = jest.fn(async body => {
                calls++;
                return calls === 1 ? htmlRefusal(status) : acknowledged(body);
            });
            await expect(sendRoleplaySave(token, payload(), send)).resolves.toMatchObject({ ok: true });
            await finishRoleplaySave(token);
            expect(send).toHaveBeenCalledTimes(2);
        }
    });

    test('sendRoleplayLifecycle waits for resume while backgrounded before retrying and forwards signal', async () => {
        setNativeAppState('stopped');
        try {
            const seenSignals = [];
            const send = jest.fn(async (_body, signal) => {
                seenSignals.push(signal);
                return response(200, { ok: true });
            });
            const pending = sendRoleplayLifecycle('/api/chats/rename', { file: 'x' }, 'lifecycle-pause', send);
            await new Promise(resolve => setTimeout(resolve, 25));
            expect(send).not.toHaveBeenCalled();

            setNativeAppState('resumed');
            await expect(pending).resolves.toMatchObject({ ok: true });
            expect(send).toHaveBeenCalledTimes(1);
            expect(seenSignals[0]).toBeInstanceOf(AbortSignal);
            expect(seenSignals[0].aborted).toBe(false);
        } finally {
            setNativeAppState('resumed');
        }
    });

    test('create-save vacancy read waits for foreground and retries cleanly across stopped to resumed', async () => {
        setRoleplaySaveRetryDelays([0]);
        const newLocator = { group: false, avatar: 'alice.png', chat: 'created-across-pause' };
        let loadCalls = 0;
        let firstSignal = null;
        const load = jest.fn((_loc, _stamp, signal) => {
            loadCalls++;
            if (loadCalls === 1) {
                firstSignal = signal;
                return new Promise(() => {});
            }
            return Promise.resolve(readResponse({ account, locator: newLocator, vacancy: 0 }));
        });
        const send = jest.fn(async body => acknowledged(body, { locator: newLocator }));

        const token = beginRoleplaySave(newLocator, { operationKey: 'create-pause-resume', create: true });
        try {
            const pending = sendRoleplaySave(token, { file_name: newLocator.chat, avatar_url: newLocator.avatar, chat: [{}] }, send, load);
            await new Promise(resolve => setTimeout(resolve, 15));
            expect(load).toHaveBeenCalledTimes(1);
            expect(firstSignal?.aborted).toBe(false);

            setNativeAppState('stopped');
            setNativeAppState('resumed');

            await expect(pending).resolves.toMatchObject({ ok: true });
            expect(firstSignal?.aborted).toBe(true);
            expect(load).toHaveBeenCalledTimes(2);
            expect(send).toHaveBeenCalledTimes(1);
        } finally {
            setNativeAppState('resumed');
            await finishRoleplaySave(token);
        }

        // Also wait for foreground when a create-save begins while already stopped.
        const secondLocator = { group: false, avatar: 'alice.png', chat: 'created-while-stopped' };
        const bgLoad = jest.fn(async () => readResponse({ account, locator: secondLocator, vacancy: 0 }));
        const bgSend = jest.fn(async body => acknowledged(body, { locator: secondLocator }));
        setNativeAppState('stopped');
        const bgToken = beginRoleplaySave(secondLocator, { operationKey: 'create-while-stopped', create: true });
        try {
            const pending = sendRoleplaySave(bgToken, { file_name: secondLocator.chat, avatar_url: secondLocator.avatar, chat: [{}] }, bgSend, bgLoad);
            await new Promise(resolve => setTimeout(resolve, 25));
            expect(bgLoad).not.toHaveBeenCalled();

            setNativeAppState('resumed');
            await expect(pending).resolves.toMatchObject({ ok: true });
            expect(bgLoad).toHaveBeenCalledTimes(1);
            expect(bgSend).toHaveBeenCalledTimes(1);
        } finally {
            setNativeAppState('resumed');
            await finishRoleplaySave(bgToken);
        }
    });

    test('recovery read (serverStillHolds) retries across stopped to resumed and reports unreachable on timeout', async () => {
        setRoleplaySaveRetryDelays([0]);
        rememberRoleplayRead(locator, { account, source });

        const first = beginRoleplaySave(locator, { operationKey: 'recover-read-first' });
        await expect(sendRoleplaySave(first, payload(), jest.fn(async () => response(503, { error: 'roleplay_recovery_required' }))))
            .rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN' });
        await finishRoleplaySave(first);

        let loadCalls = 0;
        let firstLoadSignal = null;
        const load = jest.fn((_loc, _stamp, signal) => {
            loadCalls++;
            if (loadCalls === 1) {
                firstLoadSignal = signal;
                return new Promise(() => {});
            }
            return Promise.resolve(readResponse({ account, locator, source }));
        });
        let sendCalls = 0;
        const send = jest.fn(async body => {
            sendCalls++;
            if (sendCalls === 1) return response(409, { error: 'destructive' });
            return acknowledged(body);
        });

        const second = beginRoleplaySave(locator, { operationKey: 'recover-read-second' });
        try {
            const pending = sendRoleplaySave(second, payload(), send, load);
            await new Promise(resolve => setTimeout(resolve, 15));
            expect(load).toHaveBeenCalledTimes(1);
            expect(firstLoadSignal?.aborted).toBe(false);

            setNativeAppState('stopped');
            setNativeAppState('resumed');

            await expect(pending).resolves.toMatchObject({ ok: true });
            expect(firstLoadSignal?.aborted).toBe(true);
            expect(load).toHaveBeenCalledTimes(2);
        } finally {
            setNativeAppState('resumed');
            await finishRoleplaySave(second);
        }

        // A timeout during serverStillHolds reports unreachable rather than verifying.
        const third = beginRoleplaySave(locator, { operationKey: 'recover-read-timeout-first' });
        await expect(sendRoleplaySave(third, payload(), jest.fn(async () => response(503, { error: 'roleplay_recovery_required' }))))
            .rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN' });
        await finishRoleplaySave(third);

        const prevTimeout = setRoleplaySaveAttemptTimeoutMs(25);
        const fourth = beginRoleplaySave(locator, { operationKey: 'recover-read-timeout-second' });
        try {
            await expect(sendRoleplaySave(
                fourth,
                payload(),
                jest.fn(async () => response(409, { error: 'destructive' })),
                jest.fn(() => new Promise(() => {})),
            )).rejects.toMatchObject({ code: 'ROLEPLAY_SAVE_UNCERTAIN', reason: 'unreachable' });
        } finally {
            setRoleplaySaveAttemptTimeoutMs(prevTimeout);
            await finishRoleplaySave(fourth);
        }
    });

    test('paused lifecycle state leaves an in-flight save attempt undisturbed', async () => {
        setRoleplaySaveRetryDelays([0]);
        rememberRoleplayRead(locator, { account, source });
        let finishSend;
        let seenSignal = null;
        const send = jest.fn((body, _stamp, _kind, signal) => {
            seenSignal = signal;
            return new Promise(resolve => {
                finishSend = () => resolve(acknowledged(body));
            });
        });

        const token = beginRoleplaySave(locator, { operationKey: 'paused-inflight' });
        try {
            const pending = sendRoleplaySave(token, payload(), send);
            await new Promise(resolve => setTimeout(resolve, 15));
            expect(send).toHaveBeenCalledTimes(1);
            expect(seenSignal?.aborted).toBe(false);

            setNativeAppState('paused');
            await new Promise(resolve => setTimeout(resolve, 25));
            expect(seenSignal?.aborted).toBe(false);
            expect(send).toHaveBeenCalledTimes(1);

            finishSend();
            await expect(pending).resolves.toMatchObject({ ok: true });
            expect(send).toHaveBeenCalledTimes(1);
        } finally {
            setNativeAppState('resumed');
            await finishRoleplaySave(token);
        }
    });
});
