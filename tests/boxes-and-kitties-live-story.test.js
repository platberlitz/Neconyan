/* global globalThis, document */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';

import { installFakeDom } from './boxes-and-kitties-fake-dom.js';

// Wave 3 audit, group 5: live story rendering, page focus, translation scope,
// reconnection and paging of the Story Log and the Hall of Records.

const CID = 'abcdefghijklmnopqrst';
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function makeView(state = {}) {
    return {
        id: CID,
        gm: { id: 'miso', displayName: 'Miso', sprites: { neutral: 'img/boxes-and-kitties/gms/miso/neutral.webp' } },
        persona: { name: 'Wren' },
        state: {
            seq: 5,
            status: 'active',
            phase: 'narrating',
            turn: 3,
            character: { name: 'Wren' },
            party: [],
            npcs: [{ id: 'npc-mira', name: 'Mira', role: 'Harbourmaster' }],
            cast: [{ id: 'npc-mira', name: 'Mira', role: 'Harbourmaster' }],
            opening: { text: 'Rain on the dock.', lines: [{ tag: 'narrate', text: 'Rain on the dock.' }] },
            turns: [],
            ...state,
        },
    };
}

const turnOf = (n, lines = [{ tag: 'narrate', text: `Turn ${n} passes.` }]) => ({ n, lines, narration: `Turn ${n} passes.` });

let live;
let pagesMod;
let scroll;
let relog;
let pagerMod;
let hallMod;
let controls;
let session;
let apiMod;
let ui;

beforeAll(async () => {
    installFakeDom();
    live = await import('../public/scripts/boxes-and-kitties/components/live-story.js');
    pagesMod = await import('../public/scripts/boxes-and-kitties/views/story-pages.js');
    scroll = await import('../public/scripts/boxes-and-kitties/views/story-scroll.js');
    relog = await import('../public/scripts/boxes-and-kitties/views/relog.js');
    pagerMod = await import('../public/scripts/boxes-and-kitties/components/pager.js');
    hallMod = await import('../public/scripts/boxes-and-kitties/views/hall.js');
    controls = await import('../public/scripts/boxes-and-kitties/components/story-controls.js');
    session = await import('../public/scripts/boxes-and-kitties/session.js');
    apiMod = await import('../public/scripts/boxes-and-kitties/api.js');
    ui = await import('../public/scripts/boxes-and-kitties/ui.js');
});

beforeEach(() => {
    const document = installFakeDom();
    // Comic cues on, so tone changes show as cues.
    document.body.append(ui.h('div', { id: 'bk-root', dataset: { bkComicCues: 'on' } }));
});

function liveController(view, extra = {}) {
    return live.createLiveStoryController({ getView: () => view, ...extra });
}

function buildArgs(view, extra = {}) {
    return {
        view, state: view.state, battle: null, battleView: null, isOpeningWaiting: false, pendingRuling: null,
        shortReport: false, tray: () => null, names: {}, rolledShown: 0, setRolledShown() {}, allBeats: [], ...extra,
    };
}

function streamLine(ctrl, beatIndex, head, text, done = true) {
    ctrl.apply({ type: 'beat-start', beatIndex, ...head });
    ctrl.apply({ type: 'story-chunk', beatIndex, fullText: text });
    if (done) ctrl.apply({ type: 'beat-end', beatIndex, text });
}

describe('P1-30 asides keep their box in Live Scroll, Scroll and the Story Log', () => {
    test('a live aside in Scroll is one labelled note holding the one live text node, across re-renders', () => {
        const view = makeView();
        const ctrl = liveController(view);
        ctrl.apply({ type: 'story-start' });
        streamLine(ctrl, 0, { tag: 'say', speaker: 'npc-mira', expression: 'grim' }, '"Keep low."');
        streamLine(ctrl, 1, { tag: 'aside', speaker: 'npc-mira', speakerName: 'Mira' }, 'She is lying.', false);
        const first = ctrl.scrollNodes();
        const notes = first.querySelectorAll('aside.bk-aside-box[role="note"]');
        expect(notes).toHaveLength(1);
        expect(notes[0].getAttribute('aria-label')).toBe('Aside from Mira');
        const liveNode = notes[0].querySelector('[data-bk-beat-index="1"]');
        expect(liveNode).not.toBeNull();
        expect(first.querySelectorAll('.bk-bubble')).toHaveLength(2);

        // A flow change or re-render moves the same nodes into a fresh wrapper.
        const pages = ctrl.buildPages(buildArgs(view));
        expect(pages.pages[1].node.querySelectorAll('aside.bk-aside-box')).toHaveLength(1);
        const again = ctrl.scrollNodes();
        expect(again.querySelectorAll('aside.bk-aside-box')).toHaveLength(1);
        expect(again.querySelectorAll('.bk-bubble')).toHaveLength(2);
        expect(again.querySelector('aside.bk-aside-box [data-bk-beat-index="1"]')).toBe(liveNode);

        // A replacement under the same header keeps the node and its box.
        ctrl.apply({ type: 'beat-replace', beatIndex: 1, tag: 'aside', speaker: 'npc-mira', speakerName: 'Mira', expression: 'neutral', fullText: 'She is lying, plainly.' });
        const third = ctrl.scrollNodes();
        expect(third.querySelectorAll('aside.bk-aside-box .bk-bubble-text')).toHaveLength(1);
        expect(third.querySelector('aside.bk-aside-box .bk-bubble-text').textContent).toBe('She is lying, plainly.');
    });

    test('settled Scroll and the Story Log draw the opening and turn asides in the same box', () => {
        const aside = { tag: 'aside', speaker: 'npc-mira', text: 'Mira counts the coins twice.' };
        const view = makeView({
            phase: 'awaiting-choice',
            opening: { text: 'Rain.', lines: [{ tag: 'narrate', text: 'Rain.' }, aside] },
            turns: [turnOf(1, [{ tag: 'narrate', text: 'The bell rings.' }, aside])],
        });
        const story = ui.h('section');
        scroll.renderScrollStory({
            story, scroller: ui.h('div'), view, names: {}, speaker: null, battleView: null, pendingRuling: null,
            rolledShown: 0, setRolledShown() {}, clearPending() {}, isOpeningWaiting: false,
        });
        expect(story.querySelectorAll('aside.bk-aside-box[role="note"]')).toHaveLength(2);

        const { dialog } = relog.openRelog({ view, names: {}, root: document.body });
        expect(dialog.querySelectorAll('aside.bk-aside-box[role="note"]')).toHaveLength(2);
        expect(dialog.querySelector('aside.bk-aside-box').getAttribute('aria-label')).toBe('Aside from Mira');
    });
});

describe('P1-31 in-place corrections match a fresh render', () => {
    function lastStory(beats) {
        const view = makeView();
        const ctrl = liveController(view);
        ctrl.apply({ type: 'story-snapshot', beats: beats.map((beat, beatIndex) => ({ beatIndex, done: true, ...beat })) });
        return { ctrl, pages: ctrl.buildPages(buildArgs(view)).pages };
    }

    test('rewriting the line before an aside updates its context copy, quotes and comic cue', () => {
        const view = makeView();
        const ctrl = liveController(view);
        ctrl.apply({ type: 'story-start' });
        streamLine(ctrl, 0, { tag: 'say', speaker: 'npc-mira', expression: 'grim' }, '"Keep your lamp low."');
        streamLine(ctrl, 1, { tag: 'aside', speaker: 'npc-mira', speakerName: 'Mira' }, 'She means it.');
        const { pages } = ctrl.buildPages(buildArgs(view));
        const main = pages[0].node.querySelector('.bk-bubble');
        expect(main.querySelector('.bk-bubble-text').textContent).toBe('\u2018Keep your lamp low.\u2019');
        const toneBefore = main.dataset.bkTone;

        ctrl.apply({ type: 'beat-replace', beatIndex: 0, tag: 'say', speaker: 'npc-mira', speakerName: '', expression: 'grim', fullText: '"Run! Now!"' });
        const context = pages[1].node.querySelector('[data-bk-context="true"] .bk-bubble-text');
        expect(context.textContent).toBe('\u2018Run! Now!\u2019');
        expect(pages[0].node.querySelector('.bk-bubble')).toBe(main);
        expect(main.querySelector('.bk-bubble-text').textContent).toBe('\u2018Run! Now!\u2019');

        const fresh = lastStory([{ tag: 'say', speaker: 'npc-mira', expression: 'grim', text: '"Run! Now!"' }]).pages[0].node.querySelector('.bk-bubble');
        expect(main.dataset.bkTone).toBe(fresh.dataset.bkTone);
        expect(main.dataset.bkLineTone).toBe(fresh.dataset.bkLineTone);
        expect(main.dataset.bkTone).not.toBe(toneBefore);
        expect(main.querySelectorAll('.bk-bubble-cue')).toHaveLength(fresh.querySelectorAll('.bk-bubble-cue').length);
        expect(main.querySelector('.bk-bubble-cue')?.dataset.bkCue).toBe(fresh.querySelector('.bk-bubble-cue')?.dataset.bkCue);
    });

    test('a name-only change and an explicitly cleared expression redraw the header like a snapshot', () => {
        const view = makeView();
        const ctrl = liveController(view);
        ctrl.apply({ type: 'story-start' });
        streamLine(ctrl, 0, { tag: 'say', speaker: 'npc-mira', speakerName: 'Mira', expression: 'grim' }, '"Hold."');
        const before = ctrl.entries()[0].node;
        ctrl.apply({ type: 'beat-replace', beatIndex: 0, tag: 'say', speaker: 'npc-mira', speakerName: 'Old Mira', expression: 'grim', fullText: '"Hold."' });
        const renamed = ctrl.entries()[0].node;
        expect(renamed).not.toBe(before);
        expect(renamed.querySelector('.bk-bubble-name').textContent).toBe('Old Mira');
        expect(renamed.querySelector('.bk-bubble-expr').textContent).toBe('Grim');

        ctrl.apply({ type: 'beat-replace', beatIndex: 0, tag: 'say', speaker: 'npc-mira', speakerName: 'Old Mira', expression: '', fullText: '"Hold."' });
        const cleared = ctrl.entries()[0];
        expect(cleared.beat.expression).toBe('neutral');
        expect(cleared.node.querySelector('.bk-bubble-expr')).toBeNull();
        const snap = lastStory([{ tag: 'say', speaker: 'npc-mira', speakerName: 'Old Mira', expression: '', text: '"Hold."' }]).ctrl.entries()[0];
        expect(snap.beat.expression).toBe(cleared.beat.expression);
        expect(snap.node.querySelector('.bk-bubble-head').textContent).toBe(cleared.node.querySelector('.bk-bubble-head').textContent);
    });
});

describe('P1-32 the page being read owns the stage speaker', () => {
    function setup() {
        const view = makeView();
        const ctrl = liveController(view);
        const seen = [];
        const story = pagesMod.createStoryPages({ choicesBox: ui.h('div'), onBeatChange: (beat, kind) => seen.push({ beat, kind }) });
        const render = () => story.render({
            view, names: {}, pendingRuling: null, rolledShown: 0, setRolledShown() {}, clearPending() {},
            isOpeningWaiting: false, hasChoices: false, liveStory: ctrl,
        });
        return { ctrl, story, seen, render };
    }

    test('each late picture can refit the phone pages once, even after another picture loads', async () => {
        const { innerWidth, innerHeight, getComputedStyle } = globalThis;
        Object.assign(globalThis, {
            innerWidth: 393,
            innerHeight: 852,
            getComputedStyle: () => ({ fontSize: '16px', getPropertyValue: () => '' }),
        });
        document.getElementById('bk-root').dataset.bkDevice = 'phone';
        const { ctrl, story, seen, render } = setup();
        try {
            ctrl.apply({ type: 'story-start' });
            streamLine(ctrl, 0, { tag: 'narrate' }, 'The bell tolls.');
            render();
            await flush();
            const track = story.pager.track;
            const load = source => {
                const image = ui.h('img', { src: source });
                image.currentSrc = source;
                track.children[0].append(image);
                track.dispatch('load', { target: image });
            };
            const before = seen.length;
            load('/first.webp');
            expect(seen).toHaveLength(before + 1);
            load('/second.webp');
            expect(seen).toHaveLength(before + 2);
            load('/first.webp');
            load('/second.webp');
            expect(seen).toHaveLength(before + 2);
            expect(story.pager.index()).toBe(0);
        } finally {
            story.destroy();
            Object.assign(globalThis, { innerWidth, innerHeight, getComputedStyle });
        }
    });

    test.each([['once', ''], ['twice, down to one row', 'row']])('the waiting card gives way %s before a phone page does, and a long live line keeps its first words', async (_times, given) => {
        const { innerWidth, innerHeight, getComputedStyle } = globalThis;
        Object.assign(globalThis, {
            innerWidth: 393,
            innerHeight: 852,
            getComputedStyle: () => ({ fontSize: '16px', getPropertyValue: () => '' }),
        });
        document.getElementById('bk-root').dataset.bkDevice = 'phone';
        await import('../public/scripts/boxes-and-kitties/components/page-fit.js');
        const card = ui.h('div', { class: 'bk-working' });
        // The card leaves room for five characters until it has given way as far as needed, and then for forty.
        const create = document.createElement;
        document.createElement = tag => {
            const node = create(tag);
            Object.defineProperty(node, 'clientHeight', { get: () => (card.dataset.bkTight === given ? 40 : 5) });
            Object.defineProperty(node, 'scrollHeight', {
                get: () => node.querySelectorAll('.bk-bubble-text').reduce((length, line) => length + line.textContent.length, 0),
            });
            return node;
        };
        const view = makeView();
        const ctrl = liveController(view);
        const story = pagesMod.createStoryPages({ choicesBox: ui.h('div'), kittyless: false });
        const line = 'Lanterns swing over the wet stones while the rain taps at the awning and the bell tolls twice.';
        const shown = () => [...story.pager.track.children].map(slide => slide.querySelector('.bk-bubble-text')?.textContent.trim()).join(' ');
        const render = () => story.render({
            view, names: {}, pendingRuling: null, rolledShown: 0, setRolledShown() {}, clearPending() {},
            isOpeningWaiting: false, hasChoices: false, liveStory: ctrl, workingNode: card,
        });
        try {
            ctrl.apply({ type: 'story-start' });
            streamLine(ctrl, 0, { tag: 'narrate' }, line);
            render();
            await flush();
            expect(card.dataset.bkTight).toBe(given);
            expect(story.pager.count()).toBeGreaterThan(1);
            expect([...story.pager.track.children].some(slide => slide.className.includes('full-content'))).toBe(false);
            expect(shown()).toBe(line);
            // Fitting the same words again starts from the whole line, not from what the last page shows.
            render();
            expect(shown()).toBe(line);
        } finally {
            story.destroy();
            Object.assign(globalThis, { innerWidth, innerHeight, getComputedStyle });
        }
    });

    test('a finished turn that is slow to lay out is measured piece by piece, and what was read stays until it is ready', async () => {
        const { innerWidth, innerHeight, getComputedStyle } = globalThis;
        Object.assign(globalThis, { innerWidth: 393, innerHeight: 852, getComputedStyle: () => ({ fontSize: '16px', getPropertyValue: () => '' }) });
        document.getElementById('bk-root').dataset.bkDevice = 'phone';
        await import('../public/scripts/boxes-and-kitties/components/page-fit.js');
        const create = document.createElement;
        document.createElement = tag => {
            const node = create(tag);
            Object.defineProperty(node, 'clientHeight', { get: () => 60 });
            Object.defineProperty(node, 'scrollHeight', { get: () => node.querySelectorAll('.bk-bubble-text').reduce((length, line) => length + line.textContent.length, 0) });
            return node;
        };
        const view = makeView();
        const ctrl = liveController(view);
        const story = pagesMod.createStoryPages({ choicesBox: ui.h('div', {}, [ui.h('button', { type: 'button', text: 'Go in' })]), kittyless: false });
        const shared = { view, names: {}, pendingRuling: null, rolledShown: 0, setRolledShown() {}, clearPending() {}, isOpeningWaiting: false };
        const words = () => story.pager.track.querySelectorAll('.bk-bubble-text').map(line => line.textContent.trim());
        // Each look at the clock is 200 ms later, as on a slow phone.
        let time = 0;
        const clock = jest.spyOn(performance, 'now').mockImplementation(() => time += 200);
        try {
            ctrl.apply({ type: 'story-start' });
            streamLine(ctrl, 0, { tag: 'narrate' }, 'The latch is wet.', false);
            story.render({ ...shared, hasChoices: false, liveStory: ctrl });
            await flush();
            story.render({ ...shared, hasChoices: false, liveStory: ctrl });
            const reading = words();
            expect(reading).toEqual(['The latch is wet.']);
            view.state.phase = 'awaiting-choice';
            view.state.turns = [turnOf(3, [{ tag: 'narrate', text: 'The latch is wet.' }, { tag: 'narrate', text: 'The gate opens.' }])];
            story.render({ ...shared, hasChoices: true });
            expect(words()).toEqual(reading);
            // Another redraw meanwhile does not show a half-finished turn either.
            story.render({ ...shared, hasChoices: true });
            expect(words()).toEqual(reading);
            for (let i = 0; i < 6; i += 1) await flush();
            expect(words()).toEqual(['The latch is wet.', 'The gate opens.']);
            expect(story.pager.track.querySelectorAll('.bk-page--choices')).toHaveLength(1);
        } finally {
            clock.mockRestore();
            story.destroy();
            document.createElement = create;
            Object.assign(globalThis, { innerWidth, innerHeight, getComputedStyle });
        }
    });

    test('words read beside a ruling are followed when the page splits, and a ruling waiting for them stays', async () => {
        const { innerWidth, innerHeight, getComputedStyle } = globalThis;
        Object.assign(globalThis, { innerWidth: 393, innerHeight: 852, getComputedStyle: () => ({ fontSize: '16px', getPropertyValue: () => '' }) });
        document.getElementById('bk-root').dataset.bkDevice = 'phone';
        await import('../public/scripts/boxes-and-kitties/components/page-fit.js');
        // A ruling takes twenty characters of the page's room.
        let room = 60;
        const create = document.createElement;
        document.createElement = tag => {
            const node = create(tag);
            Object.defineProperty(node, 'clientHeight', { get: () => room });
            Object.defineProperty(node, 'scrollHeight', {
                get: () => node.querySelectorAll('.bk-bubble-text').reduce((length, line) => length + line.textContent.length, 0) + (node.querySelector('.bk-ruling') ? 20 : 0),
            });
            return node;
        };
        const view = makeView();
        const ctrl = liveController(view);
        const story = pagesMod.createStoryPages({ choicesBox: ui.h('div'), kittyless: false });
        const line = 'The brass latch is wet.';
        const render = n => story.render({
            view, names: {}, pendingRuling: { n, roll: 12, target: 10, skill: 'wits', outcome: 'success' }, rolledShown: 0, setRolledShown() {}, clearPending() {},
            isOpeningWaiting: false, hasChoices: false, liveStory: ctrl,
        });
        const open = () => story.pager.current().node;
        const sees = () => ({ ruling: Boolean(open().querySelector('.bk-ruling')), words: (open().querySelector('.bk-bubble-text')?.textContent || '').trim() });
        try {
            ctrl.apply({ type: 'story-start' });
            render(90);
            await flush();
            expect(sees()).toEqual({ ruling: true, words: '' });
            // The first words arrive beside the ruling, and then the page loses the room for both.
            streamLine(ctrl, 0, { tag: 'narrate' }, line, false);
            render(90);
            expect(sees()).toEqual({ ruling: true, words: line });
            room = 30;
            render(90);
            expect(sees()).toEqual({ ruling: false, words: line });
            // Another layout keeps them, and so does one that has room for both again.
            render(90);
            expect(sees()).toEqual({ ruling: false, words: line });
            room = 60;
            render(90);
            expect(sees()).toEqual({ ruling: true, words: line });
            // A second attempt takes the words away and brings them back on a page of their own.
            room = 30;
            render(90);
            ctrl.apply({ type: 'story-reset' });
            render(90);
            expect(sees()).toEqual({ ruling: true, words: '' });
            streamLine(ctrl, 0, { tag: 'narrate' }, line, false);
            render(90);
            expect(sees()).toEqual({ ruling: false, words: line });
            // Someone who goes back to the ruling stays there.
            story.pager.prev();
            render(90);
            expect(sees()).toEqual({ ruling: true, words: '' });
            // Words that never shared the page do not take the next ruling away.
            ctrl.apply({ type: 'story-start' });
            render(91);
            streamLine(ctrl, 0, { tag: 'narrate' }, line, false);
            render(91);
            expect(sees()).toEqual({ ruling: true, words: '' });
        } finally {
            document.createElement = create;
            story.destroy();
            Object.assign(globalThis, { innerWidth, innerHeight, getComputedStyle });
        }
    });

    test('a notice keeps its place while the words fit, and gives way when they do not', async () => {
        const { innerWidth, innerHeight, getComputedStyle } = globalThis;
        Object.assign(globalThis, { innerWidth: 393, innerHeight: 852, getComputedStyle: () => ({ fontSize: '16px', getPropertyValue: () => '' }) });
        document.getElementById('bk-root').dataset.bkDevice = 'phone';
        await import('../public/scripts/boxes-and-kitties/components/page-fit.js');
        const notice = ui.h('div', { class: 'bk-table-notice' });
        let ordinary = 40;
        const create = document.createElement;
        document.createElement = tag => {
            const node = create(tag);
            Object.defineProperty(node, 'clientHeight', { get: () => ('bkTight' in notice.dataset ? 40 : ordinary) });
            Object.defineProperty(node, 'scrollHeight', {
                get: () => node.querySelectorAll('.bk-bubble-text').reduce((length, line) => length + line.textContent.length, 0),
            });
            return node;
        };
        const view = makeView();
        const ctrl = liveController(view);
        const story = pagesMod.createStoryPages({ choicesBox: ui.h('div'), kittyless: false });
        const render = () => story.render({
            view, names: {}, pendingRuling: null, rolledShown: 0, setRolledShown() {}, clearPending() {},
            isOpeningWaiting: false, hasChoices: false, liveStory: ctrl, notice,
        });
        const full = () => [...story.pager.track.children].some(slide => slide.className.includes('full-content'));
        try {
            ctrl.apply({ type: 'story-start' });
            streamLine(ctrl, 0, { tag: 'narrate' }, 'Lanterns swing over the wet stones while the rain taps at the awning.');
            notice.append(ui.h('p', { text: 'No connection.' }));
            render();
            await flush();
            expect('bkTight' in notice.dataset).toBe(false);
            ordinary = 5;
            render();
            expect('bkTight' in notice.dataset).toBe(true);
            expect(full()).toBe(false);
            // Another notice, or none, is tried in the ordinary place first.
            ordinary = 40;
            notice.replaceChildren();
            render();
            expect('bkTight' in notice.dataset).toBe(false);
        } finally {
            story.destroy();
            Object.assign(globalThis, { innerWidth, innerHeight, getComputedStyle });
        }
    });

    test('swiping back to the first speaker holds while the second keeps talking, in both directions', () => {
        const { ctrl, story, seen, render } = setup();
        ctrl.apply({ type: 'story-start' });
        streamLine(ctrl, 0, { tag: 'narrate' }, 'The bell tolls.');
        render();
        streamLine(ctrl, 1, { tag: 'say', speaker: 'npc-mira', expression: 'grim' }, '"Who rang it?"', false);
        render();
        expect(story.pager.index()).toBe(0);
        expect(seen.at(-1).beat.role).toBe('gm');

        // New chunks for Mira while the reader stays on the narration page.
        ctrl.apply({ type: 'story-chunk', beatIndex: 1, fullText: '"Who rang it? Speak!"' });
        expect(seen.at(-1).beat.role).toBe('gm');
        story.next();
        expect(seen.at(-1).beat.speakerId).toBe('npc-mira');

        // Reading Mira while the GM narrates on: the stage keeps Mira.
        streamLine(ctrl, 2, { tag: 'narrate' }, 'Nobody answers.', false);
        render();
        expect(story.pager.index()).toBe(1);
        expect(seen.at(-1).beat.speakerId).toBe('npc-mira');
        story.prev();
        expect(seen.at(-1).beat.role).toBe('gm');
        story.destroy();
    });

    test('drawing the same page again keeps the reader\'s place on it', () => {
        const { ctrl, story, render } = setup();
        ctrl.apply({ type: 'story-start' });
        streamLine(ctrl, 0, { tag: 'narrate' }, 'The bell tolls.');
        render();
        const page = () => story.element.querySelector('.bk-page');
        const before = page();
        before.scrollTop = 60;
        render();
        expect(page()).not.toBe(before);
        expect(page().scrollTop).toBe(60);
        story.destroy();
    });

    test('Scroll publishes the newest live line, the last settled line, or nothing', () => {
        const args = { scroller: ui.h('div'), names: {}, speaker: null, battleView: null, pendingRuling: null, rolledShown: 0, setRolledShown() {}, clearPending() {}, isOpeningWaiting: false };
        const settled = makeView({ phase: 'awaiting-choice', opening: null, turns: [turnOf(1, [{ tag: 'narrate', text: 'Dusk.' }, { tag: 'say', speaker: 'npc-mira', text: '"Late."' }])] });
        expect(scroll.renderScrollStory({ ...args, story: ui.h('section'), view: settled }).speakerId).toBe('npc-mira');
        const empty = makeView({ phase: 'awaiting-choice', opening: null, turns: [] });
        expect(scroll.renderScrollStory({ ...args, story: ui.h('section'), view: empty })).toBeNull();
        const writing = makeView({ phase: 'narrating', opening: null, turns: settled.state.turns });
        const ctrl = liveController(writing);
        ctrl.apply({ type: 'story-start' });
        streamLine(ctrl, 0, { tag: 'narrate' }, 'Night falls.', false);
        expect(scroll.renderScrollStory({ ...args, story: ui.h('section'), view: writing, liveStory: ctrl }).role).toBe('gm');
    });

    test('the table takes the speaker from the pager and from Scroll, never from the latest chunk', () => {
        const table = fs.readFileSync(new URL('../public/scripts/boxes-and-kitties/views/table.js', import.meta.url), 'utf8');
        expect(table).toContain('onBeatChange: showBeat');
        expect(table).toContain('showBeat(scrollModule.renderScrollStory(');
        expect(table).not.toContain('stageBeat');
    });
});

describe('P1-34 reconnection never revives a finished scene', () => {
    test('the live story clears the table prop on start, reset and an empty snapshot', () => {
        const props = [];
        const ctrl = liveController(makeView(), { onProp: prop => props.push(prop?.id ?? null) });
        ctrl.apply({ type: 'story-prop', prop: { id: 'lamp' } });
        ctrl.apply({ type: 'story-start' });
        ctrl.apply({ type: 'story-prop', prop: { id: 'key' } });
        ctrl.apply({ type: 'story-reset' });
        ctrl.apply({ type: 'story-prop', prop: { id: 'map' } });
        ctrl.apply({ type: 'story-snapshot', beats: [] });
        ctrl.apply({ type: 'story-snapshot', beats: [], prop: { id: 'coin' } });
        expect(props).toEqual(['lamp', null, 'key', null, 'map', null, 'coin']);
    });

    describe('session', () => {
        let sources;
        class FakeSource {
            constructor(url) {
                this.url = url;
                this.listeners = {};
                sources.push(this);
            }
            addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
            emit(name, data, id = '') { for (const fn of this.listeners[name] || []) fn({ data: JSON.stringify(data), lastEventId: String(id) }); }
            close() { this.closed = true; }
        }
        const viewAt = (seq, label) => ({ state: { seq, phase: 'awaiting-choice', status: 'active' }, storyteller: { progress: { label } } });

        beforeEach(() => {
            sources = [];
            globalThis.EventSource = FakeSource;
            jest.useFakeTimers();
        });
        afterEach(() => {
            jest.useRealTimers();
            delete globalThis.EventSource;
        });

        test('drops a late poll and an older state before any callback', async () => {
            const polls = [];
            const api = { streamUrl: () => '/stream', campaign: jest.fn(() => new Promise(resolve => polls.push(resolve))) };
            const seqs = [];
            const progress = [];
            const follower = session.followCampaign(api, CID, {
                onView: view => seqs.push(view.state.seq),
                onProgress: value => progress.push(value?.label ?? null),
            });
            const [stream] = sources;
            stream.emit('state', { view: viewAt(5, 'a') }, 10);
            follower.poke();
            jest.advanceTimersByTime(1500);
            expect(polls).toHaveLength(1);
            stream.emit('state', { view: viewAt(6, 'b') }, 11);
            polls[0](viewAt(6, 'stale poll'));
            await Promise.resolve();
            await Promise.resolve();
            stream.emit('state', { view: viewAt(4, 'old') }, 12);
            expect(seqs).toEqual([5, 6]);
            expect(progress).toEqual(['a', 'b']);

            follower.poke();
            jest.advanceTimersByTime(1500);
            polls[1](viewAt(7, 'c'));
            await Promise.resolve();
            await Promise.resolve();
            expect(seqs).toEqual([5, 6, 7]);
            expect(progress).toEqual(['a', 'b', 'c']);
            follower.close();
        });
    });
});

describe('P2-06 inactive pages leave the keyboard order', () => {
    test('only the active page is focusable, and focus moves off a page as it is left', () => {
        const items = [0, 1, 2].map(i => ({ label: `Page ${i + 1}`, node: ui.h('div', {}, [ui.h('button', { type: 'button', class: `bk-b${i}`, text: `B${i}` })]) }));
        const pager = pagerMod.createPager({ label: 'Test pages', items });
        document.body.append(pager.element);
        const slides = () => pager.track.children;
        const control = i => slides()[i].querySelector('button');
        expect(slides().map(slide => slide.inert)).toEqual([false, true, true]);
        expect(slides().map(slide => slide.getAttribute('aria-hidden'))).toEqual(['false', 'true', 'true']);

        control(0).focus();
        expect(document.activeElement).toBe(control(0));
        pager.next();
        expect(slides().map(slide => slide.inert)).toEqual([true, false, true]);
        expect(document.activeElement).toBe(pager.track);
        control(0).focus();
        expect(document.activeElement).toBe(pager.track);
        control(1).focus();
        expect(document.activeElement).toBe(control(1));

        // A tap and then a scroll with no swipe (WebKit re-snapping after a layout change) keeps the page.
        pager.track.dispatch('touchstart');
        pager.track.dispatch('pointerdown');
        pager.track.dispatch('touchend');
        pager.track.scrollLeft = 0;
        pager.track.dispatch('scrollend');
        expect(pager.index()).toBe(1);
        expect(pager.track.scrollLeft).toBe(pager.track.clientWidth);

        // A swipe settles on page 3.
        pager.track.dispatch('touchmove');
        pager.track.scrollLeft = 2 * pager.track.clientWidth;
        pager.track.dispatch('scrollend');
        expect(pager.index()).toBe(2);
        expect(document.activeElement).toBe(pager.track);
        expect(slides().map(slide => slide.inert)).toEqual([true, true, false]);

        // Focus on a navigation control stays put when the page turns.
        pager.prevButton.focus();
        pager.prev();
        expect(document.activeElement).toBe(pager.prevButton);
        expect(slides()[1].inert).toBe(false);
        pager.destroy();
    });
});

describe('P1-72 translation skips names and story text only', () => {
    const ignored = node => Boolean(node.closest('[data-i18n-ignore]'));

    test('story pages keep the navigation translatable and the beats protected', () => {
        const view = makeView({ phase: 'awaiting-choice', turns: [turnOf(1, [{ tag: 'say', speaker: 'npc-mira', text: '"Home."' }])] });
        const choicesBox = ui.h('div', {}, [ui.h('button', { type: 'button', text: 'Choices' })]);
        const story = pagesMod.createStoryPages({ choicesBox });
        story.render({ view, names: {}, pendingRuling: null, rolledShown: 0, setRolledShown() {}, clearPending() {}, isOpeningWaiting: false, hasChoices: true });
        expect(ignored(story.pager.prevButton)).toBe(false);
        expect(ignored(story.pager.nextButton)).toBe(false);
        expect(ignored(story.element.querySelector('.bk-relog-btn'))).toBe(false);
        expect(ignored(choicesBox)).toBe(false);
        const bubbles = story.element.querySelectorAll('.bk-bubble');
        expect(bubbles.length).toBeGreaterThan(0);
        expect(bubbles.every(ignored)).toBe(true);
        story.destroy();
        const table = fs.readFileSync(new URL('../public/scripts/boxes-and-kitties/views/table.js', import.meta.url), 'utf8');
        expect(table).toMatch(/h\('section', \{ class: 'bk-story', 'aria-label': 'Story', 'aria-live': 'polite' \}\)/);
    });

    test('Scroll protects every story entry, including the player\'s own words', () => {
        const view = makeView({ phase: 'awaiting-choice', turns: [{ ...turnOf(1, [{ tag: 'narrate', text: 'Home.' }]), spoken: 'Rose, wait!' }] });
        const story = ui.h('section');
        scroll.renderScrollStory({
            story, scroller: ui.h('div'), view, names: {}, speaker: { name: 'Wren' }, battleView: null, pendingRuling: null,
            rolledShown: 0, setRolledShown() {}, clearPending() {}, isOpeningWaiting: false,
        });
        expect(story.querySelectorAll('.bk-entry').every(ignored)).toBe(true);
        expect(story.querySelectorAll('.bk-bubble').every(ignored)).toBe(true);
    });

    test('the Hall protects campaign and Chronicle names, not its captions', () => {
        const hall = hallMod.renderHall({
            overview: { active: [{ id: CID, title: 'Home', turn: 2 }], parked: [] },
            archive: { items: [{ id: 'bcdefghijklmnopqrstu', title: 'Rose' }], cursor: '1' },
            actions: { openChronicle() {}, openCampaign() {}, moreArchive: () => Promise.resolve(null), newGame() {}, close() {} },
        });
        expect(ignored(hall.querySelector('.bk-card-title'))).toBe(true);
        expect(ignored(hall.querySelector('.bk-spine-title'))).toBe(true);
        expect(ignored(hall.querySelector('.bk-card-meta'))).toBe(false);
        expect(ignored(hall.querySelector('.bk-hall-more'))).toBe(false);
    });
});

describe('P1-75 the Hall of Records pages in older Chronicles', () => {
    const item = (n, extra = {}) => ({ id: `chron${String.fromCharCode(97 + n).repeat(15)}`, title: `Chronicle ${n}`, ...extra });

    test('appends each page once, retries a failed page and focuses the last batch', async () => {
        const requests = [];
        const moreArchive = jest.fn(cursor => new Promise((resolve, reject) => requests.push({ cursor, resolve, reject })));
        const hall = hallMod.renderHall({
            overview: { active: [], parked: [] },
            archive: { items: [item(0)], cursor: '1', total: 3 },
            actions: { openChronicle() {}, openCampaign() {}, newGame() {}, close() {}, moreArchive },
        });
        document.body.append(hall);
        const spines = () => hall.querySelectorAll('.bk-spine').map(node => node.dataset.chronicleId);
        const more = hall.querySelector('.bk-hall-more');

        more.click();
        expect(more.disabled).toBe(true);
        expect(moreArchive).toHaveBeenLastCalledWith('1');
        requests[0].reject(new Error('offline'));
        await flush();
        expect(more.disabled).toBe(false);
        expect(more.hidden).toBe(false);
        expect(spines()).toEqual([item(0).id]);

        more.click();
        expect(moreArchive).toHaveBeenLastCalledWith('1');
        requests[1].resolve({ items: [item(0), item(1)], cursor: '2' });
        await flush();
        expect(spines()).toEqual([item(0).id, item(1).id]);
        expect(more.hidden).toBe(false);

        more.click();
        expect(moreArchive).toHaveBeenLastCalledWith('2');
        requests[2].resolve({ items: [item(2)], cursor: null });
        await flush();
        expect(spines()).toEqual([item(0).id, item(1).id, item(2).id]);
        expect(more.hidden).toBe(true);
        expect(document.activeElement.dataset.chronicleId).toBe(item(2).id);
    });

    test('a page that arrives after leaving the Hall is dropped', async () => {
        const hall = hallMod.renderHall({
            overview: { active: [], parked: [] },
            archive: { items: [item(0)], cursor: '1' },
            actions: { openChronicle() {}, openCampaign() {}, newGame() {}, close() {}, moreArchive: () => Promise.resolve(null) },
        });
        hall.querySelector('.bk-hall-more').click();
        await flush();
        expect(hall.querySelectorAll('.bk-spine')).toHaveLength(1);
        const index = fs.readFileSync(new URL('../public/scripts/boxes-and-kitties/index.js', import.meta.url), 'utf8');
        expect(index).toContain('moreArchive: cursor => state.api.archive(cursor).then(page => (isCurrent() ? page : null))');
    });

    test('the API asks for the next archive page and for turns before a cursor', async () => {
        const urls = [];
        globalThis.fetch = jest.fn(async (url) => {
            urls.push(url);
            return { ok: true, status: 200, json: async () => (url === '/csrf-token' ? { token: 't' } : {}) };
        });
        const api = apiMod.createApi();
        await api.archive();
        await api.archive('50');
        await api.turns(CID, 30, 31);
        await api.turns(CID);
        expect(urls.filter(url => url !== '/csrf-token')).toEqual([
            '/api/boxes-and-kitties/archive?limit=50&cursor=0',
            '/api/boxes-and-kitties/archive?limit=50&cursor=50',
            `/api/boxes-and-kitties/campaigns/${CID}/turns?limit=30&before=31`,
            `/api/boxes-and-kitties/campaigns/${CID}/turns?limit=20`,
        ]);
        delete globalThis.fetch;
    });
});

describe('P1-76 the Story Log reaches the first turn', () => {
    test('earlier turns go in order between the opening and the recent window, with no duplicates', async () => {
        const view = makeView({ phase: 'awaiting-choice', turns: [turnOf(5), turnOf(6)] });
        const calls = [];
        let fail = true;
        const older = jest.fn(async (before) => {
            calls.push(before);
            if (fail) { fail = false; throw new Error('offline'); }
            return before === 5 ? { turns: [turnOf(3), turnOf(4)], more: true } : { turns: [turnOf(1), turnOf(2), turnOf(3)], more: false };
        });
        const { dialog } = relog.openRelog({ view, names: {}, root: document.body, older });
        const order = () => dialog.querySelectorAll('article[data-turn]').map(node => node.dataset.turn);
        const earlier = dialog.querySelector('.bk-relog-older');
        expect(order()).toEqual(['5', '6']);
        expect(earlier.closest('[data-i18n-ignore]')).toBeNull();

        earlier.click();
        await flush();
        expect(order()).toEqual(['5', '6']);
        expect(earlier.disabled).toBe(false);

        earlier.click();
        await flush();
        expect(order()).toEqual(['3', '4', '5', '6']);
        earlier.click();
        await flush();
        expect(calls).toEqual([5, 5, 3]);
        expect(order()).toEqual(['1', '2', '3', '4', '5', '6']);
        expect(dialog.querySelectorAll('.bk-opening')).toHaveLength(1);
        expect(dialog.querySelector('.bk-relog-older')).toBeNull();
        expect(document.activeElement).toBe(dialog.querySelector('.bk-relog-close'));
        const sections = dialog.querySelector('.bk-relog-body').children;
        expect(sections[0].classList.contains('bk-opening')).toBe(true);
    });

    test('a log that already starts at turn 1 offers no earlier turns', () => {
        const view = makeView({ phase: 'awaiting-choice', turns: [turnOf(1), turnOf(2)] });
        const { dialog } = relog.openRelog({ view, names: {}, root: document.body, older: () => Promise.resolve({ turns: [] }) });
        expect(dialog.querySelector('.bk-relog-older')).toBeNull();
    });
});

describe('P1-28 and P1-29 tone instruction saves', () => {
    function mount({ failCampaign = () => false } = {}) {
        const campaignSaves = [];
        const defaultSaves = [];
        let story = { tones: ['comedy'], toneInstructions: { comedy: 'Old comedy.', angst: 'Keep angst.' } };
        const panel = controls.createStoryControls({
            initial: story,
            mode: 'campaign',
            idPrefix: 'bk-test',
            onSaveCampaign: async change => {
                const patch = change(story);
                campaignSaves.push(patch);
                await flush();
                if (failCampaign()) throw new Error('The campaign is busy.');
                story = { ...story, toneInstructions: { ...story.toneInstructions, ...patch.toneInstructions } };
                panel.setStory(story);
            },
            onSaveToneDefault: (id, text) => new Promise(resolve => defaultSaves.push({ id, text, resolve })),
        });
        document.body.append(panel.element);
        const q = selector => panel.element.querySelector(selector);
        return {
            panel, campaignSaves, defaultSaves,
            select: q('[data-bk-story-edit-tone]'),
            text: q('[data-bk-story-tone-text]'),
            status: q('.bk-story-status'),
            press: action => q(`[data-bk-story-action="${action}"]`).click(),
        };
    }

    test('a reset sends an explicit removal for that tone and keeps the other', async () => {
        const ui0 = mount();
        ui0.press('reset-tone');
        await flush();
        await flush();
        expect(ui0.campaignSaves).toEqual([{ toneInstructions: { comedy: null } }]);
        expect(ui0.panel.value().toneInstructions).toEqual({ angst: 'Keep angst.' });
    });

    test('the tone picker and text stay locked through both saves and the result names the saved tone', async () => {
        const ui0 = mount();
        ui0.text.value = 'New comedy.';
        ui0.press('save-default');
        expect(ui0.select.disabled).toBe(true);
        expect(ui0.text.disabled).toBe(true);
        ui0.press('save-default');
        expect(ui0.defaultSaves).toHaveLength(1);
        ui0.defaultSaves[0].resolve({ comedy: 'New comedy.' });
        await flush();
        expect(ui0.select.disabled).toBe(true);
        await flush();
        await flush();
        expect(ui0.defaultSaves[0]).toMatchObject({ id: 'comedy', text: 'New comedy.' });
        expect(ui0.campaignSaves).toEqual([{ toneInstructions: { comedy: 'New comedy.' } }]);
        expect(ui0.panel.value().toneInstructions).toEqual({ comedy: 'New comedy.', angst: 'Keep angst.' });
        expect(ui0.select.disabled).toBe(false);
        expect(ui0.text.disabled).toBe(false);
        expect(ui0.status.textContent).toBe('comedy saved as your default for future stories.');
    });

    test('a failed campaign write keeps the saved default, restores the campaign value and says which write failed', async () => {
        const ui0 = mount({ failCampaign: () => true });
        ui0.text.value = 'Risky comedy.';
        ui0.press('save-default');
        ui0.defaultSaves[0].resolve({ comedy: 'Risky comedy.' });
        await flush();
        await flush();
        await flush();
        expect(ui0.panel.value().toneInstructions).toEqual({ comedy: 'Old comedy.', angst: 'Keep angst.' });
        expect(ui0.status.textContent).toBe('comedy saved as your default, but this story could not be updated.');
        expect(ui0.select.disabled).toBe(false);
    });
});

describe('P1-19, P1-21 and P2-23 the pending ruling and the roll strip', () => {
    test('a safe free action with no roll and no call-out draws Scroll without a ruling', () => {
        const view = makeView({ phase: 'narrating', turns: [turnOf(1)] });
        const pendingRuling = { n: 2, freeAction: { text: 'I wait by the door.' }, outcome: null };
        const story = ui.h('section');
        expect(() => scroll.renderScrollStory({
            story, scroller: ui.h('div'), view, names: {}, speaker: null, battleView: null, pendingRuling,
            rolledShown: 0, setRolledShown() {}, clearPending() {}, isOpeningWaiting: false,
        })).not.toThrow();
        expect(story.querySelector('.bk-entry.is-pending')).not.toBeNull();
        expect(story.querySelector('.bk-ruling')).toBeNull();
    });

    test('the roll strip keeps its open state across redraws and a call-out alone opens under Ruling', async () => {
        const { tray } = await import('../public/scripts/boxes-and-kitties/components/tray.js');
        const rolled = { n: 7, roll: 12, target: 10, skill: 'wits', outcome: 'success' };
        const first = tray(rolled).querySelector('details');
        expect(first.hasAttribute('open')).toBe(false);
        first.setAttribute('open', '');
        first.dispatch('toggle');
        expect(tray(rolled).querySelector('details').hasAttribute('open')).toBe(true);
        expect(tray({ ...rolled, n: 8 }).querySelector('details').hasAttribute('open')).toBe(false);

        const called = tray({ n: 9, callout: { level: 1, text: 'Not on my table.' } });
        expect(called.querySelector('details').hasAttribute('open')).toBe(true);
        expect(called.querySelector('summary').textContent).toBe('Ruling');
    });

    test('the opened ruling shows a typed move whole, and an older save the text it has', async () => {
        const { tray } = await import('../public/scripts/boxes-and-kitties/components/tray.js');
        const rolled = { n: 11, roll: 12, target: 10, skill: 'wits', outcome: 'success' };
        const text = 'I lean on the gate...';
        const rawText = 'I lean on the gate just enough to hear whether anybody moves behind it.';
        const shown = freeAction => tray({ ...rolled, freeAction }).querySelector('.bk-free-action-text').textContent;
        expect(shown({ text, rawText })).toBe(rawText);
        expect(shown({ text })).toBe(text);
    });

    test('campaign length control edits between turns, locks mid-turn or sealed, and warns past turn cap', async () => {
        const saved = [];
        const panel = controls.createStoryControls({
            initial: {},
            mode: 'campaign',
            idPrefix: 'bk-len-test',
            campaignLength: {
                current: 'standard',
                starting: 'standard',
                canEdit: true,
                pastTurnCap: false,
                turn: 4,
                turnCap: 30,
                onSave: async (next) => { saved.push(next); return { current: next, pastTurnCap: next === 'short', turn: 18, turnCap: next === 'short' ? 16 : 30 }; },
            },
        });
        const sel = panel.element.querySelector('[data-bk-campaign-length]');
        const note = panel.element.querySelector('[data-bk-campaign-length-note]');
        expect(sel).not.toBeNull();
        expect(sel.disabled).toBe(false);
        expect(sel.value).toBe('standard');
        expect(note.classList.contains('bk-story-length-warn')).toBe(false);

        sel.value = 'short';
        sel.dispatch('change');
        await flush();
        await flush();
        expect(saved).toEqual(['short']);
        expect(note.classList.contains('bk-story-length-warn')).toBe(true);
        expect(note.textContent).toContain('16-turn cap');

        // Changed by another save or another device: the menu follows, and locks when it has to.
        panel.setStory({}, { current: 'long', starting: 'standard', canEdit: true, pastTurnCap: false, turn: 18, turnCap: 48 });
        expect(sel.value).toBe('long');
        expect(sel.disabled).toBe(false);
        expect(note.textContent).toContain('48-turn cap');
        panel.setStory({}, { current: 'short', starting: 'standard', canEdit: false, pastTurnCap: true, turn: 18, turnCap: 16 });
        expect(sel.value).toBe('short');
        expect(sel.disabled).toBe(true);

        const sealedPanel = controls.createStoryControls({
            initial: {},
            mode: 'campaign',
            readOnly: true,
            idPrefix: 'bk-len-sealed',
            campaignLength: { current: 'long', starting: 'standard', canEdit: false, pastTurnCap: false, turn: 10, turnCap: 48 },
        });
        expect(sealedPanel.element.querySelector('[data-bk-campaign-length]').disabled).toBe(true);
    });
});
