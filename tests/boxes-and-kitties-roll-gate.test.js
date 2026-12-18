/* global globalThis, document */
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { installMiniDom, waitFor } from './boxes-and-kitties-mini-dom.js';

const mode = '../public/scripts/boxes-and-kitties/';
let page;
let gate;
let createTable;
let follow = null;
const renders = [];

jest.unstable_mockModule(`${mode}session.js`, () => ({
    followCampaign: (_api, _id, handlers) => { follow = handlers; return { close() {}, poke() {} }; },
    isWaiting: () => false,
}));
jest.unstable_mockModule(`${mode}views/story-pages.js`, () => ({
    createStoryPages: ({ choicesBox }) => {
        const element = document.createElement('div');
        element.append(choicesBox);
        return {
            element,
            render(args) { renders.push(args); },
            setLayout() {}, destroy() {}, next() {}, prev() {}, isOnChoicesPage: () => true,
        };
    },
    latestTurn: view => (view?.state?.turns || []).reduce((last, turn) => (Number(turn.n) > Number(last?.n || 0) ? turn : last), null),
}));

beforeAll(async () => {
    page = installMiniDom();
    gate = await import(`${mode}views/roll-gate.js`);
    ({ createTable } = await import(`${mode}views/table.js`));
});

let reduce = false;
beforeEach(() => {
    reduce = false;
    globalThis.matchMedia = query => ({ matches: query.includes('reduced-motion') ? reduce : query.includes('min-width: 769px'), addEventListener() {}, removeEventListener() {} });
    document.body.classList.remove('reduced-motion');
    document.hidden = false;
    renders.length = 0;
});

const check = { die: 'd100', rating: 40, modifiers: [{ source: 'band:easy', value: 15 }], target: 55, chance: 55, clamped: false, critTo: 1, failFrom: 100, margin: 13, dice: [42], kept: 0, edge: null };
const ruling = (over = {}) => ({ turn: 4, choiceId: 't4-s0-c0', skill: 'sneak', roll: 42, target: 55, outcome: 'SUCCESS', line: 'Sneak, target 55, rolled 42', effects: [], check, ...over });

function rootWith(dice = 'grand-roll') {
    const root = document.getElementById('bk-root') || page.mount(Object.assign(document.createElement('div'), { id: 'bk-root' }));
    root.replaceChildren();
    root.dataset.bkDevice = 'desktop';
    root.dataset.bkDice = dice;
    delete root.dataset.bkMotion;
    delete root.dataset.bkPerf;
    return root;
}

describe('Boxes & Kitties roll gate', () => {
    test('allows the grand roll only when the Dice theatre asks for it and motion is on', () => {
        const root = rootWith();
        expect(gate.motionAllowed(root)).toBe(true);
        root.dataset.bkDice = 'quick-die';
        expect(gate.motionAllowed(root)).toBe(false);
        root.dataset.bkDice = 'grand-roll';
        root.dataset.bkPerf = 'lite';
        expect(gate.motionAllowed(root)).toBe(false);
        delete root.dataset.bkPerf;
        root.dataset.bkMotion = 'off';
        expect(gate.motionAllowed(root)).toBe(false);
        delete root.dataset.bkMotion;
        document.body.classList.add('reduced-motion');
        expect(gate.motionAllowed(root)).toBe(false);
        document.body.classList.remove('reduced-motion');
        reduce = true;
        expect(gate.motionAllowed(root)).toBe(false);
        reduce = false;
        document.hidden = true;
        expect(gate.motionAllowed(root)).toBe(false);
    });

    test('a failed stylesheet load plays nothing and the next roll tries again', async () => {
        const root = rootWith();
        await expect(gate.playRoll(root, ruling(), { ensureStyles: () => Promise.reject(new Error('offline')) })).rejects.toThrow('offline');
        let styled = 0;
        const again = gate.playRoll(root, ruling(), { ensureStyles: () => { styled += 1; return Promise.resolve(); }, cue() {} });
        await waitFor(() => root.querySelector('.bk-theatre'));
        expect(styled).toBe(1);
        gate.cancelRoll();
        expect(await again).toBe(true);
    });

    test('plays one roll at a time, never one without a check or once stopped, and cuts to the end when the story landed', async () => {
        const root = rootWith();
        const ensureStyles = () => Promise.resolve();
        expect(await gate.playRoll(root, ruling({ check: undefined }), { ensureStyles })).toBe(false);
        expect(await gate.playRoll(root, ruling(), { ensureStyles, stop: () => true })).toBe(false);
        expect(await gate.playRoll(root, ruling(), { ensureStyles, compact: true, done: () => true })).toBe(false);
        expect(root.querySelector('.bk-theatre')).toBe(null);
        const landed = gate.playRoll(root, ruling(), { ensureStyles, cue() {}, done: () => true });
        const final = await waitFor(() => root.querySelector('.bk-theatre'));
        expect(final.dataset.bkRoll).toBe('done');
        expect(final.querySelector('.bk-dt-total').textContent).toBe('42');
        gate.cancelRoll();
        expect(await landed).toBe(true);
        expect(root.querySelector('.bk-theatre')).toBe(null);
        let started = 0;
        const playing = gate.playRoll(root, ruling(), { ensureStyles, cue() {}, onStart: () => { started += 1; } });
        const panel = await waitFor(() => root.querySelector('.bk-theatre'));
        expect(started).toBe(1);
        expect(await gate.playRoll(root, ruling(), { ensureStyles })).toBe(false);
        gate.settleRoll();
        expect(panel.dataset.bkRoll).toBe('done');
        gate.cancelRoll();
        expect(await playing).toBe(true);
        expect(root.querySelector('.bk-theatre')).toBe(null);
    });
});

const offered = { id: 't4-s0-c0', text: 'Slip along the gantry', kind: 'act', skill: 'sneak', band: 'easy', risk: 'medium', chance: 55, target: 55 };
const tableView = (over = {}) => ({
    id: 'aaaaaaaaaaaaaaaaaaaa',
    frozen: { tier: 'alley-cat', gm: {} },
    art: {},
    save: {},
    state: {
        seq: 9, turn: 4, act: 1, status: 'active', mode: 'explore', phase: 'awaiting-choice', turns: [{ n: 3, narration: 'The quay is quiet.' }],
        sheet: { name: 'Wren', health: { now: 10, max: 10 }, statuses: [], inventory: [] },
        powers: { cards: [] },
        choices: { set: 0, offered: [offered] },
        ...over,
    },
});

function mountTable(dice, view = tableView(), api = { choose: async () => ({ seq: 10, ruling: ruling() }) }) {
    const root = rootWith(dice);
    const table = createTable({ api, view, setBusy() {}, actions: { ensurePlayStyles: () => Promise.resolve(), back() {}, sealed() {} } });
    root.append(table.element);
    const announce = () => table.element.querySelector('.bk-announce').textContent;
    return { root, table, announce };
}

const lastRender = () => renders.at(-1);

describe('Boxes & Kitties table roll gate', () => {
    test('holds the roll strip, the story and the announcer while the grand roll plays, and cuts it short when the story lands', async () => {
        const { root, table, announce } = mountTable('grand-roll');
        await waitFor(() => table.element.querySelector('.bk-choices .bk-plaque'));
        table.element.querySelector('.bk-choices .bk-plaque').click();
        const panel = await waitFor(() => root.querySelector('.bk-theatre'));
        expect(announce()).toBe('Rolling');
        follow.onView(tableView({ seq: 10, phase: 'narrating', choices: { set: 0, offered: [] } }));
        expect(lastRender().pendingRuling).toBe(null);
        expect(lastRender().liveStory).toBe(null);
        follow.onView(tableView({ seq: 12, turns: [{ n: 3, narration: 'The quay is quiet.' }, { n: 4, roll: 42, target: 55, outcome: 'SUCCESS', check, narration: 'You slip past.' }] }));
        expect(panel.dataset.bkRoll).toBe('done');
        panel.click();
        await waitFor(() => !root.querySelector('.bk-theatre') && announce() !== 'Rolling');
        expect(announce()).toMatch(/42/);
        table.destroy();
    });

    test('with the quick die the strip shows at once and no panel opens', async () => {
        const { root, table } = mountTable('quick-die');
        await waitFor(() => table.element.querySelector('.bk-choices .bk-plaque'));
        table.element.querySelector('.bk-choices .bk-plaque').click();
        await waitFor(() => lastRender()?.pendingRuling?.n === 4);
        expect(lastRender().pendingRuling.check).toEqual(check);
        expect(root.querySelector('.bk-theatre')).toBe(null);
        table.destroy();
    });

    test('a reload while the GM writes draws the still roll card and never replays the tumble', async () => {
        const pendingCheck = { turn: 4, choiceId: 't4-s0-c0', skill: 'sneak', roll: 42, outcome: 'SUCCESS', ...check };
        const { root, table } = mountTable('grand-roll', tableView({ phase: 'narrating', choices: { set: 0, offered: [] }, pendingCheck }));
        const pending = lastRender().pendingRuling;
        expect(pending).toMatchObject({ n: 4, chosen: 't4-s0-c0', roll: 42, cardOpen: true });
        expect(pending.check).toMatchObject({ target: 55, dice: [42] });
        expect(lastRender().rolledShown).toBe(4);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(root.querySelector('.bk-theatre')).toBe(null);
        table.destroy();
    });

    test('a live update that beats our own choose reply never stands in for the roll we just made', async () => {
        let reply;
        const api = { choose: () => new Promise(resolve => { reply = resolve; }) };
        const { table } = mountTable('quick-die', tableView(), api);
        await waitFor(() => table.element.querySelector('.bk-choices .bk-plaque'));
        table.element.querySelector('.bk-choices .bk-plaque').click();
        await waitFor(() => reply);
        const pendingCheck = { turn: 4, choiceId: 't4-s0-c0', skill: 'sneak', roll: 42, outcome: 'SUCCESS', ...check };
        follow.onView(tableView({ seq: 10, phase: 'narrating', choices: { set: 0, offered: [] }, pendingCheck }));
        expect(lastRender().pendingRuling).toBe(null);
        expect(lastRender().rolledShown).not.toBe(4);
        reply({ seq: 10, ruling: ruling() });
        await waitFor(() => lastRender()?.pendingRuling?.n === 4);
        expect(lastRender().pendingRuling.cardOpen).toBeUndefined();
        expect(lastRender().pendingRuling.check).toEqual(check);
        table.destroy();
    });
});
