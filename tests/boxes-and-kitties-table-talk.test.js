/* global document */
import fs from 'node:fs';
import { beforeAll, describe, expect, test } from '@jest/globals';
import { installMiniDom, settle } from './boxes-and-kitties-mini-dom.js';

let createTalk;
let labels;
let createItemBag;
let dom;

beforeAll(async () => {
    dom = installMiniDom();
    ({ createTalk } = await import('../public/scripts/boxes-and-kitties/views/table-talk.js'));
    labels = await import('../public/scripts/boxes-and-kitties/shared/talk-labels.js');
    ({ createItemBag } = await import('../public/scripts/boxes-and-kitties/components/item-bag.js'));
});

const ID = 'abcdefghijklmnopqrst';
const PRESS = { id: 't3d0l2', text: 'Press Ada Marsh for what they are not saying', kind: 'ask', skill: 'persuade', band: 'standard', risk: 'low', target: 57, chance: 57, stakes: ['relationship'], modifiers: [], source: 'dialogue', npc: 'ada', line: { topic: 'press', new: false } };
const line = (id, text, kind, extra = {}) => ({ id, text, kind, skill: null, band: null, risk: 'low', target: null, chance: null, stakes: [], modifiers: [], source: 'dialogue', npc: 'ada', line: { topic: id, new: false }, ...extra });
const LINES = [
    line('t3d0l0', 'Tell Ada Marsh what you have learned', 'tell', { line: { topic: 'tell-pz-1', new: true } }),
    line('t3d0l1', 'Ask Ada Marsh what is going on here', 'ask'),
    PRESS,
    line('t3d0l3', 'Whisper that you are secretly three cats in a coat', 'banter'),
    line('t3d0l4', 'A fifth line the table never shows', 'ask'),
    line('t3d0x', 'Say goodbye to Ada Marsh', 'leave', { line: { topic: 'leave', new: false } }),
];

function viewOf({ seq = 20, patience = 3, max = 3, lines = [], offered = LINES, mode = 'dialogue', phase = 'awaiting-choice', lastTalk = null, inventory = [{ key: 'tin-1', name: 'Tin of good biscuits' }] } = {}) {
    return {
        id: ID,
        state: {
            seq,
            phase,
            mode,
            turn: 3,
            npcs: [{ id: 'ada', name: 'Ada Marsh', role: 'Harbour clerk' }],
            sheet: { name: 'Pip', inventory },
            choices: { set: 0, source: 'dialogue', offered: mode === 'dialogue' ? offered : [] },
            adventure: {
                pockets: [],
                talk: mode === 'dialogue' ? { npc: 'ada', name: 'Ada Marsh', exchange: lines.length, patience, max, lines, reply: null, check: null } : null,
                ...(lastTalk ? { lastTalk } : {}),
            },
        },
    };
}

function harness(first = viewOf(), { answer = null } = {}) {
    let view = first;
    const sent = [];
    const said = [];
    const focus = [];
    const rolled = [];
    const shows = [];
    const order = [];
    let refreshed = 0;
    let composerSent = 0;
    let redrawsSinceSent = 0;
    let release = null;
    const ctx = {
        getView: () => view,
        kittyless: false,
        say: text => said.push(text),
        cue: () => {},
        focus: beat => focus.push(beat),
        refresh: () => { refreshed += 1; redrawsSinceSent += 1; },
        composer: () => ({ sent: () => { composerSent += 1; redrawsSinceSent = 0; } }),
        send: body => {
            sent.push(body);
            order.push('send');
            return new Promise(resolve => { release = value => resolve(value === undefined ? answer : value); });
        },
        roll: ruling => { rolled.push(ruling); order.push('roll'); return Promise.resolve(true); },
        apply: state => { order.push('apply'); view = { ...view, state }; },
        controls: disabled => [document.createElement('button')].map(node => { node.className = 'bk-act-speak-pill'; node.disabled = disabled; return node; }),
        showItem: (npc, start) => shows.push({ npc, start }),
    };
    const talk = createTalk(ctx);
    const draw = (free = false) => {
        const node = talk.render(free);
        if (node) dom.mount(node);
        return node;
    };
    return {
        talk,
        draw,
        sent,
        said,
        focus,
        rolled,
        shows,
        order,
        set view(next) { view = next; },
        get view() { return view; },
        get refreshed() { return refreshed; },
        get composerSent() { return composerSent; },
        get redrawsSinceSent() { return redrawsSinceSent; },
        release: value => release(value),
    };
}

const texts = (node, selector) => node.querySelectorAll(selector).map(entry => entry.textContent);

describe('Boxes & Kitties talk labels', () => {
    test('name patience and every way a talk ends', () => {
        expect(labels.patienceLabel(2, 3)).toBe('Patience: 2 of 3');
        expect(labels.chipName({ text: 'Talk: Ada Marsh', npc: 'ada' })).toBe('Ada Marsh');
        expect(labels.chipName({ text: '', npc: 'ada' })).toBe('ada');
        expect(labels.talkVerb({ text: 'Talk: Ada Marsh' })).toBe('Talk');
        expect(labels.chipName({ text: 'Talk to Dr Peake', npc: 'peake' })).toBe('Dr Peake');
        expect(labels.talkVerb({ text: 'Talk to Dr Peake' })).toBe('Talk to');
        expect(labels.endedLine('patience', 'Ada')).toBe('Ada has had enough of talking.');
        expect(labels.endedLine('solved', 'Ada')).toBe('That settles it with Ada.');
        expect(labels.endedLine('left', 'Ada')).toBe('You say goodbye to Ada.');
        for (const text of [labels.patienceLabel(1, 5), labels.endedLine('patience', 'Ada'), labels.endedLine('solved', 'Ada'), labels.endedLine('left', 'Ada')]) {
            expect(text).not.toMatch(/\u2014/);
        }
    });
});

describe('Boxes & Kitties Talk row', () => {
    test('draws one 44 px chip per person, marks New, and locks the row on a pick', () => {
        const t = harness(viewOf({ mode: 'exploration' }));
        const picked = [];
        const talks = [
            { id: 't3s0k0', text: 'Talk: Ada Marsh', kind: 'talk', npc: 'ada', talk: { new: true } },
            { id: 't3s0k1', text: 'Talk: Martin', kind: 'talk', npc: 'martin', talk: { new: false } },
        ];
        const row = dom.mount(t.talk.row(talks, false, chip => picked.push(chip.id)));
        expect(row.className).toBe('bk-talk-row');
        expect(row.getAttribute('aria-label')).toBe('Talk');
        const chips = row.querySelectorAll('.bk-talk-chip');
        expect(chips.map(chip => chip.dataset.choiceId)).toEqual(['t3s0k0', 't3s0k1']);
        expect(texts(row, '.bk-talk-verb')).toEqual(['Talk', 'Talk']);
        expect(texts(row, '.bk-talk-who')).toEqual(['Ada Marsh', 'Martin']);
        expect(chips[0].querySelector('.bk-talk-tag[data-bk-tone="new"]').textContent).toBe('New');
        expect(chips[1].querySelector('.bk-talk-tag')).toBe(null);
        expect(chips[0].querySelector('.bk-talk-who').getAttribute('data-i18n-ignore')).toBe('true');
        chips[1].click();
        expect(picked).toEqual(['t3s0k1']);
        expect(chips.every(chip => chip.disabled)).toBe(true);
        expect(chips[1].dataset.bkState).toBe('chosen');
        const locked = t.talk.row(talks, true, () => picked.push('no'));
        locked.querySelector('.bk-talk-chip').click();
        expect(picked).toEqual(['t3s0k1']);
    });
});

describe('Boxes & Kitties conversation', () => {
    test('focuses the person, shows patience pips and at most four lines, Tell marked New, then Show an item and Leave', () => {
        const t = harness(viewOf({ patience: 2, max: 3 }));
        const node = t.draw();
        expect(node.querySelector('.bk-talk-who').textContent).toBe('Ada Marsh');
        const pips = node.querySelector('.bk-talk-pips');
        expect(pips.getAttribute('aria-label')).toBe('Patience: 2 of 3');
        expect(pips.querySelectorAll('span').map(pip => pip.dataset.bkOn)).toEqual(['true', 'true', 'false']);
        expect(node.querySelectorAll('[data-bk-lost]')).toHaveLength(0);
        const lines = node.querySelectorAll('.bk-talk-line');
        expect(lines.map(entry => entry.dataset.choiceId)).toEqual(['t3d0l0', 't3d0l1', 't3d0l2', 't3d0l3']);
        expect(lines[0].querySelector('.bk-talk-tag[data-bk-tone="new"]').textContent).toBe('New');
        expect(lines[1].querySelector('.bk-talk-tag')).toBe(null);
        expect(lines[3].querySelector('.bk-talk-tag').textContent).toBe('Banter');
        for (const entry of lines) expect(entry.querySelector('.bk-plaque-text').getAttribute('data-i18n-ignore')).toBe('true');
        // Only the checked line carries odds and a skill seal.
        expect(lines[2].querySelector('.bk-odds-exact').textContent).toBe('57%, Standard');
        expect(lines[2].querySelector('.bk-odds-formula').textContent).toBe('Roll 57 or under on d100');
        expect(lines[2].querySelector('.bk-pips')).not.toBe(null);
        expect(lines[1].querySelector('.bk-odds')).toBe(null);
        expect(texts(node, '.bk-talk-actions .bk-button')).toEqual(['Show an item', 'Leave']);
        expect(node.querySelector('.bk-talk-own .bk-act-speak-pill').disabled).toBe(false);
        expect(t.focus.at(-1)).toMatchObject({ role: 'npc', speakerId: 'ada', speakerName: 'Ada Marsh' });
        const focused = t.focus.length;
        t.draw();
        expect(t.focus).toHaveLength(focused);
    });

    test('a picked action shows at once with the reply pending, rolls, then takes the answer whole', async () => {
        const t = harness(viewOf());
        const node = t.draw();
        node.querySelector('[data-choice-id="t3d0l2"]').click();
        expect(t.sent).toEqual([{ seq: 20, choiceId: 't3d0l2' }]);
        expect(t.refreshed).toBe(1);
        const waiting = t.draw();
        expect(waiting.dataset.bkPending).toBe('true');
        expect(waiting.querySelector('.bk-talk-act').textContent).toBe('Press Ada Marsh for what they are not saying');
        expect(waiting.querySelector('.bk-spoken-line')).toBe(null);
        expect(waiting.querySelector('.bk-talk-wait').getAttribute('role')).toBe('status');
        expect(texts(waiting, '.bk-talk-wait span')[0]).toBe('Thinking');
        const states = waiting.querySelectorAll('.bk-talk-line').map(entry => entry.dataset.bkState);
        expect(states).toEqual(['locked', 'locked', 'chosen', 'locked']);
        expect(waiting.querySelectorAll('.bk-talk-line').every(entry => entry.disabled)).toBe(true);
        expect(waiting.querySelectorAll('.bk-talk-actions .bk-button').every(entry => entry.disabled)).toBe(true);
        expect(waiting.querySelector('.bk-talk-own .bk-act-speak-pill').disabled).toBe(true);
        // A second pick while waiting sends nothing.
        waiting.querySelector('[data-choice-id="t3d0l1"]').click();
        expect(t.sent).toHaveLength(1);
        const answered = viewOf({ seq: 24, patience: 2, lines: [{ topic: 'press', kind: 'ask', label: PRESS.text, reply: 'Ada glances round. \'The lamp was lit by someone else.\'', outcome: 'SUCCESS' }] }).state;
        t.release({ seq: 24, ruling: { turn: 3, roll: 31, target: 57, check: { die: 'd100', target: 57 } }, dialogue: { npc: 'ada', reply: { text: 'Ada glances round.' }, ended: null }, state: answered });
        await settle();
        expect(t.order).toEqual(['send', 'roll', 'apply']);
        expect(t.rolled[0].roll).toBe(31);
        expect(t.said).toEqual(['Ada glances round.']);
        const after = t.draw();
        expect(after.dataset.bkPending).toBe('false');
        expect(after.querySelector('.bk-talk-wait')).toBe(null);
        expect(after.querySelector('.bk-talk-log').getAttribute('data-i18n-ignore')).toBe('true');
        expect(texts(after, '.bk-bubble-name')).toEqual(['Ada Marsh']);
        expect(after.querySelector('.bk-talk-act').textContent).toBe(PRESS.text);
        expect(after.querySelectorAll('[data-bk-lost="true"]')).toHaveLength(1);
    });

    test('a quoted choice shows only its spoken words and an explicit line takes precedence', () => {
        const choice = { kind: 'ask', label: 'Ask Ada, “Is the lamp lit?”', reply: '*Ada shakes her head.* "No."' };
        const t = harness(viewOf({ lines: [choice] }));
        expect(t.draw().querySelector('.bk-spoken-line').textContent).toBe('‘Is the lamp lit?’');
        expect(t.draw().querySelector('.bk-talk-act')).toBe(null);
        expect(t.draw().querySelector('.bk-say').textContent).toBe('Ada shakes her head. "No."');
        t.view = viewOf({ lines: [{ ...choice, spoken: 'Can you see the lamp?' }] });
        expect(t.draw().querySelector('.bk-spoken-line').textContent).toBe('‘Can you see the lamp?’');
    });

    test('a failed send leaves the lines open again', async () => {
        const t = harness(viewOf());
        t.draw().querySelector('[data-choice-id="t3d0l1"]').click();
        t.release(null);
        await settle();
        expect(t.order).toEqual(['send']);
        const node = t.draw();
        expect(node.dataset.bkPending).toBe('false');
        expect(node.querySelectorAll('.bk-talk-line').every(entry => !entry.disabled)).toBe(true);
    });

    test('Show an item hands the person to the bag; a wrong show marks the lost pip and names the item', () => {
        const t = harness(viewOf({ patience: 3 }));
        t.draw().querySelector('.bk-talk-show').click();
        expect(t.shows.map(entry => entry.npc)).toEqual(['ada']);
        const end = t.shows[0].start('Tin of good biscuits');
        const waiting = t.draw();
        expect(waiting.querySelector('.bk-talk-act').textContent).toBe('Tin of good biscuits');
        expect(waiting.querySelector('.bk-talk-wait')).not.toBe(null);
        end({ seq: 23, result: { result: 'refused' }, state: viewOf({ seq: 23, patience: 2, lines: [{ topic: 'show', kind: 'show', label: '', reply: 'Ada shakes their head. \'That is no use to me.\'', outcome: null }] }).state });
        expect(t.order).toEqual(['apply']);
        const after = t.draw();
        expect(after.querySelector('.bk-talk-wait')).toBe(null);
        expect(after.querySelector('.bk-talk-act').textContent).toBe('Tin of good biscuits');
        expect(after.querySelector('.bk-say').textContent).toContain('That is no use to me.');
        const pips = after.querySelectorAll('.bk-talk-pips span');
        expect(pips.map(pip => [pip.dataset.bkOn, pip.dataset.bkLost ?? ''])).toEqual([['true', ''], ['true', ''], ['false', 'true']]);
        expect(after.querySelector('.bk-talk-pips').getAttribute('aria-label')).toBe('Patience: 2 of 3');
        // The mark stays for that exchange only.
        t.view = viewOf({ seq: 25, patience: 2, lines: [...t.view.state.adventure.talk.lines, { topic: 'banter-coat', kind: 'banter', label: 'Whisper', reply: 'That would explain the coat.', outcome: null }] });
        expect(t.draw().querySelectorAll('[data-bk-lost]')).toHaveLength(0);
    });

    test('Show an item waits for something carried', () => {
        const t = harness(viewOf({ inventory: [] }));
        expect(t.draw().querySelector('.bk-talk-show').disabled).toBe(true);
    });

    test('Leave and a typed line go through choose; a typed line clears the composer once answered', async () => {
        const t = harness(viewOf());
        t.draw().querySelector('.bk-talk-leave').click();
        expect(t.sent).toEqual([{ seq: 20, choiceId: 't3d0x' }]);
        expect(t.draw().querySelector('.bk-talk-act').textContent).toBe('Say goodbye to Ada Marsh');
        t.release({ seq: 21, dialogue: { npc: 'ada', reply: null, ended: 'left' }, state: viewOf({ seq: 21, mode: 'exploration', phase: 'narrating', lastTalk: { npc: 'ada', name: 'Ada Marsh', exchanges: 0, reason: 'left', lines: [] } }).state });
        await settle();
        expect(t.said).toEqual(['You say goodbye to Ada Marsh.']);
        // The turn may already be told, with no last talk left to name her.
        const told = harness(viewOf());
        told.draw().querySelector('.bk-talk-leave').click();
        told.release({ seq: 22, dialogue: { npc: 'ada', reply: null, ended: 'left' }, state: viewOf({ seq: 22, mode: 'exploration' }).state });
        await settle();
        expect(told.said).toEqual(['You say goodbye to Ada Marsh.']);
        const typed = harness(viewOf());
        typed.draw();
        const done = typed.talk.typed('I ask about the lamp');
        expect(typed.sent).toEqual([{ seq: 20, freeAction: 'I ask about the lamp' }]);
        expect(typed.draw().querySelector('.bk-spoken-line').textContent).toContain('I ask about the lamp');
        typed.release({ seq: 22, dialogue: { npc: 'ada', reply: { text: 'Ada Marsh does not follow.' }, ended: null }, state: viewOf({ seq: 22, patience: 2 }).state });
        expect(await done).toBe(true);
        expect(typed.composerSent).toBe(1);
        // The box is redrawn empty, so the words already sent cannot be sent again.
        expect(typed.redrawsSinceSent).toBeGreaterThan(0);
        const spoken = harness(viewOf());
        spoken.draw();
        const heard = spoken.talk.speak('Is the lamp lit?');
        expect(spoken.draw().querySelector('.bk-spoken-line').textContent).toBe('‘Is the lamp lit?’');
        spoken.release({ seq: 22, dialogue: { npc: 'ada', reply: { text: 'It is.' }, ended: null }, state: viewOf({ seq: 22 }).state });
        expect(await heard).toBe(true);
        expect(spoken.composerSent).toBe(1);
        expect(spoken.redrawsSinceSent).toBeGreaterThan(0);
        const failed = harness(viewOf());
        failed.draw();
        const nothing = failed.talk.typed('hello');
        failed.release(null);
        expect(await nothing).toBe(false);
        expect(failed.composerSent).toBe(0);
    });

    test('a talk ended by patience shows the last reply, empty pips and the end, with the table back in normal focus', () => {
        const t = harness(viewOf({ patience: 1, max: 3 }));
        t.draw();
        t.view = viewOf({
            seq: 30,
            mode: 'exploration',
            phase: 'narrating',
            lastTalk: { npc: 'ada', name: 'Ada Marsh', exchanges: 2, reason: 'patience', lines: [{ topic: 'lead-pz-1', kind: 'ask', label: 'Ask Ada Marsh what it would take', reply: 'Ada turns back to her paperwork.', outcome: null }] },
        });
        const node = t.draw();
        expect(node.dataset.bkEnded).toBe('patience');
        expect(node.querySelector('.bk-talk-end').textContent).toBe('Ada Marsh has had enough of talking.');
        expect(node.querySelectorAll('.bk-talk-pips span').map(pip => pip.dataset.bkOn)).toEqual(['false', 'false', 'false']);
        expect(node.querySelectorAll('[data-bk-lost="true"]')).toHaveLength(1);
        expect(node.querySelector('.bk-say').textContent).toContain('Ada turns back to her paperwork.');
        expect(node.querySelectorAll('.bk-talk-line, .bk-talk-actions')).toHaveLength(0);
        expect(t.focus.at(-1)).toBe(null);
        t.view = viewOf({ seq: 31, mode: 'exploration' });
        expect(t.draw()).toBe(null);
    });

    test('a Written reply that follows its line: the person thinks with the lines open, then the reply lands and is read out', async () => {
        const t = harness(viewOf());
        t.draw().querySelector('[data-choice-id="t3d0l1"]').click();
        const asked = { topic: 't3d0l1', kind: 'ask', label: 'Ask Ada Marsh what is going on here', reply: 'She shrugs at the paperwork.', outcome: null };
        const writing = viewOf({ seq: 22, patience: 2, lines: [asked] }).state;
        writing.adventure.writing = true;
        t.release({ seq: 22, ruling: null, dialogue: { npc: 'ada', reply: null, writing: true, ended: null }, state: writing });
        await settle();
        expect(t.said).toEqual(['']);
        const thinking = t.draw();
        expect(thinking.dataset.bkPending).toBe('false');
        expect(texts(thinking, '.bk-talk-wait span')[0]).toBe('Thinking');
        expect(thinking.querySelector('.bk-talk-act').textContent).toBe('Ask Ada Marsh what is going on here');
        expect(thinking.querySelector('.bk-say')).toBe(null);
        expect(thinking.querySelectorAll('.bk-talk-line').every(entry => !entry.disabled)).toBe(true);
        t.view = viewOf({ seq: 23, patience: 2, lines: [{ ...asked, reply: 'Ada taps the logbook. \'Nothing, and that is the trouble.\'' }] });
        const landed = t.draw();
        expect(landed.querySelector('.bk-talk-wait')).toBe(null);
        expect(landed.querySelector('.bk-say').textContent).toContain('Nothing, and that is the trouble.');
        expect(t.said.at(-1)).toBe('Ada taps the logbook. \'Nothing, and that is the trouble.\'');
        expect(t.focus.at(-1)).toMatchObject({ speakerId: 'ada', text: 'Ada taps the logbook. \'Nothing, and that is the trouble.\'' });
    });

    test('the line that ended a talk keeps its reply back until the Written one lands', () => {
        const t = harness(viewOf({ patience: 1, max: 3 }));
        t.draw();
        const ended = reply => {
            const view = viewOf({ seq: 30, mode: 'exploration', phase: 'narrating', lastTalk: { npc: 'ada', name: 'Ada Marsh', exchanges: 2, reason: 'patience', lines: [{ topic: 'lead-pz-1', kind: 'ask', label: 'Ask Ada Marsh what it would take', reply, outcome: null }] } });
            return view;
        };
        t.view = ended('Ada turns back to her paperwork.');
        t.view.state.adventure.writing = true;
        const waiting = t.draw();
        expect(waiting.querySelector('.bk-say')).toBe(null);
        expect(waiting.querySelector('.bk-talk-act').textContent).toBe('Ask Ada Marsh what it would take');
        expect(t.said).toEqual([]);
        t.view = ended('Ada sighs. \'Come back with proof.\'');
        expect(t.draw().querySelector('.bk-say').textContent).toContain('Come back with proof.');
        // The landed reply goes to the same live region as every other reply, once.
        expect(t.said).toEqual(['Ada sighs. \'Come back with proof.\'']);
        t.draw();
        expect(t.said).toHaveLength(1);
    });

    test('a closing line answered by a Written reply announces the goodbye, then the reply when it lands, even if it lands first', async () => {
        const closed = (reply, writing) => {
            const state = viewOf({ seq: 21, mode: 'exploration', phase: 'narrating', lastTalk: { npc: 'ada', name: 'Ada Marsh', exchanges: 1, reason: 'left', lines: [{ topic: 'leave', kind: 'leave', label: 'Say goodbye to Ada Marsh', reply, outcome: null }] } }).state;
            if (writing) state.adventure.writing = true;
            return state;
        };
        const t = harness(viewOf());
        t.draw().querySelector('.bk-talk-leave').click();
        t.release({ seq: 21, dialogue: { npc: 'ada', reply: null, writing: true, ended: 'left' }, state: closed('Ada nods.', true) });
        await settle();
        expect(t.said).toEqual(['You say goodbye to Ada Marsh.']);
        expect(t.draw().querySelector('.bk-say')).toBe(null);
        t.view = { ...t.view, state: closed('Ada lifts a hand. \'Mind the tide.\'', false) };
        expect(t.draw().querySelector('.bk-say').textContent).toContain('Mind the tide.');
        expect(t.said).toEqual(['You say goodbye to Ada Marsh.', 'Ada lifts a hand. \'Mind the tide.\'']);
        // A reply that landed before the choose answer came back is read out with
        // the goodbye in one message, so neither overwrites the other in the live region.
        const early = harness(viewOf());
        early.draw().querySelector('.bk-talk-leave').click();
        early.release({ seq: 22, dialogue: { npc: 'ada', reply: null, writing: true, ended: 'left' }, state: closed('Ada waves you off.', false) });
        await settle();
        expect(early.draw().querySelector('.bk-say').textContent).toContain('Ada waves you off.');
        expect(early.said).toEqual(['Ada waves you off. You say goodbye to Ada Marsh.']);
        early.draw();
        expect(early.said).toHaveLength(1);
    });

    test('styles the Talk heading as a legible themed card with border, accent rule, padding and wrapping', () => {
        const css = fs.readFileSync(new URL('../public/css/neconyan-boxes-and-kitties-play.css', import.meta.url), 'utf8');
        const headRule = css.match(/#bk-root \.bk-talk-head\s*\{([^}]*)\}/)?.[1] || '';
        expect(headRule).toMatch(/background:\s*var\(--bk-page\)/);
        expect(headRule).toMatch(/color:\s*var\(--bk-ink\)/);
        expect(headRule).toMatch(/border:\s*1px solid var\(--bk-rule\)/);
        expect(headRule).toMatch(/border-left:\s*3px solid var\(--bk-accent-line\)/);
        expect(headRule).toMatch(/padding:/);
        expect(headRule).toMatch(/border-radius:/);
        const whoRule = css.match(/#bk-root \.bk-talk-who\s*\{([^}]*)\}/)?.[1] || '';
        expect(whoRule).toMatch(/overflow-wrap:\s*anywhere/);
    });
});

describe('Boxes & Kitties bag Show for a person', () => {
    function bag(reply) {
        const posted = [];
        let refetched = 0;
        const view = viewOf();
        view.state.adventure.targets = { npcs: [{ id: 'ada', name: 'Ada Marsh' }], objects: [] };
        view.state.adventure.items = [{ key: 'tin-1', kind: 'gift', verbs: [{ id: 'show', enabled: true }] }];
        view.state.adventure.quick = { left: 1, max: 1 };
        const node = createItemBag({
            api: { call: async (method, path, body) => { posted.push({ method, path, body }); return reply; } },
            getView: () => view,
            onRefetch: async () => { refetched += 1; },
        });
        dom.mount(node.node);
        node.update(view);
        return { node, posted, get refetched() { return refetched; } };
    }

    test('one tap on an item shows it to the person and ends the wait with the answer', async () => {
        const b = bag({ seq: 21, result: { action: 'show', result: 'refused', line: 'Ada shakes her head.', effects: [] } });
        const calls = [];
        b.node.showTo('ada', name => {
            calls.push(['start', name]);
            return out => calls.push(['end', out?.seq, b.refetched]);
        });
        expect(b.node.node.querySelector('.bk-bag-prompt').textContent).toBe('Show it to Ada Marsh');
        expect(document.activeElement.dataset.bkKey).toBe('tin-1');
        b.node.node.querySelector('[data-bk-key="tin-1"]').click();
        await settle();
        expect(b.posted.map(entry => entry.body)).toEqual([expect.objectContaining({ seq: 20, verb: 'show', itemKey: 'tin-1', npc: 'ada' })]);
        expect(calls).toEqual([['start', 'Tin of good biscuits'], ['end', 21, 0]]);
        expect(b.refetched).toBe(1);
        expect(b.node.node.querySelector('.bk-bag-prompt')).toBe(null);
        expect(b.node.node.querySelector('.bk-bag-notice').textContent).toBe('Ada shakes her head.');
    });

    test('Cancel leaves the bag as it was', () => {
        const b = bag({});
        b.node.showTo('ada', () => () => {});
        b.node.node.querySelector('.bk-bag-ask .bk-bag-chip').click();
        expect(b.node.node.querySelector('.bk-bag-prompt')).toBe(null);
        expect(b.posted).toEqual([]);
    });
});
