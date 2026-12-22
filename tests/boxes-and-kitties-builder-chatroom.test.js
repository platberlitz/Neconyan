/* global globalThis */
import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import { MiniEvent, installMiniDom, settle, waitFor } from './boxes-and-kitties-mini-dom.js';

// The Party tab's 'Chatroom' row (plan 10.9): on or off, a style, up to 12 extra
// characters picked with the cast picker and kept in the build alone, a deleted
// style and a file's unmatched characters said plainly, and no row in Simple Mode.

const RealEventTarget = globalThis.EventTarget;
const ID = 'abcdefghijklmnopqrst';
const STYLES = [{ id: 'in-world', label: 'In-World' }, { id: 'reddit', label: 'Reddit' }, { id: 'custom:aaaaaaaaaaaaaaaaaaaa', label: 'Tea House', custom: true }];
const LIBRARY = [{ key: 'mira.png', avatar: 'mira.png', name: 'Mira', tags: [] }, { key: 'bram.png', avatar: 'bram.png', name: 'Bram', tags: [] }];
let builder;
let room;
let dom;

beforeAll(async () => {
    dom = installMiniDom();
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    builder = await import('../public/scripts/boxes-and-kitties/builder/index.js');
    room = await import('../public/scripts/boxes-and-kitties/builder/room.js');
});

afterEach(() => {
    dom.document.body.replaceChildren();
    dom.document.documentElement.classList.remove('neconyan-simple-mode');
});

function build(setup) {
    const parts = Object.fromEntries(['premise', 'core', 'ally', 'opening', 'cast', 'places', 'loot', 'calamities', 'finale', 'endings', 'facts', 'encounters', 'bestiary', 'puzzles', 'bible', 'keepsakes']
        .map(part => [part, { value: ['premise', 'core', 'ally', 'opening'].includes(part) ? {} : [], status: 'empty', locked: false }]));
    return {
        id: ID, revision: 1, title: 'Tea and Bells', sealed: false, brief: { text: '', genres: [], mode: 'auto' }, interview: { rounds: [], characterChecks: [] }, parts, proposals: [],
        setup: { gm: null, persona: { id: null, noteIds: [] }, castSelection: null, castFit: {}, lore: { books: [], pathfinder: true }, webSearch: 'off', invited: [], ...setup },
    };
}

async function openParty(setup = {}, { styles = async () => ({ styles: STYLES }) } = {}) {
    const target = new RealEventTarget();
    globalThis.addEventListener = target.addEventListener.bind(target);
    globalThis.removeEventListener = target.removeEventListener.bind(target);
    const saved = [];
    const made = [];
    const answer = build(setup);
    const view = await builder.openBuilder({
        api: {
            call: async (method, path) => (path === '/chatroom-styles' ? styles() : {}),
            avatarThumbnailUrl: key => `/thumb/${key}`,
            castLibrary: async () => ({ items: LIBRARY, total: 2, matched: 2, tags: [], revision: 'r1' }),
            castSelection: async () => { made.push('read'); return { items: [] }; },
            createCastSelection: async () => { made.push('create'); return { items: [] }; },
            characters: async () => [],
        },
        builderApi: {
            read: async () => ({ build: answer }),
            save: async (id, body) => { saved.push(body); return { build: { ...answer, ...body, revision: body.revision + 1 } }; },
            castSelection: async () => ({ items: [] }),
            keepalive: () => true,
        },
        target: { id: ID }, storage: null, loadStyles: () => null, gms: { house: [], custom: [] }, genres: [], rules: { lengths: {}, tiers: {} }, settings: () => null, onClose() {},
    });
    dom.mount(view);
    await settle();
    view.querySelector('[data-bk-bld-tab=\'party\'][role=\'tab\']').click();
    await waitFor(() => view.querySelector('.bk-bld-panel[data-bk-bld-tab=\'party\'] > *'));
    await settle();
    return { view, saved, made, card: view.querySelector('[data-bk-bld-card=\'chatroom\']') };
}

async function openRow(options, extra) {
    const opened = await openParty(options, extra);
    opened.card.querySelector('.bk-bld-open').click();
    await waitFor(() => opened.view.querySelector('[data-bk-bld-field=\'setup.chatroom.enabled\']'));
    await settle();
    return { ...opened, field: name => opened.view.querySelector(`[data-bk-bld-field='setup.chatroom.${name}']`) };
}

function change(control, patch) {
    Object.assign(control, patch);
    control.dispatchEvent(new MiniEvent('change'));
}

describe('Campaign Builder: the Chatroom row', () => {
    test('starts off, and turning it on shows the style and saves it in the build', async () => {
        const { view, saved, made, card, field } = await openRow();
        expect(card.querySelector('.bk-bld-summary').textContent).toBe('Off');
        expect(Boolean(field('enabled').checked)).toBe(false);
        expect(field('style').closest('.bk-bld-section').hidden).toBe(true);
        change(field('enabled'), { checked: true });
        expect(field('style').closest('.bk-bld-section').hidden).toBe(false);
        expect(field('style').querySelectorAll('option').map(option => option.textContent)).toEqual(['In-World', 'Reddit', 'Tea House']);
        change(field('style'), { value: 'reddit' });
        await view.bkBuilder.state.flush();
        expect(saved.at(-1).setup.chatroom).toEqual({ enabled: true, style: 'reddit', extraCards: [] });
        expect(card.querySelector('.bk-bld-summary').textContent).toBe('On');
        expect(made).toEqual([]);
    });

    test('a deleted style and characters a file named are said plainly, and can be let go', async () => {
        const invited = [{ name: 'File Fan', role: 'chatroom', fingerprint: null }, { name: 'File Guest', role: 'guest', fingerprint: null }];
        const { view, field } = await openRow({ invited, chatroom: { enabled: true, style: 'custom:bbbbbbbbbbbbbbbbbbbb', extraCards: [] } });
        expect(view.textContent).toContain('This build\'s style was deleted, so it uses In-World until you pick another.');
        expect(field('style').querySelectorAll('option')[0].textContent).toBe('Deleted style');
        expect(view.textContent).toContain('Named in the imported file and not in your library: File Fan.');
        view.querySelectorAll('button').find(node => node.textContent === 'Play without them').click();
        expect(view.bkBuilder.state.setup().invited.map(card => card.name)).toEqual(['File Guest']);
        expect(view.bkBuilder.state.setup().chatroom.style).toBe('custom:bbbbbbbbbbbbbbbbbbbb');
    });

    test('says so when the choices cannot load', async () => {
        const { view, card } = await openParty({}, { styles: async () => { throw new Error('offline'); } });
        card.querySelector('.bk-bld-open').click();
        await waitFor(() => view.textContent.includes('did not load'));
        expect(view.textContent).toContain('The Chatroom choices did not load. Check your connection, then open this again.');
    });

    test('has no row in Simple Mode', async () => {
        dom.document.documentElement.classList.add('neconyan-simple-mode');
        const { view, card } = await openParty({ chatroom: { enabled: true, style: 'reddit', extraCards: [] } });
        expect(view.querySelector('[data-bk-bld-card=\'sheet\']')).not.toBeNull();
        expect(card).toBeNull();
    });

    test('the picker writes to the build only, by name, twelve at most, with one step of Undo', async () => {
        let cards = [];
        const calls = [];
        const local = room.localSelection({
            avatarThumbnailUrl: key => key,
            castLibrary: async () => ({ items: LIBRARY }),
            updateCastSelection: async () => { calls.push('server'); },
        }, { read: () => cards, write: next => { cards = next; } });
        await local.castLibrary({});
        const added = await local.updateCastSelection('chatroom', { op: 'add', items: [{ key: 'mira.png' }, { key: 'bram.png' }] });
        expect(cards).toEqual([{ key: 'mira.png', name: 'Mira' }, { key: 'bram.png', name: 'Bram' }]);
        expect(added).toMatchObject({ canUndo: true, items: [{ key: 'mira.png', name: 'Mira' }, { key: 'bram.png', name: 'Bram' }] });
        await local.updateCastSelection('chatroom', { op: 'remove', items: [{ key: 'mira.png' }] });
        expect(cards.map(card => card.name)).toEqual(['Bram']);
        expect((await local.updateCastSelection('chatroom', { op: 'undo' })).canUndo).toBe(false);
        expect(cards.map(card => card.name)).toEqual(['Mira', 'Bram']);
        cards = Array.from({ length: 12 }, (_, at) => ({ key: `c${at}.png`, name: `C${at}` }));
        await expect(local.updateCastSelection('chatroom', { op: 'add', items: [{ key: 'mira.png' }] })).rejects.toThrow('Up to 12 extra characters can join. Remove one first.');
        expect(cards).toHaveLength(12);
        expect(calls).toEqual([]);
    });

    test('Setup sends its switch except in Simple Mode, and takes a build\'s choice', () => {
        const setup = fs.readFileSync(new URL('../public/scripts/boxes-and-kitties/views/setup.js', import.meta.url), 'utf8');
        expect(setup).toMatch(/simple\(\) \? \{\} : \{ levels: .+, chatroom: draft\.chatroom \}/);
        expect(setup).toContain('simple() ? null : extraDrawer(\'Chatroom (optional)\', \'chatroom\', roomField)');
        expect(setup).toContain('roomBox.checked = draft.chatroom = made.build?.chatroom?.enabled === true;');
        expect(setup).toMatch(/\n {8}chatroom: false,/);
    });
});
