/* global globalThis */
import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { MiniEvent, installMiniDom, settle, waitFor } from './boxes-and-kitties-mini-dom.js';

// The Campaign Builder screen (plan 1.2, 1.3, 1.6, 4.3) and its entries in Mine (plan 1.1, 2.2):
// tab roles and keys, status chips, the Brief tab, part editors that save as you type, the
// bottom bar, recovery and conflicts, and build cards with Duplicate, Export, Delete and Import.

const RealEventTarget = globalThis.EventTarget;
const RealEvent = globalThis.Event;
let builder;
let gallery;
let dom;
let page;

beforeAll(async () => {
    dom = installMiniDom();
    // dynamic-styles.js watches the head for late sheets as it loads.
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    builder = await import('../public/scripts/boxes-and-kitties/builder/index.js');
    gallery = await import('../public/scripts/boxes-and-kitties/views/scenario-gallery.js');
});

afterEach(() => {
    dom.document.body.replaceChildren();
    dom.document.documentElement.classList.remove('neconyan-simple-mode');
});

const ID = 'abcdefghijklmnopqrst';
const OTHER = 'bcdefghijklmnopqrstu';

function installPage() {
    const target = new RealEventTarget();
    globalThis.addEventListener = target.addEventListener.bind(target);
    globalThis.removeEventListener = target.removeEventListener.bind(target);
    page = { fire: type => target.dispatchEvent(new RealEvent(type)) };
}

function part(value, status = 'empty', locked = false) {
    return { value, status, locked, by: null, at: null, basis: null };
}

function build(extra = {}) {
    const empty = ['cast', 'places', 'loot', 'calamities', 'finale', 'endings', 'facts', 'encounters', 'bestiary', 'puzzles', 'bible', 'keepsakes'];
    return {
        schema: 'bk.build/1',
        id: ID,
        revision: 2,
        title: 'The Salt Road',
        sealed: false,
        brief: { text: 'Smugglers on a frozen coast', genres: [], mode: 'auto' },
        interview: { rounds: [], characterChecks: [] },
        parts: {
            premise: part({ title: 'The Salt Road', pitch: 'Ice and contraband.', genre: null, secondaryGenre: null, length: null, recommendedTier: null, intensity: null, setting: '', playerRole: '', objective: '', threat: '', notes: '' }, 'drafted'),
            core: part({ digest: '', places: [], acts: [] }),
            ally: part({ name: 'Ines', about: '' }, 'stale'),
            opening: part({ direction: '', pinned: null }),
            ...Object.fromEntries(empty.map(name => [name, part([])])),
        },
        proposals: [],
        setup: { gm: null, gmInStory: false, persona: { id: null, noteIds: [] }, castSelection: null, castFit: {}, lore: { books: [], pathfinder: true }, tier: null, length: null, webSearch: 'off', invited: [] },
        plays: [],
        ...extra,
    };
}

function memoryStorage(seed = {}) {
    const data = new Map(Object.entries(seed));
    return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
}

function fakeBuilderApi(answer) {
    const calls = [];
    return {
        calls,
        read: async id => { calls.push(['read', id]); return answer; },
        create: async body => { calls.push(['create', body]); return { build: build({ revision: 1 }) }; },
        save: async (id, body) => { calls.push(['save', id, body]); return { build: { ...answer.build, revision: body.revision + 1 } }; },
        saveVersion: async id => { calls.push(['version', id]); return { version: { n: 1, name: '2026-12-21 10:00 UTC' } }; },
        castSelection: async id => { calls.push(['cast', id]); return { id, items: [{ key: 'mira.png', name: 'Mira', role: 'starter' }] }; },
        keepalive: (method, path, body) => { calls.push(['keepalive', method, path, body]); return true; },
    };
}

async function open({ answer = { build: build() }, target = { id: ID }, storage = memoryStorage(), onClose = () => {}, settings = null, translate, gms = { house: [{ id: 'beau', kind: 'house', displayName: 'Beau' }], custom: [] } } = {}) {
    installPage();
    const builderApi = fakeBuilderApi(answer);
    const view = await builder.openBuilder({
        api: { castSelection: async () => ({ items: [] }), characters: async () => [] },
        builderApi,
        target,
        storage,
        loadStyles: () => null,
        translate,
        gms,
        genres: [{ id: 'high-fantasy', label: 'High Fantasy', content: { allowed: ['mild', 'dark'] } }],
        rules: { lengths: { short: {}, standard: {} }, tiers: { housecat: {}, 'alley-cat': {} } },
        lorebooks: { books: [{ name: 'Saltmarsh', entryCount: 3 }], maxAttached: 2 },
        settings: () => settings,
        onClose,
    });
    dom.mount(view);
    await settle();
    return { view, builderApi };
}

function type(control, value) {
    control.value = value;
    control.dispatchEvent(new MiniEvent('input'));
}

async function openTab(view, id) {
    view.querySelector(`[data-bk-bld-tab='${id}'][role='tab']`).click();
    await waitFor(() => view.querySelector(`.bk-bld-panel[data-bk-bld-tab='${id}'] > *`));
    await settle();
}

describe('Campaign Builder screen', () => {
    test('translates Cast and Difficulty in context without changing the tab or field IDs', async () => {
        const labels = { 'scoped.cast.title': 'Distribution', 'scoped.dice.difficulty': 'Difficulté' };
        const { view } = await open({ translate: (text, key) => labels[key] ?? text });
        expect(view.querySelector('[data-bk-bld-tab="cast"][role="tab"]').textContent).toBe('Distribution');
        await openTab(view, 'cast');
        expect(view.querySelector('[data-bk-bld-card="invited"]')).not.toBeNull();
        await openTab(view, 'party');
        const table = view.querySelector('[data-bk-bld-card="table"]');
        table.querySelector('.bk-bld-open').click();
        await settle();
        expect(view.textContent).toContain('Difficulté');
        expect(view.querySelector('[data-bk-bld-field="setup.tier"]')).not.toBeNull();
    });

    test('labels a sideways tab row with roles, roving focus and arrow keys', async () => {
        const { view } = await open();
        const list = view.querySelector('.bk-bld-tabs');
        expect(list.getAttribute('role')).toBe('tablist');
        const tabs = list.querySelectorAll('[role=tab]');
        expect(tabs.map(tab => tab.textContent)).toEqual(['Brief', 'Questions', 'Premise', 'World', 'Cast', 'Story', 'Opening', 'Party']);
        expect(tabs.map(tab => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false', 'false', 'false', 'false', 'false']);
        expect(tabs.map(tab => tab.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1', '-1', '-1', '-1', '-1']);
        const panel = view.querySelector('[role=tabpanel]');
        expect(panel.getAttribute('aria-labelledby')).toBe('bk-bld-tab-brief');
        tabs[0].dispatchEvent(new MiniEvent('keydown', { key: 'ArrowRight' }));
        expect(tabs[1].getAttribute('aria-selected')).toBe('true');
        expect(globalThis.document.activeElement).toBe(tabs[1]);
        tabs[1].dispatchEvent(new MiniEvent('keydown', { key: 'End' }));
        expect(tabs[7].getAttribute('aria-selected')).toBe('true');
        tabs[7].dispatchEvent(new MiniEvent('keydown', { key: 'ArrowRight' }));
        expect(tabs[0].getAttribute('aria-selected')).toBe('true');
        tabs[0].dispatchEvent(new MiniEvent('keydown', { key: 'ArrowLeft' }));
        expect(tabs[7].getAttribute('aria-selected')).toBe('true');
        expect(tabs.filter(tab => tab.getAttribute('tabindex') === '0')).toHaveLength(1);
    });

    test('a dot on Questions has a text equivalent', async () => {
        const rounds = [{ id: 'round-1', step: 'questions', askedBy: null, greeting: '', voiceFailed: null, questions: [
            { id: 'q-1', plain: 'Who runs the smuggling?', voiced: null, suggestions: [], answer: '', skipped: false },
            { id: 'q-2', plain: 'How cold is it?', voiced: null, suggestions: [], answer: 'Very', skipped: false },
            { id: 'q-3', plain: 'Any rivals?', voiced: null, suggestions: [], answer: '', skipped: false },
        ] }];
        const { view } = await open({ answer: { build: build({ interview: { rounds, characterChecks: [] } }) } });
        const tab = view.querySelector('[data-bk-bld-tab=\'questions\'][role=\'tab\']');
        expect(tab.getAttribute('aria-label')).toBe('Questions, 2 waiting');
        expect(tab.querySelector('.bk-bld-dot').hidden).toBe(false);
        expect(view.querySelector('[data-bk-bld-tab=\'world\'][role=\'tab\'] .bk-bld-dot').hidden).toBe(true);
        await openTab(view, 'questions');
        // Waiting questions first; the answered one sits in the 'Answered' list below them.
        expect(view.querySelectorAll('.bk-bld-round .bk-bld-q').map(node => node.textContent)).toEqual(['Who runs the smuggling?', 'Any rivals?']);
        expect(view.querySelectorAll('.bk-bld-answered .bk-bld-q').map(node => node.textContent)).toEqual(['How cold is it?']);
        expect(view.querySelector('.bk-bld-q').getAttribute('data-i18n-ignore')).toBe('true');
    });

    test('the header names the build and the save line follows autosave', async () => {
        const { view } = await open();
        expect(view.querySelector('.bk-bld-title').textContent).toBe('The Salt Road');
        expect(view.querySelector('.bk-bld-save').textContent).toBe('Saved');
        expect(view.querySelector('.bk-bld-save').getAttribute('role')).toBe('status');
    });

    test('Brief holds the brief, the Game Master pick, Bring along and Written by', async () => {
        const settings = { values: { preparation: { primary: { kind: 'profile', profileId: 'p1' } } }, storyteller: { profiles: [{ id: 'p1', name: 'Kimi', model: 'k3' }] } };
        const { view } = await open({ settings });
        const brief = view.querySelector('[data-bk-bld-field=\'brief\']');
        expect(brief.value).toBe('Smugglers on a frozen coast');
        expect(brief.getAttribute('maxlength')).toBe('8000');
        expect(view.textContent).toContain('What do you want to play?');
        expect(view.textContent).toContain('A setting, a fandom, a mood, a single scene. A few words is enough.');
        expect(view.querySelectorAll('.bk-section-title').map(node => node.textContent)).toEqual(['Who runs the table?', 'Bring along', 'Written by']);
        expect(view.querySelector('.bk-bld-writer-name').textContent).toBe('Kimi (k3)');
        expect(view.querySelectorAll('[data-bk-bld-bring]').map(node => node.dataset.bkBldBring)).toEqual(['lore', 'cast', 'persona']);
        await waitFor(() => view.querySelector('.bk-bld-gm .bk-gm-card'));
        expect(view.querySelector('.bk-bld-gm .bk-gm-card').getAttribute('aria-checked')).toBe('false');
        expect(view.querySelector('.bk-bld-gm .bk-section-title')).toBeNull();
        type(brief, 'x'.repeat(8000));
        expect(view.querySelector('.bk-bld-limit').hidden).toBe(false);
        expect(view.querySelector('.bk-bld-limit').textContent).toBe('The brief holds up to 8,000 characters. Shorten it to add more.');
        expect(view.bkBuilder.state.brief().text).toHaveLength(8000);
    });

    test('Written by follows the scenario prep model as Setup resolves it', async () => {
        const { writerLabel } = await import('../public/scripts/boxes-and-kitties/builder/brief.js');
        expect(writerLabel(null)).toBe('Current Neconyan connection (none connected yet)');
        expect(writerLabel({ values: { narrator: { kind: 'active' } }, storyteller: { active: { label: 'OpenRouter · Kimi' } } })).toBe('Current Neconyan connection (OpenRouter · Kimi)');
        expect(writerLabel({ values: { preparation: { primary: { kind: 'profile', profileId: 'gone' } } }, storyteller: { profiles: [] } })).toBe('Unavailable saved profile');
        expect(writerLabel({ values: { narrator: { kind: 'none' } } })).toBe('Offline preview (no model)');
    });

    test('picking a Game Master and lorebooks saves them in the build setup', async () => {
        const { view } = await open();
        await waitFor(() => view.querySelector('.bk-bld-gm .bk-gm-card'));
        view.querySelector('.bk-bld-gm .bk-gm-card[data-bk-gm=\'beau\']').click();
        expect(view.bkBuilder.state.setup().gm).toBe('beau');
        const lore = view.querySelector('[data-bk-bld-bring=\'lore\']');
        lore.open = true;
        lore.dispatchEvent(new MiniEvent('toggle', { bubbles: false }));
        const box = view.querySelector('[data-bk-lore-book=\'Saltmarsh\']');
        box.checked = true;
        box.dispatchEvent(new MiniEvent('change'));
        expect(view.bkBuilder.state.setup().lore.books).toEqual(['Saltmarsh']);
        expect(lore.querySelector('.bk-setup-cast-badge').textContent).toBe('1 attached');
    });

    test('part cards show a status chip and summary, and open an editor that saves as you type', async () => {
        const { view } = await open();
        await openTab(view, 'premise');
        const card = view.querySelector('[data-bk-bld-card=\'premise\']');
        expect(card.querySelector('.bk-bld-chip').textContent).toBe('Drafted');
        expect(card.querySelector('.bk-bld-summary').textContent).toBe('Ice and contraband.');
        const opener = card.querySelector('.bk-bld-open');
        expect(opener.getAttribute('aria-expanded')).toBe('false');
        opener.click();
        await settle();
        expect(opener.getAttribute('aria-expanded')).toBe('true');
        expect(opener.textContent).toBe('Close');
        const title = card.querySelector('[data-bk-bld-field=\'premise.title\']');
        expect(title.value).toBe('The Salt Road');
        type(title, 'The Salt Road North');
        expect(view.bkBuilder.state.value('premise').title).toBe('The Salt Road North');
        expect(card.querySelector('.bk-bld-chip').textContent).toBe('Edited by you');
        expect(view.querySelector('.bk-bld-title').textContent).toBe('The Salt Road North');
        expect(view.querySelector('.bk-bld-save').textContent).toBe('Saving...');
        const genre = card.querySelector('[data-bk-bld-field=\'premise.genre\']');
        genre.value = 'high-fantasy';
        genre.dispatchEvent(new MiniEvent('change'));
        expect(view.bkBuilder.state.value('premise').genre).toBe('high-fantasy');
        const levels = card.querySelector('[data-bk-bld-field=\'premise.intensity\']').querySelectorAll('option').map(option => option.getAttribute('value'));
        expect(levels).toEqual(['', 'mild', 'dark']);
    });

    test('every chip says its status in words: needs another look, locked and empty', async () => {
        const locked = build();
        locked.parts.endings = part([{ title: 'Thaw', epilogue: '' }], 'edited', true);
        const { view } = await open({ answer: { build: locked } });
        await openTab(view, 'cast');
        expect(view.querySelector('[data-bk-bld-card=\'ally\'] .bk-bld-chip').textContent).toBe('Needs another look');
        expect(view.querySelector('[data-bk-bld-card=\'people\'] .bk-bld-chip').textContent).toBe('Empty');
        expect(view.querySelector('[data-bk-bld-card=\'people\'] .bk-bld-summary').textContent).toBe('Nothing written yet.');
        expect(view.querySelector('[data-bk-bld-card=\'invited\'] .bk-bld-chip').hidden).toBe(true);
        await openTab(view, 'story');
        expect(view.querySelector('[data-bk-bld-card=\'endings\'] .bk-bld-chip').textContent).toBe('Locked');
    });

    test('places write names to the outline and descriptions to the places part', async () => {
        const { view } = await open();
        await openTab(view, 'world');
        view.querySelector('[data-bk-bld-card=\'places\'] .bk-bld-open').click();
        await settle();
        type(view.querySelector('[data-bk-bld-field=\'core.places.2\']'), 'The Ice Market');
        type(view.querySelector('[data-bk-bld-field=\'places.2.about\']'), 'Stalls on the frozen bay.');
        type(view.querySelector('[data-bk-bld-field=\'places.2.actions\']'), 'Haggle\n\nListen for rumours\n');
        const { state } = view.bkBuilder;
        expect(state.value('core').places[2]).toBe('The Ice Market');
        expect(state.value('places')[2]).toEqual({ about: 'Stalls on the frozen bay.', actions: ['Haggle', 'Listen for rumours'] });
        expect(view.querySelector('[data-bk-bld-card=\'places\'] .bk-bld-chip').textContent).toBe('Edited by you');
        expect(view.querySelector('[data-bk-bld-card=\'truth\'] .bk-bld-chip').textContent).toBe('Empty');
        expect(view.querySelector('[data-bk-bld-card=\'places\'] .bk-bld-summary').textContent).toBe('The Ice Market');
    });

    test('list parts add and remove rows, capped at their limit', async () => {
        const { view } = await open();
        await openTab(view, 'cast');
        view.querySelector('[data-bk-bld-card=\'people\'] .bk-bld-open').click();
        await settle();
        const add = () => view.querySelector('[data-bk-bld-list=\'cast\'] .bk-bld-add');
        add().click();
        add().click();
        type(view.querySelector('[data-bk-bld-field=\'cast.1.name\']'), 'Mara');
        expect(view.bkBuilder.state.value('cast')).toEqual([
            { name: '', role: '', secret: '', disposition: 'neutral' },
            { name: 'Mara', role: '', secret: '', disposition: 'neutral' },
        ]);
        view.querySelector('[data-bk-bld-list=\'cast\'] .bk-bld-remove').click();
        expect(view.bkBuilder.state.value('cast')).toEqual([{ name: 'Mara', role: '', secret: '', disposition: 'neutral' }]);
        expect(view.querySelector('[data-bk-bld-list=\'cast\'] .bk-bld-remove').getAttribute('aria-label')).toBe('Remove person 1');
        for (let i = 0; i < 8; i += 1) add().click();
        expect(view.bkBuilder.state.value('cast')).toHaveLength(8);
        expect(add().disabled).toBe(true);
        expect(view.querySelector('[data-bk-bld-list=\'cast\'] .bk-bld-count').textContent).toBe('8 of 8');
    });

    test('invited cards are read-only with an editable note on how they fit', async () => {
        const { view, builderApi } = await open({ answer: { build: build({ setup: { ...build().setup, castSelection: { id: OTHER, revision: 1, manifestHash: null } } }) } });
        await openTab(view, 'cast');
        await waitFor(() => view.querySelector('[data-bk-bld-card=\'invited\'] .bk-bld-summary').textContent === 'Mira');
        expect(builderApi.calls).toContainEqual(['cast', OTHER]);
        view.querySelector('[data-bk-bld-card=\'invited\'] .bk-bld-open').click();
        await settle();
        type(view.querySelector('[data-bk-bld-field=\'castFit\']'), 'Mira knows the ice roads.');
        expect(view.bkBuilder.state.setup().castFit).toEqual({ 'mira.png': 'Mira knows the ice roads.' });
    });

    test('a sealed build shows statuses only', async () => {
        const { view } = await open({ answer: { build: build({ sealed: true }) } });
        await openTab(view, 'premise');
        expect(view.querySelector('.bk-bld-open')).toBeNull();
        expect(view.querySelector('.bk-bld-summary').textContent).toBe('Sealed until the campaign ends.');
        expect(view.textContent).toContain('This build keeps its secrets sealed.');
        expect(view.querySelector('.bk-bld-head .bk-badge').textContent).toBe('Sealed');
    });

    test('a sealed build sends no words, and its written parts still read as written', async () => {
        const sealed = build({ sealed: true });
        // What the server sends for a sealed build: each part's status, never its words.
        sealed.parts = Object.fromEntries(Object.keys(sealed.parts).map(name => [name, { status: ['premise', 'core', 'facts'].includes(name) ? 'drafted' : 'empty', locked: false }]));
        const { view } = await open({ answer: { build: sealed } });
        await openTab(view, 'world');
        const chips = Object.fromEntries(view.querySelectorAll('[data-bk-bld-card]').map(card => [card.getAttribute('data-bk-bld-card'), card.querySelector('.bk-bld-chip').textContent]));
        expect(chips).toEqual({ truth: 'Drafted', places: 'Drafted', facts: 'Drafted', bible: 'Empty' });
    });

    test('the bottom bar saves a version after sending what is waiting', async () => {
        const { view, builderApi } = await open();
        const bar = view.querySelector('.bk-bld-bar');
        expect(bar.hidden).toBe(false);
        const version = view.querySelector('.bk-bld-version');
        expect(version.textContent).toBe('Save a version');
        type(view.querySelector('[data-bk-bld-field=\'brief\']'), 'Smugglers and saints');
        version.click();
        await settle();
        expect(builderApi.calls.map(call => call[0])).toEqual(['read', 'save', 'version']);
        expect(view.querySelector('.bk-bld-bar-note').textContent).toBe('Saved a version: 2026-12-21 10:00 UTC.');
    });

    test('a conflict shows the reason and a Reload button that reopens the build', async () => {
        const { view, builderApi } = await open();
        builderApi.save = async () => { throw Object.assign(new Error('x'), { status: 409, code: 'build_changed' }); };
        type(view.querySelector('[data-bk-bld-field=\'brief\']'), 'Changed here');
        await view.bkBuilder.state.flush();
        await settle();
        expect(view.querySelector('.bk-bld-alert').textContent).toBe('This build changed on another screen. Reload it and try again.');
        expect(view.querySelector('.bk-bld-alert').getAttribute('role')).toBe('alert');
        expect(view.querySelector('.bk-bld-save').textContent).toBe('Saved on this device only');
        const reload = view.querySelector('.bk-bld-reload');
        expect(reload.hidden).toBe(false);
        reload.click();
        await settle();
        const fresh = globalThis.document.querySelector('.bk-bld');
        expect(fresh).not.toBe(view);
        // The words typed here were kept on this device and are offered back.
        expect(fresh.querySelector('.bk-bld-restore').textContent).toBe('Restore what you typed on this device');
    });

    test('typing that never reached the account is offered back on reopen', async () => {
        const storage = memoryStorage({ [`neconyan:boxes-and-kitties:build-copy:v1:${ID}`]: JSON.stringify({ v: 1, id: ID, revision: 2, at: 1, pending: { brief: { text: 'Lost words', genres: [], mode: 'auto' } } }) });
        const { view } = await open({ storage });
        const recover = view.querySelector('.bk-bld-recover');
        expect(recover.hidden).toBe(false);
        recover.querySelector('.bk-bld-restore').click();
        await settle();
        expect(recover.hidden).toBe(true);
        expect(view.bkBuilder.state.brief().text).toBe('Lost words');
        expect(view.querySelector('[data-bk-bld-field=\'brief\']').value).toBe('Lost words');
    });

    test('a device copy the account already has is dropped silently', async () => {
        const key = `neconyan:boxes-and-kitties:build-copy:v1:${ID}`;
        const storage = memoryStorage({ [key]: JSON.stringify({ v: 1, id: ID, revision: 2, at: 1, pending: { brief: { text: 'Smugglers on a frozen coast', genres: [], mode: 'auto' } } }) });
        const { view } = await open({ storage });
        expect(view.querySelector('.bk-bld-recover').hidden).toBe(true);
        expect(storage.getItem(key)).toBeNull();
    });

    test('Back sends what is waiting and hands the build id to the gallery, and pagehide uses keepalive', async () => {
        const closed = [];
        const { view, builderApi } = await open({ onClose: id => closed.push(id) });
        type(view.querySelector('[data-bk-bld-field=\'brief\']'), 'Typed then left');
        page.fire('pagehide');
        expect(builderApi.calls.find(call => call[0] === 'keepalive')).toMatchObject(['keepalive', 'PUT', `/builds/${ID}`, { revision: 2 }]);
        view.querySelector('.bk-bld-back').click();
        await settle();
        expect(closed).toEqual([ID]);
        expect(builderApi.calls.filter(call => call[0] === 'save')).toHaveLength(1);
    });

    test('Build a campaign opens an empty build that is not saved until the first key', async () => {
        const { view, builderApi } = await open({ target: {} });
        expect(view.querySelector('.bk-bld-title').textContent).toBe('New campaign build');
        expect(view.querySelector('.bk-bld-save').textContent).toBe('');
        expect(builderApi.calls).toEqual([]);
        type(view.querySelector('[data-bk-bld-field=\'brief\']'), 'A lighthouse');
        await view.bkBuilder.state.flush();
        expect(builderApi.calls[0]).toEqual(['create', { origin: 'mine', brief: { text: 'A lighthouse', genres: [], mode: 'auto' } }]);
    });

    test('Build out creates the build from the scenario and opens it', async () => {
        installPage();
        const builderApi = fakeBuilderApi({ build: build() });
        const view = await builder.openBuilder({ api: {}, builderApi, target: { scenarioId: OTHER }, storage: memoryStorage(), loadStyles: () => null, onClose() {} });
        expect(builderApi.calls[0]).toEqual(['create', { scenarioId: OTHER }]);
        expect(view.dataset.bkBuildId).toBe(ID);
    });

    test('a build made by a newer version opens read-only', async () => {
        const { view } = await open({ answer: { build: { id: ID, title: 'From the future', sealed: false }, readOnly: true, notice: 'Made by a newer version of Neconyan' } });
        expect(view.querySelector('.bk-bld-readonly').textContent).toBe('Made by a newer version of Neconyan. Update Neconyan to change it.');
        expect(view.querySelector('.bk-bld-tabs')).toBeNull();
        expect(view.querySelector('.bk-bld-bar')).toBeNull();
    });
});

describe('Campaign builds in Mine', () => {
    function galleryApi({ builds = [], limits = { builds: 40 } } = {}) {
        const calls = [];
        const api = {
            calls,
            scenarios: async () => ({ bundled: [], mine: [{ id: 'cccccccccccccccccccc', title: 'Wren Copy', source: 'user', genre: 'cosy-mystery', length: 'short', updatedAt: '2026-12-20T10:00:00.000Z' }] }),
            async call(method, path, body) {
                calls.push([method, path, body]);
                if (method === 'GET' && path === '/builds') return { builds, limits };
                if (path.endsWith('/copy')) return { build: { id: OTHER, title: 'The Salt Road (copy)' } };
                if (path === '/builds/import') return { build: { id: OTHER, title: 'Imported Road' }, notices: ['Parts the game does not use were left out'], missingBooks: ['Saltmarsh'] };
                return {};
            },
            castSelection: async () => ({ items: [] }),
            scenarioExportUrl: id => `/api/boxes-and-kitties/scenarios/${id}/export`,
        };
        return api;
    }

    async function mount(options = {}) {
        const api = galleryApi(options);
        const opened = [];
        const view = gallery.createScenarioGallery({
            scenarios: await api.scenarios(),
            api,
            onPick() {},
            onEdit() {},
            onBuild: async target => { opened.push(target); },
            onPlay: options.onPlay ?? null,
            srp: { slot: globalThis.document.createElement('div'), settings: () => null, context: () => ({}) },
        });
        dom.mount(view.element);
        await settle();
        view.element.querySelector('[data-bk-scn-tab=\'mine\']').click();
        await settle();
        return { view, api, opened, root: view.element };
    }

    const SALT = { id: ID, title: 'The Salt Road', pitch: 'Ice and contraband.', genre: null, length: null, progress: { done: 4, total: 12, label: 'In progress: 4 of 12 parts' }, sealed: false, updatedAt: '2026-12-21T09:00:00.000Z', plays: 0, readOnly: false };

    test('lists builds and scenarios together, newest first, with the count in the tab', async () => {
        const { root } = await mount({ builds: [SALT, { ...SALT, id: OTHER, title: 'Old Sealed', sealed: true, progress: { label: 'Ready to play' }, updatedAt: '2026-12-01T09:00:00.000Z' }] });
        expect(root.querySelector('[data-bk-scn-tab=\'mine\']').textContent).toBe('Mine (3)');
        expect(root.querySelectorAll('.bk-scn-list .bk-scn-card').map(node => node.dataset.bkSource)).toEqual(['build', 'user', 'build']);
        const card = root.querySelector(`[data-build-id='${ID}']`);
        expect(card.querySelectorAll('.bk-badge').map(node => node.textContent)).toEqual(['Campaign build']);
        expect(card.querySelector('[data-bk-build-progress]').textContent).toBe('In progress: 4 of 12 parts');
        expect(root.querySelector(`[data-build-id='${OTHER}']`).querySelectorAll('.bk-badge').map(node => node.textContent)).toEqual(['Campaign build', 'Sealed']);
        expect(card.querySelectorAll('.bk-scn-action').map(node => node.textContent)).toEqual(['Edit', 'Duplicate', 'Export', 'Make a kamige from this', 'Delete']);
        // More than three actions lay out as an equal grid; a player scenario with 'Build out' does too.
        expect(card.querySelector('.bk-scn-actions').dataset.bkGrid).toBe('true');
        const scenario = root.querySelector('[data-bk-source=\'user\']');
        expect(scenario.querySelectorAll('.bk-scn-action').map(node => node.textContent)).toEqual(['Edit', 'Build out', 'Export', 'Delete']);
        expect(scenario.querySelector('.bk-scn-actions').dataset.bkGrid).toBe('true');
        expect(card.querySelector('[data-bk-build-export]').getAttribute('href')).toBe(`/api/boxes-and-kitties/builds/${ID}/export`);
        expect(card.querySelector('[data-bk-build-export]').getAttribute('download')).toBe('the-salt-road.bk-build.json');
    });

    test('builds that arrive late leave the ready-made cards alone, so a press under way still counts', async () => {
        const api = galleryApi();
        let arrive;
        api.call = () => new Promise(resolve => { arrive = () => resolve({ builds: [SALT], limits: { builds: 40 } }); });
        const picked = [];
        const view = gallery.createScenarioGallery({
            scenarios: { ...await api.scenarios(), bundled: [{ id: 'crown', title: 'Crown', genre: 'high-fantasy', length: 'short' }] },
            api,
            onPick: card => { picked.push(card.id); },
            onBuild: async () => {},
            srp: { slot: globalThis.document.createElement('div'), settings: () => null, context: () => ({}) },
        });
        dom.mount(view.element);
        const card = view.element.querySelector('[data-scenario-id=\'crown\']');
        arrive();
        await settle();
        expect(view.element.querySelector('[data-bk-scn-tab=\'mine\']').textContent).toBe('Mine (2)');
        expect(view.element.querySelector('[data-scenario-id=\'crown\']') === card).toBe(true);
        card.querySelector('.bk-scn-pick').click();
        expect(picked).toEqual(['crown']);
        // Mine, open while the list is read again, only redraws for a real change.
        view.element.querySelector('[data-bk-scn-tab=\'mine\']').click();
        const build = view.element.querySelector(`[data-build-id='${ID}']`);
        const again = view.showBuild(ID);
        const shown = view.element.querySelector(`[data-build-id='${ID}']`);
        arrive();
        await again;
        expect(build).not.toBeNull();
        expect(view.element.querySelector(`[data-build-id='${ID}']`) === shown).toBe(true);
    });

    test('\'Build a campaign\', \'Build out\' and Edit open the builder', async () => {
        const { root, opened } = await mount({ builds: [SALT] });
        const toolbar = root.querySelector('.bk-scn-toolbar');
        expect(toolbar.children.map(node => node.textContent)).toEqual(['Make your own', 'Import a file', 'Build a campaign']);
        expect(root.querySelector('.bk-scn-build').hidden).toBe(false);
        // Bundled keeps its original two-button toolbar.
        root.querySelector('[data-bk-scn-tab=\'bundled\']').click();
        expect(root.querySelector('.bk-scn-build').hidden).toBe(true);
        root.querySelector('[data-bk-scn-tab=\'mine\']').click();
        expect(root.querySelector('.bk-scn-build').hidden).toBe(false);
        root.querySelector('.bk-scn-build').click();
        await settle();
        root.querySelector('[data-bk-scn-build]').click();
        await settle();
        root.querySelector(`[data-bk-build-edit='${ID}']`).click();
        await settle();
        root.querySelector(`[data-bk-build='${ID}']`).click();
        await settle();
        expect(opened).toEqual([{}, { scenarioId: 'cccccccccccccccccccc' }, { id: ID }, { id: ID }]);
        expect(root.querySelector('[data-bk-scn-build]').textContent).toBe('Build out');
    });

    test('\'Play\' leads a build card, needs the premise, and the card says how often it was played', async () => {
        const played = [];
        const { root } = await mount({
            builds: [{ ...SALT, playable: true, plays: 3 }, { ...SALT, id: OTHER, title: 'Brief only', playable: false, plays: 1, progress: { label: 'Brief only' } }],
            onPlay: async id => { played.push(id); },
        });
        const card = root.querySelector(`[data-build-id='${ID}']`);
        expect(card.querySelectorAll('.bk-scn-action').map(node => node.textContent)).toEqual(['Play', 'Edit', 'Duplicate', 'Export', 'Make a kamige from this', 'Delete']);
        expect(card.querySelector('[data-bk-build-progress]').textContent).toBe('In progress: 4 of 12 parts. Played 3 times');
        const other = root.querySelector(`[data-build-id='${OTHER}']`);
        expect(other.querySelector('[data-bk-build-progress]').textContent).toBe('Brief only. Played once');
        expect(other.querySelector('[data-bk-build-play]').disabled).toBe(true);
        card.querySelector(`[data-bk-build-play='${ID}']`).click();
        await settle();
        expect(played).toEqual([ID]);
    });

    test('a build that cannot be played says why on the gallery', async () => {
        const { root } = await mount({ builds: [{ ...SALT, playable: true }], onPlay: async () => { throw new Error('Some of this build needs another look before it can be played: the finale.'); } });
        root.querySelector(`[data-bk-build-play='${ID}']`).click();
        await settle();
        expect(root.querySelector('.bk-scn-status').textContent).toBe('Some of this build needs another look before it can be played: the finale.');
    });

    test('at 40 builds a new one is refused with a message', async () => {
        const { root, opened } = await mount({ builds: Array.from({ length: 40 }, (_, at) => ({ ...SALT, id: `${'a'.repeat(18)}${String.fromCharCode(97 + Math.floor(at / 26))}${String.fromCharCode(97 + (at % 26))}` })) });
        root.querySelector('.bk-scn-build').click();
        await settle();
        expect(opened).toEqual([]);
        expect(root.querySelector('.bk-scn-status').textContent).toBe('You have 40 campaign builds, the most the game keeps. Delete one you no longer need, then try again.');
    });

    test('Duplicate copies a build and Delete takes two presses', async () => {
        const { root, api } = await mount({ builds: [SALT] });
        root.querySelector(`[data-bk-build-copy='${ID}']`).click();
        await settle();
        expect(api.calls).toContainEqual(['POST', `/builds/${ID}/copy`, {}]);
        expect(root.querySelector('.bk-scn-status').textContent).toBe('The Salt Road (copy) is in Mine.');
        root.querySelector(`[data-bk-build-delete='${ID}']`).click();
        expect(root.querySelector(`[data-bk-build-delete='${ID}']`).textContent).toBe('Delete for good');
        expect(api.calls.some(call => call[0] === 'DELETE')).toBe(false);
        root.querySelector(`[data-bk-build-delete='${ID}']`).click();
        await settle();
        expect(api.calls).toContainEqual(['DELETE', `/builds/${ID}`, undefined]);
        expect(root.querySelector('.bk-scn-status').textContent).toBe('The Salt Road was deleted.');
    });

    test('\'Import a file\' also takes a campaign build file and reports what it left out', async () => {
        const { root, api } = await mount();
        const input = root.querySelector('input.bk-scn-file');
        expect(input.parentNode).toBe(root);
        const file = { size: 600 * 1024, text: async () => JSON.stringify({ schema: 'bk.build-file/1', build: { title: 'Imported Road' } }) };
        Object.defineProperty(input, 'files', { value: [file], configurable: true });
        input.dispatchEvent(new MiniEvent('change'));
        await settle();
        expect(api.calls.find(call => call[1] === '/builds/import')[2].schema).toBe('bk.build-file/1');
        expect(root.querySelector('.bk-scn-status').textContent).toBe('Imported Road was imported. Parts the game does not use were left out. Lorebooks you do not have: Saltmarsh.');
    });
});

// Writing, revising, locking and checking from the part cards (plan 1.6, 1.7, 2.4, 3.7, 4.3).
describe('Campaign Builder jobs on the cards', () => {
    function jobServer(start, routes = {}) {
        const server = { build: start, calls: [], acts: [] };
        server.api = {
            castSelection: async () => ({ items: [] }),
            characters: async () => [],
            call: async (method, path, body, _stop, extra) => {
                server.calls.push({ method, path: path.replace(`/builds/${ID}`, ''), body, extra });
                const key = `${method} ${path.replace(`/builds/${ID}`, '')}`;
                const answer = routes[key] ?? routes[`${method} *`];
                if (typeof answer === 'function') return answer(body, server);
                if (answer !== undefined) return answer;
                if (key === 'GET /job') return { job: null, generations: [] };
                if (key === 'POST /estimate') return { plan: { requests: 15, thinking: 0 } };
                throw Object.assign(new Error('not found'), { status: 404 });
            },
        };
        server.builderApi = { ...fakeBuilderApi({ build: start }), read: async () => ({ build: server.build }) };
        return server;
    }

    async function openJobs(server, extra = {}) {
        installPage();
        const view = await builder.openBuilder({
            api: server.api, builderApi: server.builderApi, target: { id: ID }, storage: memoryStorage(), loadStyles: () => null,
            gms: { house: [], custom: [] }, genres: [], rules: {}, lorebooks: { books: [] }, settings: () => null, onClose() {}, ...extra,
        });
        dom.mount(view);
        await settle();
        return view;
    }

    const done = (action, result, status = 'completed') => ({ job: null, generations: [{ operationId: 'op1', status, retryable: status !== 'completed', run: { action }, result }] });
    const close = view => view.bkBuilder.close();

    test('an empty part offers \'Write this part\' and runs a write for that part only', async () => {
        const server = jobServer(build(), { 'POST /run': { job: { jobId: 'j1', action: 'write', progress: null }, generation: { operationId: 'op1', run: { action: 'write' } } } });
        let finished = false;
        server.api.call = (call => async (method, path, body, stop, extra) => (path.endsWith('/job') && finished ? done('write', { written: ['facts'], failed: [] }) : call(method, path, body, stop, extra)))(server.api.call);
        const view = await openJobs(server);
        expect(view.querySelector('.bk-bld-primary').textContent).toBe('Ask me questions');
        await openTab(view, 'world');
        const card = view.querySelector('[data-bk-bld-card=\'facts\']');
        expect(card.querySelector('.bk-bld-write').hidden).toBe(false);
        expect(card.querySelector('.bk-bld-change-open').hidden).toBe(true);
        card.querySelector('.bk-bld-write').click();
        await waitFor(() => server.calls.some(call => call.path === '/run'));
        expect(server.calls.find(call => call.path === '/run').body).toEqual({ revision: 2, action: 'write', parts: ['facts'] });
        finished = true;
        server.build = build({ revision: 3, parts: { ...build().parts, facts: part(['The ice talks at night.'], 'drafted') } });
        await waitFor(() => view.querySelector('.bk-bld-bar-note').textContent === 'Wrote 1 part.', 4000);
        expect(card.querySelector('.bk-bld-chip').textContent).toBe('Drafted');
        expect(card.querySelector('.bk-bld-summary').textContent).toBe('The ice talks at night.');
        close(view);
    }, 20000);

    test('a failed part keeps its words, names the reason and offers \'Try again\'', async () => {
        const failed = done('write', { written: [], failed: [{ part: 'facts', reason: 'timeout' }], waiting: ['puzzles'] }, 'failed');
        const view = await openJobs(jobServer(build(), { 'GET /job': failed }));
        await openTab(view, 'world');
        const card = view.querySelector('[data-bk-bld-card=\'facts\']');
        await waitFor(() => !card.querySelector('.bk-bld-card-state').hidden);
        expect(card.querySelector('.bk-bld-card-state').textContent).toBe('Not written: the model took too long.');
        expect(card.querySelector('.bk-bld-card-state').classList.contains('bk-error')).toBe(true);
        expect(card.querySelector('.bk-bld-retry').hidden).toBe(false);
        expect(card.querySelector('.bk-bld-chip').textContent).toBe('Empty');
        await openTab(view, 'story');
        expect(view.querySelector('[data-bk-bld-card=\'puzzles\'] .bk-bld-card-state').textContent).toBe('Not written: a part it builds on was not written.');
        close(view);
    });

    test('the padlock is a toggle that locks the card\'s parts, and a locked part offers nothing to write', async () => {
        const server = jobServer(build({ parts: { ...build().parts, facts: part(['A fact'], 'edited') } }), {
            'PUT ': body => ({ build: build({ revision: 3, parts: { ...build().parts, facts: part(['A fact'], 'edited', body.parts.facts.locked) } }) }),
        });
        const view = await openJobs(server);
        await openTab(view, 'world');
        const card = view.querySelector('[data-bk-bld-card=\'facts\']');
        const lock = card.querySelector('.bk-bld-lock');
        expect(lock.getAttribute('aria-label')).toBe('Lock Facts');
        expect(lock.getAttribute('aria-pressed')).toBe('false');
        expect(card.querySelector('.bk-bld-change-open').hidden).toBe(false);
        lock.click();
        await waitFor(() => lock.getAttribute('aria-pressed') === 'true');
        expect(server.calls.find(call => call.method === 'PUT').body).toEqual({ revision: 2, parts: { facts: { locked: true } } });
        expect(card.querySelector('.bk-bld-chip').textContent).toBe('Locked');
        expect(card.querySelector('.bk-bld-change-open').hidden).toBe(true);
        expect(card.querySelector('.bk-bld-write').hidden).toBe(true);
        close(view);
    });

    test('\'Ask for a change\' sends the words and one chip for one part, and the suggestion takes focus', async () => {
        const proposal = { id: 'facts-j1', part: 'facts', after: ['Darker fact one.', 'Darker fact two.'], coverage: 'Made both facts darker.', stale: false };
        const written = build({ parts: { ...build().parts, facts: part(['Fact one.', 'Fact two.'], 'drafted') } });
        let finished = false;
        const server = jobServer(written, {
            'POST /run': { job: { jobId: 'j1', action: 'revise', parts: ['facts'], progress: { total: 1, done: 0, running: ['facts'], parts: { facts: 'running' } } }, generation: { operationId: 'op1', run: { action: 'revise' } } },
            'GET /job': () => (finished ? done('revise', { proposal, failed: [] }) : { job: null, generations: [] }),
        });
        const view = await openJobs(server);
        await openTab(view, 'world');
        const card = view.querySelector('[data-bk-bld-card=\'facts\']');
        card.querySelector('.bk-bld-change-open').click();
        const form = card.querySelector('.bk-bld-revise');
        expect(form.querySelector('label').textContent).toBe('What should change?');
        expect(form.querySelectorAll('[data-bk-chip]').map(node => node.textContent)).toEqual(['Darker', 'Funnier', 'More detail', 'Rename', 'Tie it to my character']);
        form.querySelector('textarea').value = 'Make the ice feel alive';
        form.querySelector('[data-bk-chip=\'darker\']').click();
        expect(form.querySelector('[data-bk-chip=\'darker\']').getAttribute('aria-pressed')).toBe('true');
        form.querySelector('.bk-bld-ask-change').click();
        await waitFor(() => server.calls.some(call => call.path === '/run'));
        expect(server.calls.find(call => call.path === '/run').body).toEqual({ revision: 2, action: 'revise', parts: ['facts'], instruction: 'Make the ice feel alive', chip: 'darker' });
        finished = true;
        server.build = { ...written, revision: 3, proposals: [proposal] };
        await waitFor(() => card.querySelector('.bk-bld-suggest'), 4000);
        const box = card.querySelector('.bk-bld-suggest');
        expect(box.querySelector('.bk-bld-item-title').textContent).toBe('Generated suggestion');
        expect(box.querySelector('.bk-bld-suggest-text').textContent).toBe('Darker fact one.\nDarker fact two.');
        expect(box.textContent).toContain('What changed: Made both facts darker.');
        await waitFor(() => globalThis.document.activeElement === box);
        expect(view.querySelector('.bk-bld-bar-note').textContent).toBe('A suggestion is waiting on the part.');
        expect(view.querySelector('[data-bk-bld-tab=\'world\'][role=\'tab\']').getAttribute('aria-label')).toBe('World, 1 waiting');
        close(view);
    }, 20000);

    test('\'Use suggestion\' and \'Discard\' go to the account; a stale one asks twice; a locked part says why', async () => {
        const stale = { id: 'facts-j1', part: 'facts', after: ['New fact.'], coverage: '', stale: true };
        const server = jobServer(build({ parts: { ...build().parts, facts: part(['Mine.'], 'edited') }, proposals: [stale] }), {
            'POST /proposals/facts-j1/accept': body => ({ build: build({ revision: 3, parts: { ...build().parts, facts: part(['New fact.'], 'drafted') }, proposals: [], accepted: body }) }),
        });
        const view = await openJobs(server);
        await openTab(view, 'world');
        const card = view.querySelector('[data-bk-bld-card=\'facts\']');
        expect(card.querySelector('.bk-bld-stale').textContent).toBe('You changed this part while it was being written');
        const use = card.querySelector('.bk-bld-use');
        expect(use.textContent).toBe('Use suggestion');
        use.click();
        await settle();
        expect(use.textContent).toBe('Replace my changes');
        expect(server.calls.some(call => call.path.includes('/accept'))).toBe(false);
        use.click();
        await waitFor(() => !card.querySelector('.bk-bld-suggest'));
        expect(server.calls.find(call => call.path.includes('/accept')).body).toEqual({ revision: 2, confirmStale: true });
        expect(card.querySelector('.bk-bld-summary').textContent).toBe('New fact.');
        close(view);

        const lockedServer = jobServer(build({ parts: { ...build().parts, facts: part(['Mine.'], 'edited', true) }, proposals: [{ ...stale, stale: false }] }), {
            'DELETE /proposals/facts-j1': { build: build({ revision: 3, parts: { ...build().parts, facts: part(['Mine.'], 'edited', true) } }) },
        });
        const locked = await openJobs(lockedServer);
        await openTab(locked, 'world');
        const lockedCard = locked.querySelector('[data-bk-bld-card=\'facts\']');
        expect(lockedCard.querySelector('.bk-bld-locked-note').textContent).toBe('Unlock this part before accepting changes');
        expect(lockedCard.querySelector('.bk-bld-use').disabled).toBe(true);
        lockedCard.querySelector('.bk-bld-suggest .bk-bld-discard').click();
        await waitFor(() => !lockedCard.querySelector('.bk-bld-suggest'));
        expect(lockedServer.calls.find(call => call.method === 'DELETE').path).toBe('/proposals/facts-j1');
        close(locked);
    });

    test('a part that needs another look offers \'Update this part\'', async () => {
        const server = jobServer(build());
        const view = await openJobs(server);
        await openTab(view, 'cast');
        const card = view.querySelector('[data-bk-bld-card=\'ally\']');
        expect(card.querySelector('.bk-bld-chip').textContent).toBe('Needs another look');
        expect(card.querySelector('.bk-bld-update').hidden).toBe(false);
        card.querySelector('.bk-bld-update').click();
        await waitFor(() => server.calls.some(call => call.path === '/run'));
        expect(server.calls.find(call => call.path === '/run').body).toEqual({ revision: 2, action: 'revise', parts: ['ally'], chip: 'update' });
        close(view);
    });

    test('a job found on open is followed with Stop, and a stopped one offers \'Carry on\'', async () => {
        let stage = 'running';
        const live = { jobId: 'j1', status: 'running', action: 'write', parts: ['facts', 'cast'], progress: { total: 2, done: 1, running: ['cast'], parts: { facts: 'done', cast: 'running' }, thinking: false } };
        const server = jobServer(build(), {
            'GET /job': () => (stage === 'running'
                ? { job: live, generations: [{ operationId: 'op1', jobId: 'j1', status: 'running', run: { action: 'write' } }] }
                : { job: null, generations: [{ operationId: 'op1', jobId: 'j1', status: 'cancelled', reason: 'stopped', retryable: true, run: { action: 'write' } }] }),
            'POST /generations/op1/stop': () => { stage = 'stopped'; return { generation: { operationId: 'op1', status: 'cancelled' } }; },
            'POST /generations/op1/retry': { job: { ...live, progress: null }, generation: { operationId: 'op1', status: 'running', attempt: 2, run: { action: 'write' } } },
        });
        const view = await openJobs(server);
        await waitFor(() => view.querySelector('.bk-bld-primary').textContent === 'Stop');
        await waitFor(() => view.querySelector('.bk-bld-progress').textContent === 'Writing the cast: 1 of 2 parts done');
        await openTab(view, 'cast');
        expect(view.querySelector('[data-bk-bld-card=\'people\'] .bk-bld-card-state').textContent).toBe('Being written now...');
        view.querySelector('.bk-bld-primary').click();
        await waitFor(() => view.querySelector('.bk-bld-primary').textContent === 'Carry on', 4000);
        expect(view.querySelector('.bk-bld-bar-note').textContent).toBe('Stopped. Everything already written stays.');
        stage = 'running';
        view.querySelector('.bk-bld-primary').click();
        await waitFor(() => server.calls.some(call => call.path === '/generations/op1/retry'));
        await waitFor(() => view.querySelector('.bk-bld-primary').textContent === 'Stop');
        close(view);
    }, 20000);

    test('with every part written the bar reads \'Play\', needs no model, and plays after saving', async () => {
        const full = Object.fromEntries(Object.entries(build().parts).map(([name, record]) => [name, part(name === 'opening' ? { direction: 'At the quay.', pinned: null } : name === 'core' ? { digest: 'Truth.', places: ['A'], acts: [] } : ['premise', 'ally'].includes(name) ? record.value : ['Written.'], 'drafted')]));
        const played = [];
        const view = await openJobs(jobServer(build({ parts: full })), { onPlay: async id => { played.push(id); } });
        const primary = view.querySelector('.bk-bld-primary');
        expect(primary.textContent).toBe('Play');
        expect(primary.dataset.bkMode).toBe('play');
        primary.click();
        await waitFor(() => played.length === 1);
        expect(played).toEqual([ID]);
        close(view);
    });

    test('a refused Play keeps the builder open and says why', async () => {
        const full = Object.fromEntries(Object.entries(build().parts).map(([name, record]) => [name, part(name === 'opening' ? { direction: 'At the quay.', pinned: null } : name === 'core' ? { digest: 'Truth.', places: ['A'], acts: [] } : ['premise', 'ally'].includes(name) ? record.value : ['Written.'], 'drafted')]));
        const view = await openJobs(jobServer(build({ parts: full })), { onPlay: async () => { throw new Error('This build needs its premise before it can be played.'); } });
        view.querySelector('.bk-bld-primary').click();
        await waitFor(() => view.querySelector('.bk-bld-job-alert').textContent);
        expect(view.querySelector('.bk-bld-job-alert').textContent).toBe('This build needs its premise before it can be played.');
        expect(view.querySelector('.bk-bld-primary').disabled).toBe(false);
        close(view);
    });

    test('the opening tab keeps a first scene to start every campaign on', async () => {
        const view = await openJobs(jobServer(build()));
        await openTab(view, 'opening');
        const card = view.querySelector('[data-bk-bld-card=\'opening\']');
        card.querySelector('.bk-bld-open').click();
        await settle();
        const fields = card.querySelectorAll('textarea');
        expect(fields.length).toBe(2);
        type(fields[1], 'The quay is quiet at dawn.');
        await settle();
        expect(view.bkBuilder.state.value('opening')).toEqual({ direction: '', pinned: { text: 'The quay is quiet at dawn.' } });
        close(view);
    });

    test('\'Check the campaign\' lists findings that change nothing, each with \'Ask for this change\'', async () => {
        const written = build({ parts: { ...build().parts, facts: part(['Fact one.'], 'drafted') } });
        const findings = [{ id: 'finding-1', part: 'facts', issue: 'The second fact contradicts the truth.', suggestion: 'Make the second fact a rumour.' }];
        const view = await openJobs(jobServer(written, { 'GET /job': done('review', { findings, reviewedRevision: 2, failed: [] }) }));
        const box = await waitFor(() => view.querySelector('.bk-bld-findings:not([hidden])'));
        expect(box.querySelector('h3').textContent).toBe('What the check found');
        expect(box.querySelectorAll('.bk-bld-finding p').map(node => node.textContent)).toEqual(['The facts', 'The second fact contradicts the truth.', 'Make the second fact a rumour.']);
        box.querySelector('.bk-bld-finding-ask').click();
        await waitFor(() => view.querySelector('[data-bk-bld-card=\'facts\'] .bk-bld-revise textarea'));
        expect(view.querySelector('.bk-bld-panel').dataset.bkBldTab).toBe('world');
        expect(view.querySelector('[data-bk-bld-card=\'facts\'] .bk-bld-revise textarea').value).toBe('Make the second fact a rumour.');
        box.querySelector('.bk-bld-findings-close').click();
        expect(box.hidden).toBe(true);
        close(view);
    });

    test('Versions in Fine-tuning restore after keeping the current build, and delete with two presses', async () => {
        const server = jobServer(build(), {
            'GET /versions': { versions: [{ n: 1, name: 'Before the cast', at: '2026-12-21T10:00:00.000Z', readOnly: false }, { n: 2, name: 'Draft two', at: '2026-12-21T11:00:00.000Z', readOnly: false }], limit: 20 },
            'POST /versions/1/restore': { build: build({ revision: 3 }) },
            'DELETE /versions/2': { n: 2, removed: true },
        });
        const view = await openJobs(server);
        const fine = view.querySelector('[data-bk-bld-fine]');
        fine.open = true;
        fine.dispatchEvent(new MiniEvent('toggle'));
        const list = await waitFor(() => fine.querySelector('.bk-bld-version-row') && fine.querySelector('.bk-bld-versions-box'));
        expect(list.querySelector('[role=status]').textContent).toBe('2 of 20 versions kept.');
        expect(list.querySelectorAll('.bk-bld-version-row .bk-bld-item-title').map(node => node.textContent)).toEqual(['Draft two', 'Before the cast']);
        const remove = list.querySelector('[data-bk-version=\'2\'] .bk-bld-version-delete');
        remove.click();
        expect(remove.textContent).toBe('Delete for good');
        remove.click();
        await waitFor(() => server.calls.some(call => call.method === 'DELETE'));
        list.querySelector('[data-bk-version=\'1\'] .bk-bld-version-restore').click();
        await waitFor(() => server.calls.some(call => call.path === '/versions/1/restore'));
        expect(server.calls.find(call => call.path === '/versions/1/restore').body).toEqual({ revision: 2 });
        await waitFor(() => globalThis.document.querySelector('.bk-bld') !== view);
        globalThis.document.querySelector('.bk-bld').bkBuilder.close();
    });
});
