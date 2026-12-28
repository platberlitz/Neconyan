/* global globalThis, document */
import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { MiniEvent, installMiniDom, waitFor } from './boxes-and-kitties-mini-dom.js';

const mode = '../public/scripts/boxes-and-kitties/';
let page;
let createTable;

jest.unstable_mockModule(`${mode}session.js`, () => ({ followCampaign: () => ({ close() {}, poke() {} }), isWaiting: () => false }));
jest.unstable_mockModule(`${mode}views/story-pages.js`, () => ({
    shortLandscapeMedia: () => ({ matches: false }),
    createStoryPages: ({ choicesBox }) => {
        const element = document.createElement('div');
        element.append(choicesBox);
        return { element, render() {}, restoreChoices() {}, setLayout() {}, destroy() {}, next() {}, prev() {}, isOnChoicesPage: () => true };
    },
    latestTurn: view => (view?.state?.turns || []).reduce((last, turn) => (Number(turn.n) > Number(last?.n || 0) ? turn : last), null),
}));

beforeAll(async () => {
    page = installMiniDom();
    globalThis.matchMedia = query => ({ matches: query.includes('min-width: 769px'), addEventListener() {}, removeEventListener() {} });
    ({ createTable } = await import(`${mode}views/table.js`));
});

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

const strike = (id, targetId, isDefault) => ({
    id, text: 'Strike', kind: 'battle', risk: 'medium', chance: 60, band: 'standard',
    card: { type: 'attack', groupId: 'strike', targetId, default: isDefault },
});

const battleView = () => ({
    id: 'aaaaaaaaaaaaaaaaaaaa',
    frozen: { tier: 'alley-cat', gm: {} },
    art: {},
    save: {},
    state: {
        seq: 4, turn: 3, act: 1, status: 'active', mode: 'battle', phase: 'awaiting-choice', turns: [],
        sheet: { name: 'Wren', health: { now: 10, max: 10 }, statuses: [], inventory: [] },
        powers: { cards: [] },
        choices: { set: 0, offered: [strike('strike-a', 'foe-a', true), strike('strike-b', 'foe-b', false)] },
        battle: {
            encounterId: 'quay', name: 'The quay', frame: 'fight', round: 1, maxRounds: 6, intents: [], likelyOrder: [],
            actors: [
                { id: 'pc', kind: 'pc', side: 'party', name: 'Wren', hp: 10, hpMax: 10 },
                { id: 'foe-a', kind: 'enemy', side: 'foe', name: 'Wrecker', hp: 8, hpMax: 8 },
                { id: 'foe-b', kind: 'enemy', side: 'foe', name: 'Captain', hp: 8, hpMax: 8 },
            ],
        },
    },
});

function mountTable(ensureBattleStyles, { view = battleView(), actions = {}, api: more = {} } = {}) {
    const root = document.getElementById('bk-root') || page.mount(Object.assign(document.createElement('div'), { id: 'bk-root' }));
    root.dataset.bkDevice = 'desktop';
    const sent = [];
    const api = { choose: async (id, body) => { sent.push(body.choiceId); return { battle: {} }; }, ...more };
    const table = createTable({ api, view, setBusy() {}, actions: { ensureBattleStyles, back() {}, sealed() {}, ...actions } });
    root.replaceChildren(table.element);
    const plaques = () => table.element.querySelectorAll('.bk-choices .bk-plaque');
    const press = key => table.element.querySelector('.bk-choices').dispatchEvent(new MiniEvent('keydown', { key }));
    return { table, sent, plaques, press };
}

describe('Boxes & Kitties battle moves while the battle view loads', () => {
    test('a delayed battle load submits nothing until the move is previewed and confirmed', async () => {
        const styles = deferred();
        const { table, sent, plaques, press } = mountTable(() => styles.promise);
        await waitFor(() => table.element.querySelector('.bk-log-tabs')?.childNodes.length);
        expect(plaques().length).toBeGreaterThan(0);
        plaques()[0].click();
        press('1');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(sent).toEqual([]);
        expect(table.element.querySelector('.bk-choices').textContent).toContain('Setting up the battle...');
        expect(plaques().every(node => node.disabled)).toBe(true);
        plaques()[0].disabled = false;
        plaques()[0].click();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(sent).toEqual([]);

        styles.resolve();
        await waitFor(() => table.element.querySelector('.bk-choices .bk-deck'));
        expect(plaques().every(node => !node.disabled)).toBe(true);
        press('1');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(sent).toEqual([]);
        table.element.querySelector('.bk-target-chip[data-bk-target-id="foe-b"]').click();
        table.element.querySelector('.bk-preview-confirm').click();
        await waitFor(() => sent.length);
        expect(sent).toEqual(['strike-b']);
        table.destroy();
    });

    test('a failed battle load offers a retry and keeps the moves locked until it works', async () => {
        let calls = 0;
        const first = deferred();
        const { table, sent, plaques } = mountTable(() => { calls += 1; return calls === 1 ? first.promise : Promise.resolve(); });
        first.reject(new Error('offline'));
        const retry = await waitFor(() => table.element.querySelectorAll('.bk-choices button').find(node => node.textContent === 'Try again'));
        expect(table.element.querySelector('.bk-choices').textContent).toContain('The battle did not load.');
        expect(plaques().every(node => node.disabled)).toBe(true);
        plaques()[0].click();
        expect(sent).toEqual([]);

        retry.click();
        expect(calls).toBe(2);
        await waitFor(() => table.element.querySelector('.bk-choices .bk-deck'));
        expect(table.element.querySelector('.bk-choices').textContent).not.toContain('did not load');
        expect(plaques().every(node => !node.disabled)).toBe(true);
        table.destroy();
    });
});

describe('Boxes & Kitties table menu', () => {
    test('fills on first open, keeps its items and their save state, and closes again', async () => {
        const { table } = mountTable(() => Promise.resolve());
        const menu = table.element.querySelector('.bk-menu');
        const menuButton = table.element.querySelector('.bk-menu-button');
        expect(menu.hidden).toBe(true);
        expect(menu.childNodes.length).toBe(0);
        menuButton.click();
        await waitFor(() => !menu.hidden);
        expect(menuButton.getAttribute('aria-expanded')).toBe('true');
        const items = () => menu.querySelectorAll('.bk-menu-item');
        const labels = items().map(node => node.textContent);
        expect(labels).toEqual(['Models & profiles', 'Create scene art', 'Story log', 'Save once', 'Load save', 'Turn on adventure rules', 'Turn on shops and trading', 'Add traits, perks and weaknesses', 'Turn on levelling', 'Turn on the Chatroom', 'Turn off the Chatroom', 'Chatroom style', 'Forfeit this campaign']);
        expect(items().every(node => node.getAttribute('role') === 'menuitem')).toBe(true);
        expect(menu.querySelector('.bk-menu-save-once').hidden).toBe(true);
        expect(menu.querySelector('.bk-menu-load-save').hidden).toBe(true);
        expect(menu.querySelector('.bk-menu-adventure').hidden).toBe(true);
        expect(menu.querySelector('.bk-menu-trade').hidden).toBe(true);
        // This view names no open upgrade, and this table cannot ask or call, so none of the later rows shows either.
        for (const row of ['opt-in-sheet', 'opt-in-levels', 'chatroom-on', 'chatroom-off', 'chatroom-style']) expect(menu.querySelector(`.bk-menu-${row}`).hidden).toBe(true);
        expect(items().filter(node => !node.hidden).map(node => node.textContent)).toEqual(['Models & profiles', 'Create scene art', 'Story log', 'Forfeit this campaign']);
        menuButton.click();
        expect(menu.hidden).toBe(true);
        expect(menuButton.getAttribute('aria-expanded')).toBe('false');
        const first = items()[0];
        menuButton.click();
        expect(menu.hidden).toBe(false);
        expect(items()[0]).toBe(first);
        table.destroy();
    });

    test.each([
        ['an older campaign that never had a room', undefined, { sheet: null, levels: null }, ['opt-in-sheet', 'opt-in-levels', 'chatroom-on']],
        ['a campaign with the Chatroom on', { enabled: true, revision: 2 }, {}, ['chatroom-off', 'chatroom-style']],
        ['a campaign with the Chatroom turned off again', { enabled: false, revision: 3 }, { levels: 'Ironcat campaigns keep the rules they began with.' }, ['opt-in-levels', 'chatroom-on']],
    ])('shows only the upgrades and the Chatroom switch that fit %s', async (_name, chatroom, optIns, shown) => {
        const view = battleView();
        view.state.optIns = optIns;
        if (chatroom) view.chatroom = chatroom;
        const { table } = mountTable(() => Promise.resolve(), { view, actions: { confirm: async () => false }, api: { call: async () => ({}) } });
        const menu = table.element.querySelector('.bk-menu');
        table.element.querySelector('.bk-menu-button').click();
        await waitFor(() => !menu.hidden);
        const visible = ['opt-in-sheet', 'opt-in-levels', 'chatroom-on', 'chatroom-off', 'chatroom-style'].filter(row => !menu.querySelector(`.bk-menu-${row}`).hidden);
        expect(visible).toEqual(shown);
        table.destroy();
    });
});
