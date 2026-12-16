/* global globalThis, document */
import { afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { MiniElement, installMiniDom, waitFor } from './boxes-and-kitties-mini-dom.js';

const mode = '../public/scripts/boxes-and-kitties/';
const CAMPAIGN_A = 'aaaaaaaaaaaaaaaaaaaa';
const CAMPAIGN_B = 'bbbbbbbbbbbbbbbbbbbb';
const tables = [];
const endings = [];
const gate = { open: Promise.resolve() };
const pending = new Map();
let bk;

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

const api = {
    overview: async () => ({ active: [], limits: {} }),
    archive: async () => ({ items: [] }),
    campaign: (id) => {
        const hold = pending.get(id);
        return hold ? hold.promise : Promise.resolve({ id, state: {}, frozen: {} });
    },
    campaignLook: async () => null,
    campaignColours: async () => null,
    chronicle: async id => ({ id }),
};

jest.unstable_mockModule('../public/scripts/background-memory-saver.js', () => ({ registerBackgroundMemoryHandler: () => () => {} }));
jest.unstable_mockModule('../public/scripts/popup.js', () => ({ POPUP_RESULT: {}, POPUP_TYPE: {}, callGenericPopup: async () => null }));
jest.unstable_mockModule(`${mode}api.js`, () => ({ createApi: () => api }));
jest.unstable_mockModule(`${mode}perf.js`, () => ({ describePerf: () => ({ resolved: 'balanced', choice: 'auto' }), subscribePerfChanges: () => () => {} }));
jest.unstable_mockModule(`${mode}look-runtime.js`, () => ({
    initLookRuntime: async () => {},
    drawLookRuntime: () => {},
    createLookControls: () => null,
    extractSpeakersFromView: () => null,
}));
jest.unstable_mockModule(`${mode}views/hall.js`, () => ({
    renderHall: () => Object.assign(document.createElement('section'), { className: 'test-hall' }),
}));
jest.unstable_mockModule(`${mode}views/ending.js`, () => ({
    renderEnding: () => {
        endings.push(1);
        return Object.assign(document.createElement('section'), { className: 'test-ending' });
    },
}));
jest.unstable_mockModule(`${mode}views/chronicle.js`, () => ({
    renderChronicle: () => Object.assign(document.createElement('section'), { className: 'test-chronicle' }),
}));
jest.unstable_mockModule(`${mode}views/table.js`, async () => {
    await gate.open;
    return {
        createTable: ({ view, actions }) => {
            const element = document.createElement('div');
            element.className = 'test-table';
            const table = { id: view.id, element, actions, destroyed: 0, setPerf() {}, destroy() { table.destroyed += 1; } };
            tables.push(table);
            return table;
        },
    };
});

beforeAll(async () => {
    installMiniDom();
    globalThis.HTMLLinkElement = MiniElement;
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    bk = await import(`${mode}index.js`);
});

afterEach(async () => {
    await bk.close();
    tables.length = 0;
    endings.length = 0;
    pending.clear();
});

const links = () => document.head.querySelectorAll('link');
const shown = selector => document.body.querySelector(`#bk-root ${selector}`);

async function openWithStyles(route, fail = []) {
    const opened = bk.open({ route });
    await waitFor(() => links().length >= 4);
    for (const link of links()) {
        if (fail.includes(link.id)) link.onerror(new Event('error'));
        else link.onload();
    }
    return opened;
}

describe('Boxes & Kitties session routing', () => {
    test('a failed base stylesheet offers a working retry and a later open requests it again', async () => {
        await openWithStyles(null, ['bk-panels-stylesheet', 'bk-layouts-stylesheet']);
        await waitFor(() => shown('.bk-problem'));
        expect(document.getElementById('bk-panels-stylesheet')).toBeNull();
        expect(document.getElementById('bk-layouts-stylesheet')).toBeNull();
        await bk.close();
        expect(document.body.classList.contains('bk-open')).toBe(false);
        expect(document.getElementById('bk-root')).toBeNull();

        await openWithStyles(null, ['bk-layouts-stylesheet']);
        expect(document.getElementById('bk-panels-stylesheet').dataset.loaded).toBe('true');
        await waitFor(() => shown('.bk-problem'));

        shown('.bk-retry').click();
        const fresh = await waitFor(() => document.getElementById('bk-layouts-stylesheet'));
        expect(fresh.dataset.loaded).toBeUndefined();
        fresh.onload();
        await waitFor(() => shown('.test-hall'));
        expect(links()).toHaveLength(4);
    });

    test('a slow first table import is dropped when the player has already gone elsewhere', async () => {
        const importGate = deferred();
        gate.open = importGate.promise;
        await openWithStyles({ campaign: CAMPAIGN_A });
        await bk.open({ route: { chronicle: CAMPAIGN_B } });
        await waitFor(() => shown('.test-chronicle'));
        importGate.resolve();
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(tables).toEqual([]);
        expect(shown('.test-chronicle')).not.toBeNull();
    });

    test('opening another campaign retires the previous table and ignores its late seal', async () => {
        await openWithStyles({ campaign: CAMPAIGN_A });
        await waitFor(() => tables.length === 1);
        const [first] = tables;

        const hold = deferred();
        pending.set(CAMPAIGN_B, hold);
        const moving = bk.open({ route: { campaign: CAMPAIGN_B } });
        first.actions.sealed(CAMPAIGN_A);
        first.actions.back();
        hold.resolve({ id: CAMPAIGN_B, state: {}, frozen: {} });
        await moving;
        await waitFor(() => tables.length === 2);

        expect(endings).toEqual([]);
        expect(first.destroyed).toBe(1);
        expect(tables[1].destroyed).toBe(0);
        expect(document.querySelectorAll('.test-table')).toHaveLength(1);
        expect(shown('.test-table')).toBe(tables[1].element);

        first.actions.sealed(CAMPAIGN_A);
        first.actions.back();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(endings).toEqual([]);
        expect(shown('.test-table')).toBe(tables[1].element);

        await bk.close();
        expect(first.destroyed).toBe(1);
        expect(tables[1].destroyed).toBe(1);
    });

    test('a failed navigation from a live table retires that table under the error panel', async () => {
        const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
        await openWithStyles({ campaign: CAMPAIGN_A });
        await waitFor(() => tables.length === 1);
        const hold = deferred();
        pending.set(CAMPAIGN_B, hold);
        const moving = bk.open({ route: { campaign: CAMPAIGN_B } });
        hold.reject(Object.assign(new Error('Gone'), { name: 'BkRequestError' }));
        await moving;
        await waitFor(() => shown('.bk-problem'));
        expect(tables[0].destroyed).toBe(1);
        await bk.close();
        expect(tables[0].destroyed).toBe(1);
        quiet.mockRestore();
    });
});
