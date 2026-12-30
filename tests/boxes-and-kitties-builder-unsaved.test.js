/* global globalThis */
import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { MiniEvent, installMiniDom, settle, waitFor } from './boxes-and-kitties-mini-dom.js';
import { makeAccount } from './boxes-and-kitties-store-fixture.js';
import { createBuild, getBuild, putBuild } from '../src/boxes-and-kitties/builder/commands.js';

// What the Maker's bar and cards do while typed words are not saved yet. The builds here are real ones on a
// disk of their own, saved, locked and refused by the server's own commands.

const RealEventTarget = globalThis.EventTarget;
const cleanups = [];
let builder;
let dom;
let views = [];

beforeAll(async () => {
    dom = installMiniDom();
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    builder = await import('../public/scripts/boxes-and-kitties/builder/index.js');
});

afterEach(async () => {
    for (const view of views) view.bkBuilder.close();
    views = [];
    dom.document.body.replaceChildren();
    await settle();
    for (const cleanup of cleanups.splice(0)) cleanup();
});

/** What a request or an answer still is after its way over the network. */
const sent = value => JSON.parse(JSON.stringify(value));

/** The screen of one build, with the real save behind it. `gate` can hold or refuse a request before the server sees it. */
async function open(kind, { job = { job: null, generations: [] }, scenarioId = null } = {}) {
    const { root } = makeAccount({ after: cleanup => cleanups.push(cleanup) }, 'neconyan-bk-unsaved-');
    const { id } = (await createBuild(root, scenarioId ? { kind, scenarioId, sealed: false } : { kind, title: 'The Salt Road' })).body.build;
    if (!scenarioId) await putBuild(root, id, { revision: 1, parts: { premise: { value: { title: 'The Salt Road', pitch: 'Smugglers on a frozen coast.' } } } });
    const server = { id, requests: [], refusals: [], gate: async () => {}, stored: () => sent(getBuild(root, id).build) };
    server.elsewhere = change => putBuild(root, id, { revision: server.stored().revision, ...change });
    const put = async body => {
        server.requests.push(['PUT', body]);
        await server.gate(body);
        try {
            return sent(await putBuild(root, id, sent(body)));
        } catch (error) {
            server.refusals.push(error.code);
            throw error;
        }
    };
    const call = async (method, path, body) => {
        if (method === 'PUT' && path === `/builds/${id}`) return put(body);
        if (method === 'GET' && path.endsWith('/job')) return job;
        if (path.endsWith('/estimate')) return { plan: { requests: 1, thinking: 0 } };
        server.requests.push([method, path]);
        return {};
    };
    const target = new RealEventTarget();
    globalThis.addEventListener = target.addEventListener.bind(target);
    globalThis.removeEventListener = target.removeEventListener.bind(target);
    const view = await builder.openBuilder({
        api: { call, castSelection: async () => ({ items: [] }) },
        builderApi: {
            read: async () => sent(getBuild(root, id)),
            save: async (_id, body) => put(body),
            saveVersion: async () => ({ version: { n: 1, name: 'v1' } }),
            castSelection: async () => ({ items: [] }),
            keepalive: () => true,
        },
        target: { id },
        storage: null,
        loadStyles: () => null,
        gms: { house: [], custom: [] },
        genres: [],
        rules: {},
        lorebooks: { books: [] },
        settings: () => null,
        onClose() {},
    });
    views.push(view);
    dom.mount(view);
    await settle();
    return { server, view, state: view.bkBuilder.state, alert: () => view.querySelector('.bk-bld-job-alert').textContent };
}

async function openPremise(view) {
    view.querySelector('[data-bk-bld-tab=\'premise\'][role=\'tab\']').click();
    await waitFor(() => view.querySelector('[data-bk-bld-card=\'premise\'] .bk-bld-lock'));
    const card = view.querySelector('[data-bk-bld-card=\'premise\']');
    const field = () => view.querySelector('[data-bk-bld-field=\'premise.title\']');
    if (!field()) card.querySelector('.bk-bld-open').click();
    await waitFor(field);
    return { field, lock: card.querySelector('.bk-bld-lock') };
}

function type(field, words) {
    field.value = words;
    field.dispatchEvent(new MiniEvent('input'));
}

/** Holds the requests `when` picks until they are let through. */
function hold(server, when) {
    let release;
    let reached;
    const wait = new Promise(resolve => { release = resolve; });
    const arrived = new Promise(resolve => { reached = resolve; });
    server.gate = async body => {
        if (!when(body)) return;
        reached();
        await wait;
    };
    return { arrived, release };
}

/** Waits by the clock, for the save that follows typing after a moment. */
async function later(check, what) {
    for (const end = Date.now() + 3000; !check();) {
        if (Date.now() > end) throw new Error(`never happened: ${what}`);
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

const refuse = () => { throw Object.assign(new Error('The server had a problem.'), { status: 500 }); };
const locks = body => body.parts?.premise?.locked === true;

for (const kind of ['campaign', 'kamige']) {
    describe(`Words a ${kind} has not saved yet`, () => {
        test('typed while their part was being locked, they are saved once it is unlocked', async () => {
            const { server, view, state } = await open(kind);
            const { field, lock } = await openPremise(view);
            const locking = hold(server, locks);
            lock.click();
            await locking.arrived;
            type(field(), 'The Salt Road Again');
            locking.release();
            await waitFor(() => lock.getAttribute('aria-pressed') === 'true');
            await later(() => state.status === 'error', 'the typed words are refused');
            expect(server.refusals).toEqual(['part_locked']);
            expect(server.stored().parts.premise).toMatchObject({ locked: true, value: { title: 'The Salt Road' } });
            expect(field().value).toBe('The Salt Road Again');

            lock.click();
            await later(() => lock.getAttribute('aria-pressed') === 'false', 'the part is unlocked');
            await later(() => state.status === 'saved', 'the typed words are saved');
            expect(field().value).toBe('The Salt Road Again');
            expect(field().disabled).toBe(false);
            expect(server.stored().parts.premise).toMatchObject({ locked: false, value: { title: 'The Salt Road Again', pitch: 'Smugglers on a frozen coast.' } });
            expect(view.querySelector('.bk-bld-job-alert').textContent).toBe('');
        });

        test('unlocking stays put when another device changed the build', async () => {
            const { server, view, state } = await open(kind);
            const { field, lock } = await openPremise(view);
            lock.click();
            await waitFor(() => lock.getAttribute('aria-pressed') === 'true');
            await server.elsewhere({ title: 'From the other device' });
            state.editTitle('Another title');
            await state.flush();
            expect(state.conflict).toBe(true);
            expect(server.refusals).toEqual(['build_changed']);
            const before = server.requests.length;
            lock.click();
            await settle();
            expect(server.requests).toHaveLength(before);
            expect(lock.getAttribute('aria-pressed')).toBe('true');
            expect(view.querySelector('.bk-bld-reload').hidden).toBe(false);
            expect(field()).toBeTruthy();
        });

        test('hold back a lock, which goes through when it is pressed again', async () => {
            const { server, view, state, alert } = await open(kind);
            const { field, lock } = await openPremise(view);
            server.gate = refuse;
            type(field(), 'The Salt Road Again');
            lock.click();
            await waitFor(alert);
            expect(alert()).toBe('Your last changes are not saved yet, so that change did not go through. Try again in a moment.');
            expect(server.requests.some(([, body]) => locks(body))).toBe(false);
            expect(lock.getAttribute('aria-pressed')).toBe('false');
            expect(field().value).toBe('The Salt Road Again');

            server.gate = async () => {};
            lock.click();
            await waitFor(() => lock.getAttribute('aria-pressed') === 'true');
            expect(state.dirty).toBe(false);
            expect(alert()).toBe('');
            expect(server.stored().parts.premise).toMatchObject({ locked: true, value: { title: 'The Salt Road Again' } });
        });

        test('hold back Carry on, which goes on when it is pressed again', async () => {
            const stopped = { operationId: 'op-1', jobId: 'job-1', status: 'cancelled', retryable: true, run: { action: 'write' }, result: {} };
            const { server, view, state, alert } = await open(kind, { job: { job: null, generations: [stopped] } });
            const primary = view.querySelector('.bk-bld-primary');
            await waitFor(() => primary.textContent === 'Carry on');
            server.gate = refuse;
            state.editTitle('The Salt Road Again');
            primary.click();
            await waitFor(alert);
            expect(alert()).toBe('Your last changes are not saved yet, so the model did not start. Try again in a moment.');
            expect(server.requests.filter(([method]) => method === 'POST')).toEqual([]);
            expect(primary.textContent).toBe('Carry on');
            expect(state.title()).toBe('The Salt Road Again');

            server.gate = async () => {};
            primary.click();
            await waitFor(() => server.requests.some(([method]) => method === 'POST'));
            expect(server.requests.filter(([method]) => method === 'POST')).toEqual([['POST', expect.stringMatching(/op-1.*retry/)]]);
            expect(server.stored().title).toBe('The Salt Road Again');
        });
    });
}

describe('A new name in a kamige', () => {
    let opened;

    beforeEach(async () => {
        opened = await open('kamige', { scenarioId: 'kneading-you' });
        opened.view.querySelector('[data-bk-bld-tab=\'scenes\'][role=\'tab\']').click();
        await waitFor(() => opened.view.querySelector('.bk-bld-panel[data-bk-bld-tab=\'scenes\'] .bk-bld-lock'));
    });

    test('a new name in a kamige, refused because a locked part uses it, is saved once that part is unlocked', async () => {
        const { server, view, state } = opened;
        const lock = view.querySelector('.bk-bld-panel[data-bk-bld-tab=\'scenes\'] [data-bk-bld-card=\'layout\'] .bk-bld-lock');
        lock.click();
        await later(() => lock.getAttribute('aria-pressed') === 'true', 'the scenes are locked');
        const people = state.value('cast');
        state.editPart('cast', people.map((person, at) => (at ? person : { ...person, name: 'Tobias Wren' })));
        await state.flush();
        expect(server.refusals).toEqual(['part_locked']);
        expect(server.stored().parts.cast.locked).toBe(false);

        lock.click();
        await later(() => lock.getAttribute('aria-pressed') === 'false', 'the scenes are unlocked');
        await later(() => state.status === 'saved', 'the new name is saved');
        expect(server.stored().parts.cast.value[0].name).toBe('Tobias Wren');
    });
});
