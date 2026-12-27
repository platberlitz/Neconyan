/* global globalThis */
import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import { installMiniDom, settle, waitFor } from './boxes-and-kitties-mini-dom.js';

// The Party tab's 'Chatroom' row: up to 12 extra library characters picked with
// the cast picker and kept in the build alone, a file's unmatched characters
// said plainly, no row in Simple Mode, and global Chatroom on/off & style
// handled in Table Studio / Setup rather than overwritten by builds.

const RealEventTarget = globalThis.EventTarget;
const ID = 'abcdefghijklmnopqrst';
const LIBRARY = [{ key: 'mira.png', avatar: 'mira.png', name: 'Mira', tags: [] }, { key: 'bram.png', avatar: 'bram.png', name: 'Bram', tags: [] }];
let builder;
let room;
let dom;

beforeAll(async () => {
    dom = installMiniDom();
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    builder = await import('../public/scripts/boxes-and-kitties/builder/index.js');
    room = await import('../public/scripts/boxes-and-kitties/components/room.js');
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
        setup: { gm: null, persona: { id: null, noteIds: [] }, castSelection: null, castFit: {}, lore: { books: [], pathfinder: true }, invited: [], ...setup },
    };
}

async function openParty(setup = {}) {
    const target = new RealEventTarget();
    globalThis.addEventListener = target.addEventListener.bind(target);
    globalThis.removeEventListener = target.removeEventListener.bind(target);
    const saved = [];
    const made = [];
    const answer = build(setup);
    const view = await builder.openBuilder({
        api: {
            call: async () => ({}),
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

async function openRow(options) {
    const opened = await openParty(options);
    opened.card.querySelector('.bk-bld-open').click();
    await waitFor(() => opened.view.textContent.includes('Extra characters'));
    await settle();
    return opened;
}

describe('Campaign Builder: the Chatroom row', () => {
    test('explains global settings and edits only extra characters in the build', async () => {
        const { view, made, card } = await openRow();
        expect(card.querySelector('.bk-bld-summary').textContent).toBe('Follows your global setting.');
        expect(view.querySelector('[data-bk-bld-field=\'setup.chatroom.enabled\']')).toBeNull();
        expect(view.querySelector('[data-bk-bld-field=\'setup.chatroom.style\']')).toBeNull();
        expect(view.textContent).toContain('Turning the Chatroom on or off and choosing its style are global Boxes & Kitties settings in Table Studio or Setup.');
        expect(view.textContent).toContain('Extra characters');
        expect(made).toEqual([]);
    });

    test('summarises extra characters and lets imported unmatched characters be let go without overriding legacy fields', async () => {
        const invited = [{ name: 'File Fan', role: 'chatroom', fingerprint: null }, { name: 'File Guest', role: 'guest', fingerprint: null }];
        const { view, card } = await openRow({
            invited,
            chatroom: { enabled: true, style: 'custom:bbbbbbbbbbbbbbbbbbbb', extraCards: [{ key: 'mira.png', name: 'Mira' }] },
        });
        expect(card.querySelector('.bk-bld-summary').textContent).toBe('1 extra');
        expect(view.textContent).toContain('Named in the imported file and not in your library: File Fan.');
        view.querySelectorAll('button').find(node => node.textContent === 'Play without them').click();
        expect(view.bkBuilder.state.setup().invited.map(entry => entry.name)).toEqual(['File Guest']);
        expect(view.bkBuilder.state.setup().chatroom.extraCards).toEqual([{ key: 'mira.png', name: 'Mira' }]);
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

    test('Setup reads and writes global Chatroom settings and does not let builds overwrite them', () => {
        const setup = fs.readFileSync(new URL('../public/scripts/boxes-and-kitties/views/setup.js', import.meta.url), 'utf8');
        expect(setup).toContain('const savedChatroomEnabled = settings?.chatroomEnabled === true;');
        expect(setup).toContain('const savedChatroomStyle = typeof settings?.chatroomStyle === \'string\' && settings.chatroomStyle ? settings.chatroomStyle : \'in-world\';');
        expect(setup).toContain('chatroom: savedChatroomEnabled,');
        expect(setup).toContain('chatroomStyle: savedChatroomStyle,');
        expect(setup).toContain('void saveGlobalPref({ chatroomEnabled: draft.chatroom }, roomSaveStatus);');
        expect(setup).toContain('void saveGlobalPref({ chatroomStyle: draft.chatroomStyle }, roomSaveStatus);');
        expect(setup).toContain('simple() ? null : extraDrawer(\'Chatroom (optional)\', \'chatroom\', roomField)');
        expect(setup).not.toContain('made.build?.chatroom?.enabled');
    });
});
