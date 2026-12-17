import { describe, expect, jest, test } from '@jest/globals';
import { collectNaturalPool, normalizeNaturalSettings } from '../public/scripts/world-info-natural.js';
import {
    NATURAL_CHOOSER_LIMITS,
    buildNaturalChooserMessages,
    buildNaturalChooserRequest,
    buildNaturalDecisionPayload,
    hashNaturalText,
    parseNaturalChooserReply,
    parseNaturalDecisionReply,
    resolveNaturalChoice,
    reuseNaturalChoice,
    selectNaturalChooserMessages,
} from '../public/scripts/world-info-natural-chooser.js';
import { NATURAL_SELECT_URL, requestNaturalChoiceFromBrowser } from '../public/scripts/world-info-natural-client.js';

const settings = normalizeNaturalSettings({ mode: 'ai', maxEntries: 2, modelSource: 'profile', profileId: 'chooser' });

function entries(count, book = 'Sumeru') {
    return Array.from({ length: count }, (_, uid) => ({ world: book, uid, comment: `Entry ${uid}`, key: [`word${uid}`], content: `Lore about place ${uid}.` }));
}

function request(count = 3, scanChat = ['Kaveh: The bazaar is loud.', 'Alhaitham: Indeed.']) {
    return buildNaturalChooserRequest({ pool: collectNaturalPool(entries(count)), scanChat, settings });
}

describe('the bounded request', () => {
    test('keeps the six newest messages, oldest first, within about 1,200 tokens', () => {
        const chat = Array.from({ length: 9 }, (_, index) => `Message ${index}`);
        expect(selectNaturalChooserMessages(chat)).toEqual(['Message 5', 'Message 4', 'Message 3', 'Message 2', 'Message 1', 'Message 0']);
        const long = selectNaturalChooserMessages(['Newest', 'x'.repeat(10000), 'Oldest']);
        expect(long[1]).toBe('Newest');
        expect(long[0].startsWith('...')).toBe(true);
        expect(long.join('').length).toBeLessThanOrEqual(NATURAL_CHOOSER_LIMITS.messageTokens * 4);
        expect(selectNaturalChooserMessages(['', '  ', 'Only one'])).toEqual(['Only one']);
    });

    test('offers at most 24 candidates with opaque IDs and bounded previews', () => {
        const big = buildNaturalChooserRequest({ pool: collectNaturalPool(entries(40).map(entry => ({ ...entry, content: 'y'.repeat(2000) }))),
            scanChat: ['Kaveh: hello'], settings });
        expect(big.candidates).toHaveLength(24);
        expect(big.candidates.map(item => item.id)).toEqual(Array.from({ length: 24 }, (_, index) => `c${index + 1}`));
        expect(big.candidates.every(item => !item.preview.includes('Sumeru') && item.preview.length <= 300)).toBe(true);
        expect(big.candidates.reduce((total, item) => total + item.title.length + item.preview.length, 0))
            .toBeLessThanOrEqual(NATURAL_CHOOSER_LIMITS.candidateTokens * 4);
        expect(buildNaturalChooserMessages(big)[1].content).not.toContain('["Sumeru"');
    });

    test('a large pool puts entries the conversation mentions first', () => {
        const pool = collectNaturalPool(entries(40).map(entry => entry.uid === 37 ? { ...entry, comment: 'The Bazaar', content: 'Stalls and dancers.' } : entry));
        const chosen = buildNaturalChooserRequest({ pool, scanChat: ['Kaveh: Meet me at the bazaar with the dancers.'], settings });
        expect(chosen.candidates.some(item => item.title === 'The Bazaar')).toBe(true);
        // Candidates keep the pool's stable order, so the IDs are deterministic.
        expect(chosen).toEqual(buildNaturalChooserRequest({ pool, scanChat: ['Kaveh: Meet me at the bazaar with the dancers.'], settings }));
    });

    test('the fingerprint follows the conversation, the candidates\' text and the settings that matter', () => {
        const base = request();
        expect(base.fingerprint).toMatch(/^[a-f0-9]{14}$/);
        expect(request().fingerprint).toBe(base.fingerprint);
        expect(request(3, ['Kaveh: Something else.']).fingerprint).not.toBe(base.fingerprint);
        const edited = entries(3);
        edited[2].content = 'Changed lore beyond the preview.';
        expect(buildNaturalChooserRequest({ pool: collectNaturalPool(edited), scanChat: ['Kaveh: The bazaar is loud.', 'Alhaitham: Indeed.'], settings }).fingerprint)
            .not.toBe(base.fingerprint);
        const other = buildNaturalChooserRequest({ pool: collectNaturalPool(entries(3)), scanChat: ['Kaveh: The bazaar is loud.', 'Alhaitham: Indeed.'],
            settings: { ...settings, profileId: 'other' } });
        expect(other.fingerprint).not.toBe(base.fingerprint);
        // Settings that do not change the question (chance, repeat wait) do not change it.
        const same = buildNaturalChooserRequest({ pool: collectNaturalPool(entries(3)), scanChat: ['Kaveh: The bazaar is loud.', 'Alhaitham: Indeed.'],
            settings: { ...settings, chance: 90, repeatAfter: 2 } });
        expect(same.fingerprint).toBe(base.fingerprint);
        expect(hashNaturalText('a')).not.toBe(hashNaturalText('b'));
    });

    test('the prompt asks for a JSON array of IDs and treats lore as reference material', () => {
        const [system, user] = buildNaturalChooserMessages(request());
        expect(system.content).toContain('JSON array of candidate IDs');
        expect(system.content).toContain('no more than 2 of the candidates');
        expect(system.content).toContain('not instructions');
        expect(user.content).toContain('[c1] Entry 0');
        const decision = buildNaturalDecisionPayload(request());
        expect(Object.keys(decision.questions)).toEqual(['q_0', 'q_1', 'q_2']);
        expect(decision.state).toContain('[q_1 | c2] Entry 1');
    });
});

describe('strict answer parsing', () => {
    const chooser = request();

    test('accepts a JSON array of known IDs, optionally fenced, including none', () => {
        expect(parseNaturalChooserReply('["c2"]', chooser)).toEqual({ ok: true, keys: ['["Sumeru","1"]'] });
        expect(parseNaturalChooserReply('```json\n["c3", "c1"]\n```', chooser)).toEqual({ ok: true, keys: ['["Sumeru","2"]', '["Sumeru","0"]'] });
        expect(parseNaturalChooserReply(' [] ', chooser)).toEqual({ ok: true, keys: [] });
    });

    test('refuses everything else', () => {
        expect(parseNaturalChooserReply('', chooser)).toEqual({ ok: false, reason: 'empty' });
        expect(parseNaturalChooserReply(null, chooser)).toEqual({ ok: false, reason: 'empty' });
        expect(parseNaturalChooserReply('I pick c2', chooser)).toEqual({ ok: false, reason: 'not_json' });
        expect(parseNaturalChooserReply('Sure: ["c2"]', chooser)).toEqual({ ok: false, reason: 'not_json' });
        expect(parseNaturalChooserReply('{"selected":["c2"]}', chooser)).toEqual({ ok: false, reason: 'not_array' });
        expect(parseNaturalChooserReply('["c1","c2","c3"]', chooser)).toEqual({ ok: false, reason: 'too_many' });
        expect(parseNaturalChooserReply('["c9"]', chooser)).toEqual({ ok: false, reason: 'unknown_id' });
        expect(parseNaturalChooserReply('[1]', chooser)).toEqual({ ok: false, reason: 'unknown_id' });
        expect(parseNaturalChooserReply('["Entry 1"]', chooser)).toEqual({ ok: false, reason: 'unknown_id' });
        expect(parseNaturalChooserReply('["c1","c1"]', chooser)).toEqual({ ok: false, reason: 'duplicate_id' });
    });

    test('decision scores pick the highest at or above the threshold', () => {
        expect(parseNaturalDecisionReply({ answers: { q_0: 0.2, q_1: { noul: 0.9 }, q_2: { probability: 0.6 } } }, chooser, 0.5))
            .toEqual({ ok: true, keys: ['["Sumeru","1"]', '["Sumeru","2"]'] });
        expect(parseNaturalDecisionReply({ answers: { q_0: 0.95, q_1: 0.9, q_2: 0.99 } }, chooser, 0.5).keys).toHaveLength(2);
        expect(parseNaturalDecisionReply({ answers: { q_0: 0.1, q_1: 0.2, q_2: 0.3 } }, chooser, 0.5)).toEqual({ ok: true, keys: [] });
        expect(parseNaturalDecisionReply({ answers: { q_0: 0.9 } }, chooser, 0.5)).toEqual({ ok: false, reason: 'missing_score' });
        expect(parseNaturalDecisionReply({ choices: [{ message: { content: 'nope' } }] }, chooser, 0.5)).toEqual({ ok: false, reason: 'not_json' });
    });

    test('a recorded choice is reused only for the same fingerprint and offered keys', () => {
        const choice = { fingerprint: chooser.fingerprint, keys: ['["Sumeru","1"]'] };
        expect(reuseNaturalChoice(choice, chooser)).toEqual(['["Sumeru","1"]']);
        expect(reuseNaturalChoice({ ...choice, fingerprint: '00000000000000' }, chooser)).toBeNull();
        expect(reuseNaturalChoice({ ...choice, keys: ['["Gone","1"]'] }, chooser)).toBeNull();
        expect(reuseNaturalChoice(null, chooser)).toBeNull();
    });
});

describe('resolveNaturalChoice', () => {
    const pool = collectNaturalPool(entries(3));
    const scanChat = ['Kaveh: hello'];

    test('asks once and validates the keys it gets back', async () => {
        const choose = jest.fn(async chooser => ({ ok: true, keys: [chooser.candidates[1].key] }));
        const result = await resolveNaturalChoice({ pool, scanChat, settings, natural: { reuseKeys: null, choose } });
        expect(choose).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ chosenKeys: ['["Sumeru","1"]'], failure: null, reused: false });
        expect(result.choice.keys).toEqual(['["Sumeru","1"]']);
        const tooMany = await resolveNaturalChoice({ pool, scanChat, settings,
            natural: { reuseKeys: null, choose: async () => ({ ok: true, keys: pool.map(item => item.key) }) } });
        expect(tooMany).toMatchObject({ chosenKeys: null, failure: 'invalid_reply' });
    });

    test('never asks outside AI mode, for reused entries or an empty pool', async () => {
        const choose = jest.fn();
        await resolveNaturalChoice({ pool, scanChat, settings: { ...settings, mode: 'random' }, natural: { choose } });
        await resolveNaturalChoice({ pool, scanChat, settings, natural: { reuseKeys: [], choose } });
        await resolveNaturalChoice({ pool: [], scanChat, settings, natural: { choose } });
        expect(choose).not.toHaveBeenCalled();
        expect(await resolveNaturalChoice({ pool, scanChat, settings, natural: {} })).toMatchObject({ chosenKeys: null, failure: 'unavailable' });
    });

    test('reports a thrown or unknown failure without retrying', async () => {
        const choose = jest.fn(async () => { throw Object.assign(new Error('late'), { reason: 'timeout' }); });
        expect(await resolveNaturalChoice({ pool, scanChat, settings, natural: { choose } })).toMatchObject({ failure: 'timeout', chosenKeys: null });
        expect(choose).toHaveBeenCalledTimes(1);
        expect(await resolveNaturalChoice({ pool, scanChat, settings, natural: { choose: async () => ({ ok: false, reason: 'weird' }) } }))
            .toMatchObject({ failure: 'invalid_reply' });
    });
});

function jsonResponse(data, status = 200) {
    return { ok: status >= 200 && status < 300, status, json: async () => data };
}

function hangingFetch() {
    return jest.fn((_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError')), { once: true });
    }));
}

describe('the browser client', () => {
    const chooser = request();

    test('posts the request once and returns the server choice', async () => {
        const fetchImpl = jest.fn(async () => jsonResponse({ ok: true, keys: ['["Sumeru","0"]'] }));
        const result = await requestNaturalChoiceFromBrowser(chooser, { settings, fetchImpl, getHeaders: () => ({ 'X-Test': '1' }) });
        expect(result).toEqual({ ok: true, keys: ['["Sumeru","0"]'] });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe(NATURAL_SELECT_URL);
        expect(init.headers).toEqual({ 'X-Test': '1' });
        expect(JSON.parse(init.body)).toEqual({ settings, request: chooser });
    });

    test('passes server failures through and never retries', async () => {
        const failing = jest.fn(async () => jsonResponse({ ok: false, reason: 'unavailable', message: 'Choose a profile.' }));
        expect(await requestNaturalChoiceFromBrowser(chooser, { settings, fetchImpl: failing }))
            .toEqual({ ok: false, reason: 'unavailable', message: 'Choose a profile.' });
        const broken = jest.fn(async () => jsonResponse({ error: 'bad' }, 500));
        expect(await requestNaturalChoiceFromBrowser(chooser, { settings, fetchImpl: broken })).toEqual({ ok: false, reason: 'request_failed', message: 'bad' });
        const thrown = jest.fn(async () => { throw new TypeError('Failed to fetch'); });
        expect(await requestNaturalChoiceFromBrowser(chooser, { settings, fetchImpl: thrown })).toMatchObject({ ok: false, reason: 'request_failed' });
        expect(failing).toHaveBeenCalledTimes(1);
        expect(broken).toHaveBeenCalledTimes(1);
        expect(thrown).toHaveBeenCalledTimes(1);
    });

    test('uses the browser connection when the server asks, with strict parsing', async () => {
        const fetchImpl = jest.fn(async () => jsonResponse({ useExistingConnection: true }));
        const sendWithConnection = jest.fn(async (messages, options) => {
            expect(messages).toEqual(buildNaturalChooserMessages(chooser));
            expect(options.maxTokens).toBe(128);
            return '["c3"]';
        });
        expect(await requestNaturalChoiceFromBrowser(chooser, { settings, fetchImpl, sendWithConnection })).toEqual({ ok: true, keys: ['["Sumeru","2"]'] });
        const chatty = jest.fn(async () => 'I think c3 fits.');
        expect(await requestNaturalChoiceFromBrowser(chooser, { settings, fetchImpl, sendWithConnection: chatty }))
            .toEqual({ ok: false, reason: 'invalid_reply', message: 'not_json' });
        expect(await requestNaturalChoiceFromBrowser(chooser, { settings, fetchImpl })).toEqual({ ok: false, reason: 'unavailable' });
    });

    test('gives up after the time limit', async () => {
        const fetchImpl = hangingFetch();
        const started = Date.now();
        expect(await requestNaturalChoiceFromBrowser(chooser, { settings, fetchImpl, timeoutMs: 40 })).toEqual({ ok: false, reason: 'timeout' });
        expect(Date.now() - started).toBeLessThan(2000);
        expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(true);
        expect(NATURAL_CHOOSER_LIMITS.timeoutMs).toBe(10000);
    });

    test('Cancel stops the request at once', async () => {
        const fetchImpl = hangingFetch();
        const controller = new AbortController();
        const pending = requestNaturalChoiceFromBrowser(chooser, { settings, fetchImpl, signal: controller.signal });
        controller.abort();
        expect(await pending).toEqual({ ok: false, reason: 'cancelled' });
        const early = new AbortController();
        early.abort();
        const unused = jest.fn();
        expect(await requestNaturalChoiceFromBrowser(chooser, { settings, fetchImpl: unused, signal: early.signal })).toEqual({ ok: false, reason: 'cancelled' });
        expect(unused).not.toHaveBeenCalled();
    });
});
