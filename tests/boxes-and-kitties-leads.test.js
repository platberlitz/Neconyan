/* global document */
import { afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { MiniEvent, installMiniDom, settle } from './boxes-and-kitties-mini-dom.js';

let createLeads;
let labels;
let plaque;
let logPages;
let dom;

beforeAll(async () => {
    dom = installMiniDom();
    ({ createLeads } = await import('../public/scripts/boxes-and-kitties/components/leads.js'));
    labels = await import('../public/scripts/boxes-and-kitties/shared/lead-labels.js');
    ({ plaque } = await import('../public/scripts/boxes-and-kitties/components/plaque.js'));
    ({ logPages } = await import('../public/scripts/boxes-and-kitties/components/world-status.js'));
});

afterEach(() => {
    jest.useRealTimers();
});

const ID = 'abcdefghijklmnopqrst';
const POINTER = { level: 'pointer', costs: [{ type: 'resolve', value: -1 }], free: false };
const NUDGE = { level: 'nudge', costs: [], free: true };

function lead(extra = {}) {
    return {
        id: 'pz-1',
        title: 'The Other Key',
        goal: 'Ada Marsh holds the only other key to the lighthouse.',
        solved: false,
        foundTurn: 2,
        done: [{ id: 's1', text: 'You found the keeper\'s last tide log.' }],
        hints: [{ step: 's2', texts: ['Ada will not trust an assessor on their word alone.'] }],
        nextHint: POINTER,
        ...extra,
    };
}

function viewOf(leads, { phase = 'awaiting-choice', resolve = 6 } = {}) {
    return { id: ID, state: { seq: 7, phase, pending: null, sheet: { resolve: { now: resolve, max: 6 } }, adventure: { leads } } };
}

function harness(leads = [lead()], { reply = () => ({ seq: 8, result: { puzzleId: 'pz-1', step: 's2', level: 'pointer', text: 'Ada needs the keeper\'s own record.', effects: [] }, duplicate: false, state: {} }), viewOptions, linked = '' } = {}) {
    const posted = [];
    const said = [];
    const inspected = [];
    let refetched = 0;
    const api = {
        call: async (method, path, body) => {
            posted.push({ method, path, body });
            const out = reply(body);
            if (out instanceof Error) throw out;
            return out;
        },
    };
    const list = createLeads({ api, onRefetch: async () => { refetched += 1; }, say: text => said.push(text), onInspect: id => inspected.push(id) });
    dom.mount(list.node);
    list.update(viewOf(leads, viewOptions), linked);
    const entry = id => list.node.querySelector(`[data-bk-lead="${id}"]`);
    return {
        list,
        node: list.node,
        posted,
        said,
        inspected,
        get refetched() { return refetched; },
        entry,
        ask: (id = 'pz-1') => entry(id).querySelector('.bk-lead-ask-btn'),
        price: (id = 'pz-1') => entry(id).querySelector('.bk-lead-price').textContent,
    };
}

const failure = code => Object.assign(new Error('raw server words'), { status: 409, code });

describe('Boxes & Kitties Leads list', () => {
    test('draws each found lead with its goal, the steps done and the hints bought, story text left untranslated', () => {
        const t = harness();
        const entry = t.entry('pz-1');
        expect(entry.localName).toBe('details');
        expect(entry.hasAttribute('open')).toBe(true);
        expect(entry.dataset.bkSolved).toBe('false');
        expect(entry.querySelector('.bk-lead-title').textContent).toBe('The Other Key');
        expect(entry.querySelector('.bk-lead-goal').textContent).toBe('Ada Marsh holds the only other key to the lighthouse.');
        expect(entry.querySelectorAll('.bk-lead-done li').map(li => li.textContent)).toEqual(['You found the keeper\'s last tide log.']);
        expect(entry.querySelectorAll('.bk-lead-hints li').map(li => li.textContent)).toEqual(['NudgeAda will not trust an assessor on their word alone.']);
        for (const node of entry.querySelectorAll('.bk-lead-title, .bk-lead-goal span, .bk-lead-done span, .bk-lead-hints span')) {
            expect(node.getAttribute('data-i18n-ignore')).toBe('true');
        }
        expect(t.ask().textContent).toBe('Ask for a hint');
        expect(t.node.querySelector('.bk-lead-clue')).toBeNull();
    });

    test('shows the price before paying and needs a second press to buy a hint that costs something', async () => {
        const t = harness();
        expect(t.price()).toBe('Pointer: costs 1 Resolve');
        t.ask().click();
        await settle();
        expect(t.posted).toEqual([]);
        expect(t.ask().dataset.bkConfirm).toBe('true');
        expect(t.ask().textContent).toBe('Press again to pay');
        expect(t.price()).toBe('Pointer: costs 1 Resolve');
        expect(document.activeElement).toBe(t.ask());
        t.ask().click();
        await settle();
        expect(t.posted).toHaveLength(1);
        expect(t.posted[0].method).toBe('POST');
        expect(t.posted[0].path).toBe(`/campaigns/${ID}/hint`);
        expect(Object.keys(t.posted[0].body).sort()).toEqual(['puzzleId', 'requestId', 'seq']);
        expect(t.posted[0].body).toMatchObject({ seq: 7, puzzleId: 'pz-1' });
        expect(t.said).toEqual(['Pointer: Ada needs the keeper\'s own record.']);
        expect(t.refetched).toBe(1);
        expect(t.ask().dataset.bkConfirm).toBeUndefined();
        expect(t.ask().textContent).toBe('Ask for a hint');
    });

    test('a tap anywhere else or six seconds of waiting cancels the second press', async () => {
        const t = harness();
        t.ask().click();
        expect(t.ask().dataset.bkConfirm).toBe('true');
        document.dispatchEvent(new MiniEvent('pointerdown', { target: t.entry('pz-1').querySelector('.bk-lead-goal') }));
        expect(t.ask().dataset.bkConfirm).toBeUndefined();
        t.ask().click();
        await settle();
        expect(t.posted).toEqual([]);
        expect(t.ask().dataset.bkConfirm).toBe('true');
        document.dispatchEvent(new MiniEvent('pointerdown', { target: document.body }));
        expect(t.ask().dataset.bkConfirm).toBeUndefined();

        jest.useFakeTimers();
        t.ask().click();
        expect(t.ask().dataset.bkConfirm).toBe('true');
        jest.advanceTimersByTime(5900);
        expect(t.ask().dataset.bkConfirm).toBe('true');
        document.dispatchEvent(new MiniEvent('pointerdown', { target: t.ask() }));
        expect(t.ask().dataset.bkConfirm).toBe('true');
        jest.advanceTimersByTime(200);
        expect(t.ask().dataset.bkConfirm).toBeUndefined();
        expect(t.posted).toEqual([]);
    });

    test('a free hint reveals on one press and says it is free', async () => {
        const t = harness([lead({ nextHint: NUDGE, hints: [] })], { reply: () => ({ seq: 8, result: { level: 'nudge', text: 'Look at the quay.', effects: [] } }) });
        expect(t.price()).toBe('Nudge: free');
        expect(t.entry('pz-1').querySelector('.bk-lead-hints')).toBeNull();
        t.ask().click();
        await settle();
        expect(t.posted).toHaveLength(1);
        expect(t.said).toEqual(['Nudge: Look at the quay.']);
    });

    test('prices read plainly for every cost kind', () => {
        expect(labels.priceLabel({ level: 'answer', costs: [{ type: 'resolve', value: -2 }], free: false })).toBe('Answer: costs 2 Resolve');
        expect(labels.priceLabel({ level: 'answer', costs: [{ type: 'doom', value: 1 }], free: false })).toBe('Answer: costs Doom +1');
        expect(labels.priceLabel({ level: 'pointer', costs: [{ type: 'resolve', value: -1 }, { type: 'doom', value: 1 }], free: false })).toBe('Pointer: costs 1 Resolve and Doom +1');
        expect(labels.priceLabel({ level: 'nudge', costs: [], free: true })).toBe('Nudge: free');
    });

    test('the button is off, with the reason in place of the price, when no hint can be bought', () => {
        const cases = [
            [lead({ nextHint: null, hints: [{ step: 's2', texts: ['a', 'b', 'c'] }] }), {}, 'You have every hint for this step.'],
            [lead({ nextHint: null }), {}, 'No more hints on this difficulty.'],
            [lead(), { phase: 'narrating' }, 'Wait for the table to settle.'],
            [lead(), { resolve: 1 }, 'Not enough Resolve to spare.'],
        ];
        for (const [entry, viewOptions, reason] of cases) {
            const t = harness([entry], { viewOptions });
            expect(t.ask().disabled).toBe(true);
            expect(t.price()).toBe(reason);
            t.ask().click();
            expect(t.ask().dataset.bkConfirm).toBeUndefined();
            t.list.destroy();
        }
    });

    test('a solved lead shows its stamp, folds away and offers no hint; opening it from a clue unfolds it', () => {
        const t = harness([lead(), lead({ id: 'pz-2', title: 'The Hatch on the Stair', solved: true, nextHint: null, hints: [] })], { linked: 'pz-2' });
        const solved = t.entry('pz-2');
        expect(solved.dataset.bkSolved).toBe('true');
        expect(solved.hasAttribute('open')).toBe(false);
        expect(solved.querySelector('.bk-lead-solved').textContent).toBe('Solved');
        expect(solved.querySelector('.bk-lead-ask')).toBeNull();
        expect(t.entry('pz-1').querySelector('.bk-lead-solved')).toBeNull();
        expect(t.entry('pz-1').querySelector('.bk-lead-clue')).toBeNull();
        solved.querySelector('.bk-lead-clue').click();
        expect(t.inspected).toEqual(['pz-2']);
        t.list.open('pz-2');
        expect(t.entry('pz-2').hasAttribute('open')).toBe(true);
        expect(document.activeElement).toBe(t.entry('pz-2').querySelector('summary'));
    });

    test('every refusal code reads as a short plain line, and anything else as a plain retry', async () => {
        for (const [code, text] of Object.entries(labels.HINT_ERRORS)) {
            const t = harness([lead({ nextHint: NUDGE })], { reply: () => failure(code) });
            t.ask().click();
            await settle();
            expect(t.entry('pz-1').querySelector('.bk-lead-notice').textContent).toBe(text);
            expect(t.said).toEqual([text]);
            expect(t.refetched).toBe(1);
            expect(text).not.toMatch(/raw server words|_/);
            t.list.destroy();
        }
        expect(Object.keys(labels.HINT_ERRORS).sort()).toEqual(['adventure_off', 'campaign_sealed', 'hint_not_offered', 'hint_unaffordable', 'lead_solved', 'no_lead', 'no_more_hints', 'not_settled', 'stale_seq']);
        const t = harness([lead({ nextHint: NUDGE })], { reply: () => failure('something_new') });
        t.ask().click();
        await settle();
        expect(t.entry('pz-1').querySelector('.bk-lead-notice').textContent).toBe('That did not work. Try again.');
    });

    test('the Journal gains a Leads page only once a lead is found', () => {
        const pages = view => logPages(view).map(page => page.id);
        expect(pages(viewOf([]))).not.toContain('leads');
        expect(pages({ state: { adventure: null } })).not.toContain('leads');
        expect(pages(viewOf([lead()]))).toContain('leads');
        expect(logPages(viewOf([lead()])).find(page => page.id === 'leads').label).toBe('Leads');
    });
});

describe('Boxes & Kitties lead route cards', () => {
    const base = { id: 't3s0c8', text: 'Win Ada round with a frank account', kind: 'act', stakes: ['nerve'], reward: ['progress'], modifiers: [] };

    test('the skill route is a normal check with odds and a Lead marker', () => {
        const node = plaque({ ...base, skill: 'persuade', band: 'standard', risk: 'medium', target: 55, chance: 55, lead: { id: 'pz-1', route: 'skill' } });
        expect(node.dataset.bkLead).toBe('skill');
        expect(node.querySelector('.bk-lead-tag').textContent).toBe('Lead');
        expect(node.querySelector('.bk-odds-exact').textContent).toMatch(/^55%/);
        expect(node.querySelector('.bk-odds-formula').textContent).toBe('Roll 55 or under on d100');
        expect(node.getAttribute('aria-label')).toMatch(/^Lead\. Win Ada round/);
    });

    test('the costly route shows its costs and no odds', () => {
        const node = plaque({ ...base, id: 't3s0c9', text: 'Pay for her silence', skill: null, band: null, risk: 'low', target: null, chance: 100, stakes: [], reward: [], lead: { id: 'pz-1', route: 'costly', costs: [{ type: 'supplies', value: -2 }, { type: 'doom', value: 1 }] } });
        expect(node.dataset.bkLead).toBe('costly');
        expect(node.querySelector('.bk-lead-tag').textContent).toBe('Lead');
        expect(node.querySelector('.bk-odds-exact').textContent).toBe('Costs 2 Supplies and Doom +1');
        expect(node.querySelector('.bk-odds-formula')).toBeNull();
        expect(node.querySelector('.bk-odds-band')).toBeNull();
        expect(node.textContent).not.toMatch(/%|d100/);
        expect(node.querySelector('.bk-stakes').textContent).toBe('Takes effect at once');
    });
});
