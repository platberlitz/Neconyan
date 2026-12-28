/* global globalThis, document */
import { afterEach, beforeAll, expect, jest, test } from '@jest/globals';
import { installMiniDom, waitFor } from './boxes-and-kitties-mini-dom.js';

// What counts as a new set of choices: a new turn, a reroll and a set that comes back after a talk each play the cue
// and take the focus. A save that only moves the count on does neither.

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
    latestTurn: () => null,
}));

beforeAll(async () => {
    page = installMiniDom();
    globalThis.matchMedia = query => ({ matches: query.includes('min-width: 769px'), addEventListener() {}, removeEventListener() {} });
    ({ createTable } = await import(`${mode}views/table.js`));
}, 30000);
afterEach(() => document.body.replaceChildren());

const offer = (turn, set = 0) => ['Climb the wall', 'Wait for dawn'].map((text, index) => ({
    id: `t${turn}s${set}c${index}`, kind: 'act', text, label: text, risk: 'low', band: 'standard', chance: 50, skill: 'athletics', stakes: [],
}));
const viewAt = (seq, turn, offered, extra = {}) => ({
    id: 'aaaaaaaaaaaaaaaaaaaa', frozen: { tier: 'alley-cat', gm: {} }, art: {}, save: {},
    state: {
        seq, turn, act: 1, status: 'active', phase: offered.length ? 'awaiting-choice' : 'narrating', turns: [], powers: { cards: [] },
        sheet: { name: 'Pip', health: { now: 10, max: 10 }, statuses: [], inventory: [] }, choices: { set: 0, offered }, ...extra,
    },
});

test('the same words on a new turn are a new set; a bumped count is not', async () => {
    const cues = [];
    const root = page.mount(Object.assign(document.createElement('div'), { id: 'bk-root' }));
    const table = createTable({
        api: { call: async () => null }, view: viewAt(1, 1, offer(1)), setBusy() {},
        actions: { back() {}, sealed() {}, confirm: async () => true, audio: async () => ({ bindMute() {}, cue: type => cues.push(type) }) },
    });
    root.replaceChildren(table.element);
    const plaques = () => table.element.querySelectorAll('.bk-plaque');
    const dealt = async view => {
        const before = cues.filter(type => type === 'choices').length;
        document.activeElement?.blur?.();
        table.update(view);
        // The table delivers the cue through the audio promise.
        await Promise.resolve();
        return { cue: cues.filter(type => type === 'choices').length - before, focused: Boolean(document.activeElement && table.element.contains(document.activeElement) && document.activeElement !== table.element) };
    };
    try {
        expect(plaques()).toHaveLength(2);
        expect(await dealt(viewAt(2, 1, offer(1)))).toEqual({ cue: 0, focused: false });
        expect(await dealt(viewAt(3, 2, offer(2)))).toEqual({ cue: 1, focused: true });
        expect(plaques()[0].dataset.choiceId).toBe('t2s0c0');
        expect(await dealt(viewAt(4, 2, offer(2, 1)))).toEqual({ cue: 1, focused: true });
        // The same set comes back after a talk, as it was.
        table.update(viewAt(5, 2, [], {
            mode: 'dialogue', phase: 'awaiting-choice',
            adventure: { talk: { npc: 'mira', name: 'Mira', patience: 2, max: 2, lines: [] } },
        }));
        await waitFor(() => table.element.querySelector('.bk-talk'));
        expect(await dealt(viewAt(6, 2, offer(2, 1)))).toEqual({ cue: 1, focused: true });
    } finally {
        table.destroy();
    }
});
