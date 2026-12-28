/* global document, globalThis */
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { installFakeDom, textOf } from './boxes-and-kitties-fake-dom.js';

jest.unstable_mockModule('../public/scripts/boxes-and-kitties/components/actor.js', () => ({ fitBust: () => {} }));
jest.unstable_mockModule('../public/scripts/loaded-images.js', () => ({ setImageSource: (img, url) => { img.src = url; } }));
jest.unstable_mockModule('../public/scripts/boxes-and-kitties/shared/actor-art.js', () => ({ resolveActorArt: (_view, { name }) => ({ url: null, monogram: name.slice(0, 2) }) }));

const { meterIcon, meterTrack } = await import('../public/scripts/boxes-and-kitties/components/meter-track.js');
const { ICONS, kamigeBrief } = await import('../public/scripts/boxes-and-kitties/builder/kamige-brief.js');
const { mountBonds } = await import('../public/scripts/boxes-and-kitties/views/kamige-bonds.js');
const { h } = await import('../public/scripts/boxes-and-kitties/ui.js');

const HEART = { id: 'heart', name: 'Heart', icon: 'heart', fifths: 1, level: 'Polite' };
const TRUST = { id: 'trust', name: 'Trust', icon: 'shield', fifths: 0.5, level: 'Careful' };
const NOTICED = { id: 'noticed', label: 'Noticed' };
const STRANGER = { id: 'stranger', label: 'Stranger' };
const change = data => ({ npc: null, meter: null, amount: null, like: null, dislike: null, from: null, to: null, scene: null, ...data });

let dom;
beforeEach(() => { dom = installFakeDom(); });
afterEach(() => { jest.useRealTimers(); dom?.restore?.(); });

test('every icon the Maker offers for a meter has a drawing of its own', () => {
    const drawn = ICONS.map(({ id }) => meterIcon({ icon: id }).className.match(/fa-(?!solid\b)[a-z-]+/)[0]);
    expect(drawn).toHaveLength(12);
    expect(new Set(drawn).size).toBe(12);
    const sheets = ['neconyan-icons.css', 'neconyan-icons-map.css'].map(name => fs.readFileSync(new URL(`../public/css/${name}`, import.meta.url), 'utf8')).join('\n');
    expect(drawn.filter(name => !new RegExp(`${name}(?![\\w-])`).test(sheets))).toEqual([]);
});

test('the Brief offers the switch for the last hearing only when there is one, and it starts off', async () => {
    const { emptyKamige } = await import('../public/scripts/boxes-and-kitties/builder/kamige-shell.js');
    const { brief } = emptyKamige({ brief: { text: '' }, parts: {} });
    const shown = testimonies => {
        const state = { brief: () => brief, value: part => (part === 'testimonies' ? { testimonies } : undefined), names: null, flush: async () => {} };
        const drawer = kamigeBrief({ state }).querySelector('details');
        drawer.setAttribute('open', '');
        drawer.dispatch('toggle');
        expect(drawer.querySelector('[data-bk-bld-field="kamige.exactNumbers"]')).not.toBeNull();
        return drawer.querySelector('[data-bk-bld-field="kamige.decisive"]');
    };
    expect(shown([])).toBeNull();
    expect(shown([{ id: 'hearing-1' }])).toBeNull();
    expect(shown([{ id: 'hearing-1', decisive: true }]).checked).toBe(false);
});

test('names the five results with the dice captions', async () => {
    const { resultFields } = await import('../public/scripts/boxes-and-kitties/builder/kamige-form.js');
    const translate = (text, key) => `${key}: ${text}`;
    expect(resultFields({ translate }, 'result', {}, () => {}).map(textOf)).toEqual([
        'scoped.dice.critical_success: Critical success', 'scoped.dice.success: Success', 'scoped.dice.partial_success: Partial success',
        'scoped.dice.failure: Failure', 'scoped.dice.critical_failure: Critical failure',
    ].map(label => expect.stringContaining(label)));
});

describe('the lists of the Maker', () => {
    test('ask before words are lost, and let an empty entry go at once', async () => {
        const { rows } = await import('../public/scripts/boxes-and-kitties/builder/parts.js');
        let list = [{ text: 'Rain on the glass.' }, { text: '' }];
        const host = rows({ label: 'Line', add: 'Add a line', max: 4, list: () => list, change: edit => { list = [...list]; edit(list); }, blank: () => ({ text: '' }), body: () => [] });
        const bins = () => host.querySelectorAll('.bk-bld-remove');
        bins()[1].click();
        expect(list).toEqual([{ text: 'Rain on the glass.' }]);
        const kept = bins()[0];
        kept.click();
        expect(list).toHaveLength(1);
        expect(textOf(kept)).toContain('Delete for good');
        kept.click();
        expect(list).toEqual([]);
    });

    test('never give the id of something taken out to something new', async () => {
        const { fresh } = await import('../public/scripts/boxes-and-kitties/builder/parts.js');
        const ids = Array.from({ length: 200 }, () => fresh('hearing'));
        expect(new Set(ids).size).toBe(200);
        expect(ids.every(id => /^hearing-[a-z0-9]+$/.test(id))).toBe(true);
    });

    test('show a long choice in full, and a condition in words', async () => {
        const { choice, fit, only } = await import('../public/scripts/boxes-and-kitties/builder/kamige-form.js');
        const long = 'The letter was posted after the shop had closed';
        const { createElement } = document;
        document.createElement = tag => (tag === 'canvas' ? { getContext: () => ({ measureText: text => ({ width: text.length * 8 }) }) } : createElement(tag));
        globalThis.getComputedStyle = () => ({ font: '16px serif', paddingLeft: '10px', paddingRight: '30px' });
        const shown = (value, clientWidth) => {
            const element = choice('x', 'What breaks it', value, [{ id: 'a', label: long }, { id: 'b', label: 'Short' }], () => {});
            const control = element.querySelector('select');
            control.clientWidth = clientWidth;
            fit([control]);
            return element.querySelector('.bk-bld-chosen');
        };
        expect(textOf(shown('a', 200))).toContain(long);
        expect(shown('a', 200).hidden).toBe(false);
        expect(shown('a', 600).hidden).toBe(true);
        expect(shown('b', 200).hidden).toBe(true);
        delete globalThis.getComputedStyle;
        const when = { route: 'bryony' };
        const state = { answer: { conditions: { [JSON.stringify(when)]: 'the route is Bryony' } } };
        expect(textOf(only(state, when, 'Said only when'))).toContain('the route is Bryony.');
        expect(textOf(only({}, when, 'Said only when'))).toContain('a condition from the file this came from.');
    });

    test('open the script of every scene of a bundled story', async () => {
        const { sceneScript } = await import('../public/scripts/boxes-and-kitties/builder/kamige-script.js');
        const { buildFromKamige } = await import('../src/boxes-and-kitties/builder/kamige-compile.js');
        const { parts } = buildFromKamige(JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url), 'utf8')));
        const state = { value: part => structuredClone(parts[part]?.value), names: null, answer: {} };
        for (const { id } of parts.scenes.value.scenes) {
            const drawn = h('div', {}, sceneScript({ state }, id));
            expect(drawn.querySelectorAll('textarea').length).toBeGreaterThan(0);
        }
    });
});

test('the Routes tab says when the closest person opens a route', async () => {
    const { createBuildState } = await import('../public/scripts/boxes-and-kitties/builder/state.js');
    const { renderTab } = await import('../public/scripts/boxes-and-kitties/builder/kamige-parts.js');
    const routes = { lock: { scene: 'c2s4', mode: 'earned', stage: 'close' }, routes: [{ id: 'own-way', npc: 'solo' }] };
    const state = createBuildState({
        build: { id: 'a-build', kind: 'kamige', revision: 1, title: '', brief: { kamige: { focus: 'romance' } }, parts: { routes: { value: routes, status: 'edited' } }, proposals: [], interview: { rounds: [] } },
        api: { save: async () => ({}) }, storage: null,
    });
    const host = h('div', {}, renderTab('routes', { state, api: {}, select: async () => {}, simple: () => false, signal: new AbortController().signal }).element);
    const settle = async () => { for (let turn = 0; turn < 12; turn++) await Promise.resolve(); };
    await settle();
    const opener = host.querySelector('[data-bk-bld-card="routes"]').querySelector('.bk-bld-open');
    if (opener.getAttribute('aria-expanded') !== 'true') opener.dispatch('click');
    await settle();
    const option = host.querySelectorAll('option').find(node => (node.getAttribute('value') ?? node.value) === 'earned');
    state.dispose();
    expect(textOf(option)).toBe('Whoever is closest, if close enough');
});

describe('laying out and clearing after a save that failed', () => {
    const act = async (scenes, press) => {
        const { createBuildState } = await import('../public/scripts/boxes-and-kitties/builder/state.js');
        const { renderTab } = await import('../public/scripts/boxes-and-kitties/builder/kamige-parts.js');
        const parts = { scenes: { value: { scenes, flags: [] }, status: scenes.length ? 'edited' : 'empty' }, premise: { value: {}, status: 'empty' } };
        const state = createBuildState({
            build: { id: 'a-build', kind: 'kamige', revision: 1, title: '', brief: { kamige: {} }, parts, proposals: [], interview: { rounds: [] } },
            api: { save: async () => { throw new Error('offline'); } }, storage: null,
        });
        const call = jest.fn(async () => ({ build: { id: 'a-build', revision: 2, parts: {} } }));
        const select = jest.fn(async () => {});
        const host = h('div', {}, renderTab('scenes', { state, api: { call }, select, simple: () => false, signal: new AbortController().signal }).element);
        const settle = async () => { for (let turn = 0; turn < 12; turn++) await Promise.resolve(); };
        await settle();
        const opener = host.querySelector('[data-bk-bld-card="layout"]').querySelector('.bk-bld-open');
        if (opener.getAttribute('aria-expanded') !== 'true') opener.dispatch('click');
        await settle();
        state.editPart('premise', { title: 'Typed just now' });
        for (let n = 0; n < press.times; n++) { host.querySelector(press.on).dispatch('click'); await settle(); }
        state.dispose();
        expect(call).not.toHaveBeenCalled();
        expect(select).not.toHaveBeenCalled();
        expect(state.value('premise').title).toBe('Typed just now');
        expect(textOf(host)).toContain('That did not work, so nothing was changed. Try again.');
        expect(host.querySelector(press.on).disabled).toBe(false);
    };

    test('Clear the chapters stops and changes nothing', () => act([{ id: 'c1s1', act: 1, title: 'One', kind: 'story', decisions: [] }], { on: '.bk-bld-clear', times: 2 }));
    test('Lay out the chapters stops and changes nothing', () => act([], { on: '.bk-bld-lay', times: 1 }));
});

test('Opening guidance says what each script setting does with direction and pinned text', async () => {
    const { createBuildState } = await import('../public/scripts/boxes-and-kitties/builder/state.js');
    const { renderTab } = await import('../public/scripts/boxes-and-kitties/builder/kamige-parts.js');
    const cases = [
        ['ahead', 'Where it starts, who is there, the mood. Guides a sample scene.', 'Guides the voice of talks, testimonies and the written script.', 'Used as the opening as you play'],
        ['live', 'Where it starts, who is there, the mood. Guides the opening and a sample scene.', 'Used as the opening as you play, and guides talks and testimonies.', 'the written script'],
    ];
    for (const [script, direction, pinned, absent] of cases) {
        document.body.replaceChildren();
        const build = { id: `opening-${script}`, kind: 'kamige', revision: 1, title: '', brief: { kamige: { script } }, parts: { premise: { value: { length: 'short' } }, opening: { value: { direction: '', pinned: null } } }, proposals: [], interview: { rounds: [] } };
        const state = createBuildState({ build, api: { save: async () => {} }, storage: null });
        const tab = renderTab('opening', { state, simple: () => false });
        document.body.append(tab.element);
        expect(document.querySelector('[data-bk-bld-card="opening"]')).not.toBeNull();
        await tab.open('opening');
        expect(document.querySelector('.bk-bld-editor')).not.toBeNull();
        const hints = [...document.querySelectorAll('.bk-scn-hint')].map(node => node.textContent);
        expect(hints).toEqual([direction, pinned]);
        expect(hints.join(' ')).not.toContain(absent);
        tab.dispose();
        state.dispose();
    }
});

describe('who can be bonded with on the Brief', () => {
    const GM = 'npc-gm-avatar';
    const open = async ({ bonded = [], people, castMissing = [], gmInStory = false }) => {
        const { settings } = await import('../public/scripts/boxes-and-kitties/builder/kamige-form.js');
        let brief = { kamige: { focus: 'romance', bonded } };
        const state = {
            brief: () => brief, editBrief: patch => { brief = { ...brief, ...patch }; }, value: () => undefined, setup: () => ({ gmInStory }),
            names: { people }, answer: { castMissing }, flush: async () => {},
        };
        const live = [];
        const host = kamigeBrief({ state }, live);
        return {
            state, field: id => host.querySelector(`[data-bk-bld-field="bonded.${id}"]`), saved: () => brief.kamige.bonded, shown: () => settings(state).bonded,
            tick(id, on) { const box = this.field(id); box.checked = on; box.dispatch('change'); },
            changed: () => live.forEach(draw => draw()),
        };
    };
    const named = (...ids) => ids.map(id => ({ id, name: id.toUpperCase() }));

    test('somebody whose card is gone cannot be newly chosen, can be taken out, and is offered again once back', async () => {
        const fresh = await open({ people: named('ada', 'mira'), castMissing: [{ id: 'mira', name: 'MIRA' }] });
        expect([fresh.field('ada').disabled, fresh.field('mira').disabled]).toEqual([false, true]);
        fresh.state.answer = { castMissing: [] };
        fresh.changed();
        expect(fresh.field('mira').disabled).toBe(false);

        const chosen = await open({ bonded: ['mira'], people: named('ada', 'mira'), castMissing: [{ id: 'mira', name: 'MIRA' }] });
        expect([chosen.field('mira').hasAttribute('checked'), chosen.field('mira').disabled]).toEqual([true, false]);
        chosen.tick('mira', false);
        expect(chosen.saved()).toEqual([]);
    });

    test('a Game Master out of the story is out of sight, keeps their bond, and gives way when five others are chosen', async () => {
        const out = await open({ bonded: [GM, 'ada'], people: named('ada', 'bea') });
        expect(out.field(GM)).toBeNull();
        expect(out.shown()).toEqual(['ada']);
        out.tick('bea', true);
        expect(out.saved()).toEqual([GM, 'ada', 'bea']);
        expect((await open({ bonded: [GM, 'ada'], people: named('ada', GM), gmInStory: true })).shown()).toEqual([GM, 'ada']);

        const full = await open({ bonded: [GM, 'a', 'b', 'c', 'd'], people: named('a', 'b', 'c', 'd', 'e') });
        expect(full.field('e').disabled).toBe(false);
        full.tick('e', true);
        expect(full.saved()).toEqual(['a', 'b', 'c', 'd', 'e']);
    });
});

describe('the meters on the Brief', () => {
    const shown = (kamige, simple = false) => {
        let brief = { kamige };
        const state = { brief: () => brief, editBrief: patch => { brief = { ...brief, ...patch }; }, value: () => undefined, names: null, flush: async () => {} };
        const host = kamigeBrief({ state, simple: () => simple });
        for (const drawer of host.querySelectorAll('details')) { drawer.setAttribute('open', ''); drawer.dispatch('toggle'); }
        return { field: name => host.querySelector(`[data-bk-bld-field="${name}"]`), saved: () => brief.kamige };
    };

    test('a mystery without bonds starts with one of its own, and one with bonds with the two for people', () => {
        expect(shown({ focus: 'mystery' }).field('meters.0.name').value).toBe('Dread');
        expect(shown({ focus: 'mystery' }).field('meters.1.name')).toBeNull();
        const bonds = shown({ focus: 'mystery', bonds: true });
        expect([0, 1].map(at => bonds.field(`meters.${at}.name`).value)).toEqual(['Heart', 'Trust']);
    });

    test('Simple Mode keeps what a kamige needs and hides the rarer settings', () => {
        const { field } = shown({ focus: 'mystery' }, true);
        for (const name of ['meters.0.name', 'kamige.systems.fights', 'kamige.systems.trading', 'kamige.systems.calamities']) expect(field(name)).not.toBeNull();
        for (const name of ['kamige.script', 'kamige.loops', 'kamige.exactNumbers', 'kamige.systems.levels']) expect(field(name)).toBeNull();
    });

    test('a meter that stops following people counts for the whole story', () => {
        const { field, saved } = shown({ focus: 'romance' });
        const role = field('meters.0.role');
        role.value = 'safety';
        role.dispatch('change');
        expect(saved().meters.map(meter => [meter.id, meter.role ?? null, meter.scope])).toEqual([['heart', 'safety', 'person'], ['trust', null, 'story']]);
    });
});

function table({ changes = null } = {}) {
    const bond = npc => ({ npc, stage: STRANGER, routeType: 'Slow Burn', drift: 'holding', complicated: false, condition: null, last: null, clue: null, meters: [HEART, TRUST], likes: [], dislikes: [] });
    const view = {
        id: `game-${Math.random()}`,
        state: { seq: 4, turn: 3, table: {}, npcs: [], cast: [{ id: 'toby', name: 'Tobias \'Toby\' Penhallow' }], kamige: { meters: [], bonds: [bond('toby'), bond('noor')], changes } },
    };
    const story = h('button', { type: 'button', dataset: { bkTab: 'story' } });
    const nav = h('nav', {}, [story]);
    const host = h('div', {}, [h('div', { class: 'bk-reader' })]);
    const topbar = h('div', {}, [h('div', { class: 'bk-menu-wrap' })]);
    const folio = h('main');
    const element = h('div', { dataset: { bkTab: 'story' } }, [topbar, folio, host, nav]);
    const tabs = [story];
    const said = [];
    const cues = [];
    const api = { putTable: jest.fn(async (_id, patch) => ({ view: { ...view, patch } })) };
    const update = jest.fn();
    const bonds = mountBonds({ element, topbar, folio, host, tabs, setTab: id => { element.dataset.bkTab = id; bonds.sync(); }, view: () => view, api, update, cue: name => cues.push(name), say: text => said.push(text) });
    return { view, element, host, folio, tabs, bonds, said, cues, api, update, why: () => element.querySelector('.bk-bond-why') };
}

describe('the Bonds page of a kamige', () => {
    test('a track fills in halves, says its level in words and rings what moved', () => {
        const track = meterTrack({ ...HEART, fifths: 1.5 }, 1);
        const segments = track.querySelectorAll('.bk-meter-track')[0].children;
        expect(segments.map(node => node.dataset.bkFill)).toEqual(['full', 'half', 'none', 'none', 'none']);
        expect(segments.map(node => node.dataset.bkMoved)).toEqual(['false', 'true', 'false', 'false', 'false']);
        expect(textOf(track)).toContain('Polite');
        expect(textOf(track)).not.toMatch(/\d/);
        expect(textOf(meterTrack({ ...HEART, value: 3 }))).toContain('Polite (3)');
    });

    test('is a tab after Story, and hides who has not been met', () => {
        const play = table();
        expect(play.tabs.map(tab => tab.dataset.bkTab)).toEqual(['story', 'bonds']);
        play.tabs[1].click();
        const text = textOf(play.folio);
        expect(text).toContain('Tobias \'Toby\' Penhallow');
        expect(text).toContain('Somebody');
        expect(text).not.toContain('noor');
        expect(text).toContain('Still a mystery');
    });

    test('knows a bonded Game Master, who travels along and is not in the cast', () => {
        const play = table();
        play.view.state.kamige.bonds[1].npc = 'npc-gm-avatar';
        play.view.state.avatar = { id: 'npc-gm-avatar', name: 'Beau' };
        play.tabs[1].click();
        expect(textOf(play.folio)).toContain('Beau');
        expect(textOf(play.folio)).not.toContain('Somebody');
    });

    test('stays as it is under a finger when a new view changes nothing on it', () => {
        const play = table();
        expect(play.folio.querySelectorAll('.bk-bonds')[0].children).toHaveLength(0);
        play.tabs[1].click();
        const pick = () => play.folio.querySelectorAll('.bk-bond-pick')[1];
        const before = pick();
        play.view.state.seq += 1;
        play.bonds.refresh(false);
        expect(pick()).toBe(before);
        play.view.state.kamige.bonds[0].meters = [{ ...HEART, fifths: 3, level: 'Warm' }, TRUST];
        play.bonds.refresh(false);
        expect(pick()).not.toBe(before);
        expect(textOf(play.folio)).toContain('Warm');
        play.element.dataset.bkTab = 'story';
        play.bonds.sync();
        expect(play.folio.querySelectorAll('.bk-bond-pick')).toHaveLength(0);
        play.tabs[1].click();
        expect(play.folio.querySelectorAll('.bk-bond-pick')).toHaveLength(2);
    });

    test('tells a change once, with its reason, then shows the new stage', () => {
        const play = table();
        play.view.state.kamige.changes = { turn: 3, list: [
            change({ npc: 'toby', meter: 'heart', amount: 1 }), change({ npc: 'toby', like: 'honest' }),
            change({ npc: 'toby', from: STRANGER, to: NOTICED, scene: 'Before the Bread' }),
        ] };
        play.bonds.refresh(true);
        expect(play.element.querySelector('.bk-stagecard')).toBeNull();
        play.bonds.refresh(false);
        expect(textOf(play.why())).toBe('Toby: Liked: honest. Heart +1.');
        expect(textOf(play.element.querySelector('.bk-stagecard'))).toContain('Stranger, now Noticed');
        expect(play.element.style).toHaveProperty('--bk-card');
        expect(play.cues).toEqual(['bond']);
        expect(play.tabs[1].dataset.bkUnread).toBe('true');
        play.bonds.refresh(false);
        expect(play.cues).toHaveLength(1);
        play.bonds.destroy();
    });

    test('retells nothing after a reload', () => {
        const play = table({ changes: { turn: 3, list: [change({ npc: 'toby', meter: 'heart', amount: 2 })] } });
        play.bonds.refresh(false);
        expect(play.why().hidden).toBe(true);
        expect(play.said).toEqual([]);
        play.bonds.destroy();
    });

    test('says whose story is followed, and names the heart event of the last moment', () => {
        const play = table();
        const { kamige } = play.view.state;
        const page = () => { play.tabs[1].click(); return textOf(play.folio); };
        expect(page()).not.toContain('You are following');
        kamige.route = { npc: 'toby', title: null };
        expect(page()).toContain('You are following Toby\'s story.');
        kamige.route = { npc: null, title: null };
        expect(page()).toContain('You are following your own story.');
        kamige.route = { npc: null, title: 'Nobody Walks You Home' };
        expect(page()).toContain('You are following \'Nobody Walks You Home\'.');
        kamige.bonds[0].last = { title: 'A Slow Afternoon', answer: 'Knead with Toby', heart: 'The Lopsided Loaf', from: null, to: null };
        expect(page()).toContain('\'The Lopsided Loaf\', during \'A Slow Afternoon\'');
    });

    test('says why a story is closed, and never names somebody who has not been met', () => {
        const play = table();
        const { state } = play.view;
        const noor = state.kamige.bonds[1];
        noor.closed = ['toby'];
        play.tabs[1].click();
        expect(textOf(play.folio)).not.toContain('closed this time');
        state.cast.push({ id: 'noor', name: 'Noor Castellan' });
        play.tabs[1].click();
        expect(textOf(play.folio)).toContain('Noor\'s own story is closed this time. It opens in a later telling, once you\'ve finished one of these stories: Toby.');
    });

    test('saves the switch for exact numbers', async () => {
        const play = table();
        play.tabs[1].click();
        const box = play.folio.querySelector('input');
        box.checked = true;
        box.dispatch('change');
        await Promise.resolve();
        await Promise.resolve();
        expect(play.api.putTable).toHaveBeenCalledWith(play.view.id, { seq: 4, exactMeters: true });
        expect(play.update).toHaveBeenCalled();
    });
});

test('a card pressed twice while its words are being saved opens one editor', async () => {
    const { renderTab } = await import('../public/scripts/boxes-and-kitties/builder/parts.js');
    let saved;
    const saving = new Promise(resolve => { saved = resolve; });
    const state = { build: { parts: {}, proposals: [] }, value: () => null, chip: () => 'empty', subscribe: () => () => {} };
    const spec = { id: 'one', label: 'One', parts: [], uses: [], sum: () => '', chip: () => 'empty', prepare: () => saving, body: () => [document.createElement('input')] };
    const { element, open } = renderTab('none', { state, shell: {} }, () => [spec]);
    const presses = [open('one'), open('one')];
    saved();
    await Promise.all(presses);
    expect(element.querySelectorAll('.bk-bld-editor')).toHaveLength(1);
});

test('a card chosen on a wide page is not replaced by the first one while its words are being saved', async () => {
    const { renderTab } = await import('../public/scripts/boxes-and-kitties/builder/parts.js');
    const before = [globalThis.getComputedStyle, globalThis.ResizeObserver];
    let saved, resized;
    const saving = new Promise(resolve => { saved = resolve; });
    globalThis.getComputedStyle = () => ({ display: 'block' });
    globalThis.ResizeObserver = class { constructor(run) { resized = run; } observe() {} disconnect() {} };
    try {
        const state = { build: { parts: {}, proposals: [] }, value: () => null, chip: () => 'empty', subscribe: () => () => {} };
        const specs = ['one', 'two'].map(id => ({ id, label: id, parts: [], uses: [], sum: () => '', chip: () => 'empty', prepare: () => saving, body: () => [document.createElement('input')] }));
        const { element, open } = renderTab('none', { state, shell: {} }, () => specs);
        document.body.append(element);
        const opening = open('two');
        resized();
        saved();
        await opening;
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(element.querySelectorAll('.bk-bld-editor').map(node => node.id)).toEqual(['bk-bld-edit-two']);
    } finally {
        [globalThis.getComputedStyle, globalThis.ResizeObserver] = before;
    }
});
