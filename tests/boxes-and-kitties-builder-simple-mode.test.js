/* global globalThis */
import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import { installMiniDom, settle } from './boxes-and-kitties-mini-dom.js';

// Simple Mode shows the Campaign Builder trimmed (plan 1.11): 'Save a version' and Export are
// hidden and the bar leaves no empty strip; editing, autosave, Duplicate, Delete and the
// 'Written by' line stay. B&K reads Simple Mode from the class on the page root (no host import),
// and follows the host's change event without a reload.

const RealEventTarget = globalThis.EventTarget;
const RealEvent = globalThis.Event;
const ID = 'abcdefghijklmnopqrst';
let builder;
let gallery;
let dom;
let fire;

beforeAll(async () => {
    dom = installMiniDom();
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    builder = await import('../public/scripts/boxes-and-kitties/builder/index.js');
    gallery = await import('../public/scripts/boxes-and-kitties/views/scenario-gallery.js');
});

afterEach(() => {
    dom.document.body.replaceChildren();
    simple(false);
});

function simple(on) {
    dom.document.documentElement.classList.toggle('neconyan-simple-mode', on);
}

function installPage() {
    const target = new RealEventTarget();
    globalThis.addEventListener = target.addEventListener.bind(target);
    globalThis.removeEventListener = target.removeEventListener.bind(target);
    fire = type => target.dispatchEvent(new RealEvent(type));
}

function build() {
    const parts = Object.fromEntries(['premise', 'core', 'ally', 'opening', 'cast', 'places', 'loot', 'calamities', 'finale', 'endings', 'facts', 'encounters', 'bestiary', 'puzzles', 'bible', 'keepsakes']
        .map(part => [part, { value: ['premise', 'core', 'ally', 'opening'].includes(part) ? {} : [], status: 'empty', locked: false }]));
    return {
        id: ID,
        revision: 1,
        title: 'Quiet Build',
        sealed: false,
        brief: { text: '', genres: [], mode: 'auto' },
        interview: { rounds: [], characterChecks: [] },
        parts,
        proposals: [],
        setup: { gm: null, persona: { id: null, noteIds: [] }, castSelection: null, castFit: {}, lore: { books: [], pathfinder: true }, webSearch: 'off' },
    };
}

async function openBuilder(settings = null) {
    installPage();
    const saved = [];
    const view = await builder.openBuilder({
        api: { call: async () => ({ job: null, generations: [], plan: { requests: 0, thinking: false } }) },
        builderApi: {
            read: async () => ({ build: build() }),
            save: async (id, body) => { saved.push(body); return { build: { ...build(), revision: body.revision + 1 } }; },
            keepalive: () => true,
        },
        target: { id: ID },
        storage: null,
        loadStyles: () => null,
        settings: () => settings,
        onClose() {},
    });
    dom.mount(view);
    await settle();
    return { view, saved };
}

describe('Campaign Builder in Simple Mode', () => {
    test('is detected from the page root class without a host import', () => {
        expect(builder.isSimpleMode()).toBe(false);
        simple(true);
        expect(builder.isSimpleMode()).toBe(true);
    });

    test('hides \'Save a version\' so the primary button stands alone, and editing still saves', async () => {
        simple(true);
        const { view, saved } = await openBuilder();
        expect(view.dataset.bkSimple).toBe('true');
        expect(view.querySelector('.bk-bld-version').hidden).toBe(true);
        expect(view.querySelector('.bk-bld-bar').hidden).toBe(false);
        expect(view.querySelectorAll('.bk-bld-bar-buttons > *').filter(node => !node.hidden).map(node => node.textContent)).toEqual(['Ask me questions']);
        expect(view.querySelectorAll('.bk-bld-tabs [role=tab]')).toHaveLength(8);
        const brief = view.querySelector('[data-bk-bld-field=\'brief\']');
        brief.value = 'Still mine to write';
        brief.dispatchEvent(new globalThis.Event('input'));
        await view.bkBuilder.state.flush();
        expect(saved[0].brief.text).toBe('Still mine to write');
    });

    test('follows Simple Mode being switched off and on without a reload', async () => {
        const { view } = await openBuilder();
        const shown = () => view.querySelectorAll('.bk-bld-bar-buttons > *').filter(node => !node.hidden).map(node => node.textContent);
        expect(shown()).toEqual(['Save a version', 'Ask me questions']);
        simple(true);
        fire('neconyan:simple-mode-changed');
        expect(shown()).toEqual(['Ask me questions']);
        simple(false);
        fire('neconyan:simple-mode-changed');
        expect(shown()).toEqual(['Save a version', 'Ask me questions']);
    });

    test('Fine-tuning drops Versions, keeps \'Check the campaign\', and the switch stays a saved choice', async () => {
        simple(true);
        const { view } = await openBuilder();
        const fine = view.querySelector('[data-bk-bld-fine]');
        fine.open = true;
        fine.dispatchEvent(new globalThis.Event('toggle'));
        await settle();
        expect(fine.querySelector('.bk-bld-review').textContent).toBe('Check the campaign');
        // The Versions section is in place for when Simple Mode goes off, and hidden by the sheet while it is on.
        const versions = fine.querySelector('.bk-bld-versions-box').parentNode;
        expect(versions.dataset.bkSimpleHide).toBe('true');
        expect(view.dataset.bkSimple).toBe('true');
        expect(fs.readFileSync(new URL('../public/css/neconyan-boxes-and-kitties-builder.css', import.meta.url), 'utf8')).toContain('#bk-root .bk-bld[data-bk-simple=\'true\'] [data-bk-simple-hide] { display: none; }');
        expect(view.querySelector('.bk-bld-export')).toBeNull();
    });

    test('keeps the \'Written by\' line truthful with Simple Mode on', async () => {
        simple(true);
        const { view } = await openBuilder({ values: { preparation: { primary: { kind: 'profile', profileId: 'p1' } } }, storyteller: { profiles: [{ id: 'p1', name: 'Kimi', model: 'k3' }] } });
        expect(view.querySelector('.bk-bld-writer-name').textContent).toBe('Kimi (k3)');
    });

    test('Mine build cards drop Export and keep Edit, Duplicate and Delete', async () => {
        simple(true);
        const api = {
            scenarios: async () => ({ bundled: [], mine: [] }),
            call: async (method, path) => (path === '/builds' ? { builds: [{ id: ID, title: 'Quiet Build', progress: { label: 'Brief only' }, sealed: false, updatedAt: '2026-12-21T09:00:00.000Z', readOnly: false }], limits: { builds: 40 } } : {}),
            castSelection: async () => ({ items: [] }),
            scenarioExportUrl: id => `/x/${id}`,
        };
        const view = gallery.createScenarioGallery({ scenarios: await api.scenarios(), api, onPick() {}, onEdit() {}, onBuild: async () => {}, srp: { slot: globalThis.document.createElement('div'), settings: () => null } });
        dom.mount(view.element);
        await settle();
        view.element.querySelector('[data-bk-scn-tab=\'mine\']').click();
        await settle();
        const card = view.element.querySelector(`[data-build-id='${ID}']`);
        expect(card.querySelectorAll('.bk-scn-action').map(node => node.textContent)).toEqual(['Edit', 'Duplicate', 'Delete']);
        // Three actions keep the original row.
        expect(card.querySelector('.bk-scn-actions').dataset.bkGrid).toBeUndefined();
        expect(view.element.querySelector('.bk-scn-build').textContent).toBe('Build a campaign');
    });
});
