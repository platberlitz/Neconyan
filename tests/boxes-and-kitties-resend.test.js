/* global globalThis, document */
import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { installMiniDom, waitFor } from './boxes-and-kitties-mini-dom.js';

// A press that meets a background note is sent once more, but only while what it answers still stands.

const mode = '../public/scripts/boxes-and-kitties/';
let page;
let createTable;

jest.unstable_mockModule(`${mode}session.js`, () => ({ followCampaign: () => ({ close() {}, poke() {} }), isWaiting: () => false }));
jest.unstable_mockModule(`${mode}views/story-pages.js`, () => ({
    createStoryPages: ({ choicesBox }) => {
        const element = document.createElement('div');
        element.append(choicesBox);
        return { element, render() {}, setLayout() {}, destroy() {}, next() {}, prev() {}, isOnChoicesPage: () => true };
    },
    latestTurn: () => null,
}));

beforeAll(async () => {
    page = installMiniDom();
    globalThis.matchMedia = query => ({ matches: query.includes('min-width: 769px'), addEventListener() {}, removeEventListener() {} });
    globalThis.MutationObserver ??= class { observe() {} disconnect() {} };
    ({ createTable } = await import(`${mode}views/table.js`));
});

const member = (id, name) => ({ id, name, hp: 8, hpMax: 8, statuses: [], gambits: [] });
const [bella, beau, ivy] = [member('bella', 'Bella'), member('beau', 'Beau'), member('ivy', 'Ivy')];
const party = (active, reserve) => ({ active, reserve, fallen: [], parted: [] });
const base = () => ({
    seq: 4, turn: 3, act: 1, status: 'active', turns: [],
    sheet: { name: 'Wren', health: { now: 10, max: 10 }, statuses: [], inventory: [], supplies: 2 },
    powers: { cards: [] },
    clocks: { doom: { now: 1, max: 6 }, objective: { now: 3, max: 3 } },
    party: party([bella, beau], [ivy]),
});
const atBreak = (more = {}) => ({ ...base(), phase: 'awaiting-advance', advance: { act: 1, offers: [{ id: 'train-most', training: { stealth: 5 } }, { id: 'hardy', maxHealth: 2, heal: 2 }] }, ...more });
const plaque = (id, text) => ({ id, text, kind: 'explore', risk: 'low', chance: 60, band: 'standard' });
const inStory = (more = {}) => ({ ...base(), phase: 'awaiting-choice', choices: { set: 0, offered: [plaque('a', 'Open the door'), plaque('b', 'Wait')] }, ...more });

/** Mounts the table; every press is refused with the next of `refusals`, and accepted when none is left. */
function mount(state, refusals) {
    const root = document.getElementById('bk-root') || page.mount(Object.assign(document.createElement('div'), { id: 'bk-root' }));
    root.dataset.bkDevice = 'desktop';
    const sent = [];
    const left = [...refusals];
    let now = state;
    const view = () => ({ id: 'aaaaaaaaaaaaaaaaaaaa', frozen: { tier: 'alley-cat', gm: {} }, art: {}, save: {}, state: now });
    const send = kind => async (_id, body) => {
        sent.push([kind, body]);
        if (!left.length) return {};
        now = left.shift();
        throw Object.assign(new Error('This campaign has moved on.'), { status: 409, code: 'stale_seq', body: { state: now } });
    };
    const api = { choose: send('choose'), advance: send('advance'), party: send('party'), campaign: async () => { read += 1; return view(); } };
    let read = 0;
    const table = createTable({ api, view: view(), setBusy() {}, actions: { ensureBattleStyles: () => Promise.resolve(), back() {}, sealed() {} } });
    root.replaceChildren(table.element);
    const find = selector => table.element.querySelector(selector);
    return { sent, find, all: selector => table.element.querySelectorAll(selector), read: () => read, table };
}

async function pressAdvance(refusals) {
    const run = mount(atBreak(), refusals);
    (await waitFor(() => run.all('.bk-offer')[1])).click();
    run.find('.bk-advance-go').click();
    return run;
}

async function pressParty(refusals) {
    const run = mount(atBreak(), refusals);
    (await waitFor(() => run.all('.bk-party-toggle')[1])).click();
    run.find('.bk-party-keep').click();
    return run;
}

async function pressChoice(refusals) {
    const run = mount(inStory(), refusals);
    (await waitFor(() => run.all('.bk-choices .bk-plaque')[0])).click();
    return run;
}

const later = () => new Promise(resolve => setTimeout(resolve, 20));

describe('Boxes & Kitties presses that meet a background note', () => {
    test.each([
        ['an advance', pressAdvance, atBreak({ seq: 5 }), 'advance', { advanceId: 'hardy', rest: 0 }],
        ['a party', pressParty, atBreak({ seq: 5 }), 'party', { active: ['bella'] }],
        ['a choice', pressChoice, inStory({ seq: 5 }), 'choose', { choiceId: 'a' }],
    ])('sends %s once more with the new count', async (_name, act, moved, kind, body) => {
        const { sent, table } = await act([moved]);
        await waitFor(() => sent.length === 2);
        await later();
        expect(sent).toEqual([[kind, { ...body, seq: 4 }], [kind, { ...body, seq: 5 }]]);
        table.destroy();
    });

    test.each([
        ['an advance at another act break', pressAdvance, atBreak({ seq: 5, act: 2, advance: { ...atBreak().advance, act: 2 } })],
        ['an advance when the story has gone on', pressAdvance, inStory({ seq: 5, act: 2 })],
        ['an advance when another device has changed the party', pressAdvance, atBreak({ seq: 5, party: party([bella], [beau, ivy]) })],
        ['a party when another device has changed it', pressParty, atBreak({ seq: 5, party: party([bella, ivy], [beau]) })],
        ['a choice that is no longer offered', pressChoice, inStory({ seq: 5, choices: { set: 1, offered: [plaque('c', 'Run')] } })],
        ['a choice whose words have changed', pressChoice, inStory({ seq: 5, choices: { set: 0, offered: [plaque('a', 'Close the door')] } })],
    ])('does not send %s again, and shows what stands now', async (_name, act, moved) => {
        const { sent, read, table } = await act([moved]);
        await waitFor(read);
        await later();
        expect(sent).toHaveLength(1);
        table.destroy();
    });

    test('after another device changed the party, the act break shows the new one with nothing picked', async () => {
        const { sent, find, read, table } = await pressAdvance([atBreak({ seq: 5, party: party([bella], [beau, ivy]) })]);
        await waitFor(read);
        await waitFor(() => find('.bk-act-break .bk-party-toggle[aria-pressed="false"]'));
        expect(sent).toHaveLength(1);
        expect(find('.bk-advance-go').disabled).toBe(true);
        table.destroy();
    });

    test('a new portrait in the party does not stop an advance', async () => {
        const { sent, table } = await pressAdvance([atBreak({ seq: 5, party: party([{ ...bella, portrait: '/new.png' }, beau], [ivy]) })]);
        await waitFor(() => sent.length === 2);
        expect(sent[1][1].seq).toBe(5);
        table.destroy();
    });

    test('sends a press again only once', async () => {
        for (const [act, state] of [[pressAdvance, atBreak], [pressParty, atBreak], [pressChoice, inStory]]) {
            const { sent, read, table } = await act([state({ seq: 5 }), state({ seq: 6 }), state({ seq: 7 })]);
            await waitFor(read);
            await later();
            expect(sent.map(([, body]) => body.seq)).toEqual([4, 5]);
            table.destroy();
        }
    });
});
