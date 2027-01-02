/* global globalThis */
import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { MiniEvent, installMiniDom, settle, waitFor } from './boxes-and-kitties-mini-dom.js';

// Who writes a campaign build (plan 1.4, 1.11; milestone M5): 'One model' or 'Several models',
// 'Let the model think while planning', saved to the account through the settings route, shown
// on the Brief tab's 'Written by' line with 'Change', in Fine-tuning, and on a part a model wrote.
// Simple Mode hides 'Several models' and the switch without resetting either.

const RealEventTarget = globalThis.EventTarget;
const ID = 'abcdefghijklmnopqrst';
let builder;
let models;
let dom;

beforeAll(async () => {
    dom = installMiniDom();
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    builder = await import('../public/scripts/boxes-and-kitties/builder/index.js');
    models = await import('../public/scripts/boxes-and-kitties/builder/models.js');
});

afterEach(() => {
    dom.document.body.replaceChildren();
    dom.document.documentElement.classList.remove('neconyan-simple-mode');
});

const PROFILES = [{ id: 'kimi', name: 'Kimi', model: 'k3' }, { id: 'flat', name: 'Flat', model: 'f1', single: true }];

function settingsView(builderValue = {}, extra = {}) {
    return {
        revision: 4,
        values: {
            narrator: { kind: 'active' },
            preparation: { primary: { kind: 'story' }, fallbacks: [] },
            builder: { mode: 'one', primary: null, steps: { questions: null, world: null, cast: null, plot: null, opening: null, review: null }, thinking: false, ...builderValue },
            ...extra,
        },
        storyteller: { active: { label: 'OpenRouter · Mist' }, profiles: PROFILES },
    };
}

/** The settings route: a patch to `builder` merges job by job, as the server does. */
function fakeSettingsApi(start) {
    const puts = [];
    let current = start;
    return {
        puts,
        current: () => current,
        api: {
            putSettings: async (revision, patch) => {
                puts.push({ revision, patch });
                const saved = current.values.builder;
                const next = { ...saved, ...patch.builder, steps: { ...saved.steps, ...patch.builder?.steps } };
                current = { ...current, revision: revision + 1, values: { ...current.values, builder: next } };
                return current;
            },
            castSelection: async () => ({ items: [] }),
        },
    };
}

function link(start) {
    let snap = start;
    const adopted = [];
    return { adopted, read: () => snap, adopt: next => { snap = next; adopted.push(next); } };
}

function change(control, value) {
    control.value = value;
    control.dispatchEvent(new MiniEvent('change'));
}

const pressed = element => element.querySelectorAll('[data-bk-builder-mode]').map(node => `${node.dataset.bkBuilderMode}:${node.getAttribute('aria-pressed')}`);

describe('Campaign Builder model choice', () => {
    test('one model by default: the prep model first, the current connection and each saved profile', () => {
        const choice = models.modelChoice({ api: {}, link: link(settingsView()) });
        dom.mount(choice.element);
        expect(pressed(choice.element)).toEqual(['one:true', 'several:false']);
        const primary = choice.element.querySelector('[data-bk-builder-model=\'primary\']');
        expect(primary.querySelectorAll('option').map(node => node.textContent)).toEqual(['Same as scenario prep model', 'Current Neconyan connection (OpenRouter · Mist)', 'Kimi (k3)', 'Flat (f1)']);
        expect(choice.element.querySelectorAll('[data-bk-builder-job]').every(row => row.hidden)).toBe(true);
        const think = choice.element.querySelector('[data-bk-builder-think]');
        expect(think.checked).toBe(false);
        expect(choice.element.textContent).toContain('Let the model think while planning');
        expect(choice.element.textContent).toContain('Gives the questions, the chapters and the check longer. Every step follows the thinking level set on each connection profile. Slower, and most providers bill thinking as output.');
        expect(choice.element.textContent).toContain('Fallbacks are the ones set in Models & global settings.');
    });

    test('saves each change to the account and redraws from the answer', async () => {
        const server = fakeSettingsApi(settingsView());
        const own = link(server.current());
        const choice = models.modelChoice({ api: server.api, link: own });
        dom.mount(choice.element);
        change(choice.element.querySelector('[data-bk-builder-model=\'primary\']'), 'profile:kimi');
        await settle();
        expect(server.puts.at(-1)).toEqual({ revision: 4, patch: { builder: { primary: { kind: 'profile', profileId: 'kimi' } } } });

        choice.element.querySelector('[data-bk-builder-mode=\'several\']').click();
        await settle();
        expect(server.puts.at(-1).patch).toEqual({ builder: { mode: 'several' } });
        expect(pressed(choice.element)).toEqual(['one:false', 'several:true']);
        const jobs = choice.element.querySelectorAll('[data-bk-builder-job]');
        expect(jobs.every(row => !row.hidden)).toBe(true);
        expect(jobs.map(row => row.querySelector('.bk-field-label').textContent)).toEqual(['Questions and planning', 'World and places', 'Cast and factions', 'Chapters and endings', 'Opening scene', 'Checking']);
        expect(jobs[0].querySelector('option').textContent).toBe('Same as above');

        change(choice.element.querySelector('[data-bk-builder-model=\'cast\']'), 'profile:flat');
        await settle();
        expect(server.puts.at(-1).patch).toEqual({ builder: { steps: { cast: { kind: 'profile', profileId: 'flat' } } } });
        const merge = choice.element.querySelectorAll('p').find(node => node.textContent === 'Boxes & Kitties runs this profile with Merge so story instructions stay intact.');
        expect(merge.hidden).toBe(false);

        change(choice.element.querySelector('[data-bk-builder-model=\'cast\']'), '');
        await settle();
        expect(server.puts.at(-1).patch).toEqual({ builder: { steps: { cast: null } } });
        expect(merge.hidden).toBe(true);

        const think = choice.element.querySelector('[data-bk-builder-think]');
        think.checked = true;
        think.dispatchEvent(new MiniEvent('change'));
        await settle();
        expect(server.puts.at(-1).patch).toEqual({ builder: { thinking: true } });
        expect(own.read().values.builder).toEqual({ mode: 'several', primary: { kind: 'profile', profileId: 'kimi' }, steps: { questions: null, world: null, cast: null, plot: null, opening: null, review: null }, thinking: true });
        expect(own.adopted).toHaveLength(5);
    });

    test('a refused save shows why and keeps the controls usable', async () => {
        const own = link(settingsView());
        const api = { putSettings: async () => { throw Object.assign(new Error('That Campaign Builder setting is not valid.'), { status: 400 }); } };
        const choice = models.modelChoice({ api, link: own });
        dom.mount(choice.element);
        choice.element.querySelector('[data-bk-builder-mode=\'several\']').click();
        await settle();
        expect(choice.element.querySelector('[role=status]').textContent).toBe('That Campaign Builder setting is not valid.');
        expect(choice.element.querySelector('[data-bk-builder-mode=\'several\']').disabled).toBe(false);
        expect(pressed(choice.element)).toEqual(['one:true', 'several:false']);
    });

    test('Simple Mode hides Several models and the switch, and resets neither', async () => {
        dom.document.documentElement.classList.add('neconyan-simple-mode');
        const saved = settingsView({ mode: 'several', steps: { questions: null, world: null, cast: { kind: 'profile', profileId: 'kimi' }, plot: null, opening: null, review: null }, thinking: true });
        const server = fakeSettingsApi(saved);
        const choice = models.modelChoice({ api: server.api, link: link(saved) });
        dom.mount(choice.element);
        expect(choice.element.querySelector('.bk-studio-segments').hidden).toBe(true);
        expect(choice.element.querySelector('[data-bk-builder-think]').closest('.bk-field').hidden).toBe(true);
        expect(choice.element.querySelectorAll('[data-bk-builder-job]').every(row => row.hidden)).toBe(true);
        expect(choice.element.querySelector('[data-bk-builder-model=\'primary\']').closest('.bk-field').hidden).toBe(false);
        await settle();
        expect(server.puts).toEqual([]);
        // The 'Written by' line still names the job's own model.
        expect(models.jobLines(saved)).toEqual(['Cast and factions: Kimi (k3)']);
    });

    test('names the model that writes: the builder model first, then the scenario prep model', () => {
        expect(models.writerLabel(settingsView())).toBe('Current Neconyan connection (OpenRouter · Mist)');
        expect(models.writerLabel(settingsView({ primary: { kind: 'profile', profileId: 'kimi' } }))).toBe('Kimi (k3)');
        expect(models.writerLabel(settingsView({}, { preparation: { primary: { kind: 'profile', profileId: 'flat' } } }))).toBe('Flat (f1)');
        expect(models.writerLabel(settingsView({ primary: { kind: 'profile', profileId: 'gone' } }))).toBe('Unavailable saved profile');
        expect(models.jobLines(settingsView({ steps: { cast: { kind: 'active' } } }))).toEqual([]);
        expect(models.jobLines(settingsView({ mode: 'several', steps: { review: { kind: 'active' }, plot: { kind: 'profile', profileId: 'gone' } } })))
            .toEqual(['Chapters and endings: Unavailable saved profile', 'Checking: Current Neconyan connection (OpenRouter · Mist)']);
    });
});

function part(value, extra = {}) {
    return { value, status: 'empty', locked: false, by: null, at: null, basis: null, ...extra };
}

function build() {
    const lists = ['cast', 'places', 'loot', 'calamities', 'finale', 'endings', 'facts', 'encounters', 'bestiary', 'puzzles', 'bible', 'keepsakes'];
    return {
        schema: 'bk.build/1',
        id: ID,
        revision: 2,
        title: 'The Salt Road',
        sealed: false,
        brief: { text: 'Smugglers on a frozen coast', genres: [], mode: 'auto' },
        interview: { rounds: [], characterChecks: [] },
        parts: {
            premise: part({ title: 'The Salt Road', pitch: 'Ice and contraband.' }, { status: 'drafted', by: { kind: 'model', label: 'Kimi K3' }, at: '2026-12-21T09:00:00.000Z' }),
            core: part({ digest: '', places: [], acts: [] }),
            ally: part({ name: 'Ines', about: 'A pilot.' }, { status: 'edited', by: { kind: 'player', label: '' }, at: '2026-12-21T09:00:00.000Z' }),
            opening: part({ direction: '', pinned: null }),
            ...Object.fromEntries(lists.map(name => [name, part([])])),
        },
        proposals: [],
        setup: { gm: null, gmInStory: false, persona: { id: null, noteIds: [] }, castSelection: null, castFit: {}, lore: { books: [], pathfinder: true }, tier: null, length: null, webSearch: 'off', invited: [] },
        plays: [],
    };
}

async function openBuilder(start) {
    const target = new RealEventTarget();
    globalThis.addEventListener = target.addEventListener.bind(target);
    globalThis.removeEventListener = target.removeEventListener.bind(target);
    const server = fakeSettingsApi(start);
    const handed = [];
    const view = await builder.openBuilder({
        api: server.api,
        builderApi: { read: async () => ({ build: build() }), save: async () => ({ build: build() }), keepalive: () => true, castSelection: async () => ({ items: [] }) },
        target: { id: ID },
        storage: null,
        loadStyles: () => null,
        gms: { house: [], custom: [] },
        rules: { lengths: { short: {} }, tiers: { housecat: {} } },
        settings: () => start,
        adoptSettings: next => handed.push(next),
        onClose() {},
    });
    dom.mount(view);
    await settle();
    return { view, server, handed };
}

async function openTab(view, id) {
    view.querySelector(`[data-bk-bld-tab='${id}'][role='tab']`).click();
    await waitFor(() => view.querySelector(`.bk-bld-panel[data-bk-bld-tab='${id}'] > *`));
    await settle();
}

describe('Campaign Builder: Written by, Change and Fine-tuning', () => {
    test('the Brief tab names the model with Change beside it, and Fine-tuning holds the same choice', async () => {
        const { view, server, handed } = await openBuilder(settingsView());
        const writer = view.querySelector('.bk-bld-writer');
        expect(writer.querySelector('.bk-bld-writer-row .bk-bld-writer-name').textContent).toBe('Current Neconyan connection (OpenRouter · Mist)');
        expect(writer.querySelector('.bk-bld-writer-row .bk-bld-change').textContent).toBe('Change');
        expect(writer.textContent).toContain('Same as scenario prep model.');
        expect(view.querySelectorAll('[data-bk-bld-bring]').map(node => node.dataset.bkBldBring)).toEqual(['cast', 'persona']);

        const fine = view.querySelector('[data-bk-bld-fine]');
        expect(fine.querySelector('summary').textContent).toBe('Fine-tuning');
        expect(fine.querySelector('[data-bk-builder-models]')).toBeNull();
        fine.open = true;
        fine.dispatchEvent(new MiniEvent('toggle'));
        const choice = fine.querySelector('[data-bk-builder-models]');
        expect(choice.querySelector('.bk-bld-fallbacks').textContent).toBe('Fallbacks');

        change(choice.querySelector('[data-bk-builder-model=\'primary\']'), 'profile:kimi');
        await settle();
        expect(server.puts.at(-1).patch).toEqual({ builder: { primary: { kind: 'profile', profileId: 'kimi' } } });
        expect(writer.querySelector('.bk-bld-writer-name').textContent).toBe('Kimi (k3)');
        expect(writer.textContent).not.toContain('Same as scenario prep model.');
        expect(handed.at(-1).values.builder.primary).toEqual({ kind: 'profile', profileId: 'kimi' });

        choice.querySelector('[data-bk-builder-mode=\'several\']').click();
        await settle();
        change(choice.querySelector('[data-bk-builder-model=\'plot\']'), 'profile:flat');
        await settle();
        expect(writer.querySelectorAll('.bk-bld-note').map(node => node.textContent)).toEqual(['Chapters and endings: Flat (f1)']);
        expect(writer.querySelector('.bk-bld-note').getAttribute('data-i18n-ignore')).toBe('true');
    });

    test('Simple Mode keeps Change and the truthful line, and trims Fine-tuning to one model', async () => {
        dom.document.documentElement.classList.add('neconyan-simple-mode');
        const saved = settingsView({ mode: 'several', primary: { kind: 'profile', profileId: 'kimi' }, steps: { questions: null, world: null, cast: null, plot: { kind: 'active' }, opening: null, review: null }, thinking: true });
        const { view, server } = await openBuilder(saved);
        const writer = view.querySelector('.bk-bld-writer');
        expect(writer.querySelector('.bk-bld-writer-name').textContent).toBe('Kimi (k3)');
        expect(writer.querySelectorAll('.bk-bld-note').map(node => node.textContent)).toEqual(['Chapters and endings: Current Neconyan connection (OpenRouter · Mist)']);
        expect(writer.querySelector('.bk-bld-change')).not.toBeNull();
        const fine = view.querySelector('[data-bk-bld-fine]');
        fine.open = true;
        fine.dispatchEvent(new MiniEvent('toggle'));
        expect(fine.querySelector('.bk-studio-segments').hidden).toBe(true);
        expect(fine.querySelectorAll('[data-bk-builder-job]').every(row => row.hidden)).toBe(true);
        expect(fine.querySelector('[data-bk-builder-think]').closest('.bk-field').hidden).toBe(true);
        expect(server.puts).toEqual([]);
    });

    test('a part a model wrote says who and when, with Change; a part you typed does not', async () => {
        const { view } = await openBuilder(settingsView());
        await openTab(view, 'premise');
        const premise = view.querySelector('[data-bk-bld-card=\'premise\'] .bk-bld-by');
        expect(premise.hidden).toBe(false);
        expect(premise.textContent).toBe('Written by Kimi K3, 21 DecChange');
        expect(premise.querySelector('.bk-bld-change')).not.toBeNull();
        await openTab(view, 'cast');
        expect(view.querySelector('[data-bk-bld-card=\'ally\'] .bk-bld-by').hidden).toBe(true);
        expect(view.querySelector('[data-bk-bld-card=\'people\'] .bk-bld-by').hidden).toBe(true);
    });
});
