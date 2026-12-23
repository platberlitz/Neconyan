'use strict';
/* global globalThis */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { openingQuestion, openStoryBundle, storyFromBundle } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/bundle-story.js';
import { anchorRevision } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/binder.js';
import { describePerson, normaliseCast, renderCastEntry } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/cast-model.js';
import { buildStoryBundle, exportModel, parseStoryBundle } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/export.js';

const NOW = new Date('2026-12-23T09:00:00.000Z');
const PROSE = ['The harbour froze.', 'Kuro locked the gate.', 'Nobody saw the light.', 'Morning came grey.', 'The ice cracked.'];

/** Passages 0, 2, 3, 5 and 6 reach a bundle. The note at 1 and the empty passage at 4 stay behind. */
const chat = () => [
    { mes: PROSE[0], is_system: true, extra: { mewmoryKeepHidden: true } },
    { mes: 'Story Mode is on for this chat.', is_system: true },
    { mes: PROSE[1], is_user: true },
    { mes: PROSE[2] },
    { mes: '   ' },
    { mes: PROSE[3] },
    { mes: PROSE[4] },
];
const outline = () => [
    { id: 'ch-ice', kind: 'chapter', anchor: 0, title: 'Ice', parent: null, rev: 'old' },
    { id: 'sc-gate', kind: 'scene', anchor: 1, title: 'The Gate', parent: 'ch-ice', rev: 'old' },
    { id: 'ch-thaw', kind: 'chapter', anchor: 5, title: 'Thaw', parent: null, rev: 'old' },
];
const cast = () => normaliseCast({
    version: 1,
    people: [
        { id: 'p_kuro', name: 'Kuro', aliases: ['the Warden'], role: 'Harbour warden', secret: 'He sank the boat.', privateNotes: 'PRIVATE-SENTINEL', presence: 'mentioned' },
        { id: 'p_coco', name: 'Coco', role: 'Smuggler', presence: 'off' },
    ],
});
const entryOf = (person, uid) => ({ uid, world: 'Harbour', ...renderCastEntry(person) });

function bundleOf(parts = {}) {
    const lines = outline();
    return parseStoryBundle(JSON.stringify(buildStoryBundle({
        model: exportModel({ chat: chat() }, { outline: lines }, { title: 'The Frozen Harbour' }),
        outline: lines,
        beats: [],
        lore: [],
        archive: [],
        librarian: {},
        ...parts,
    })));
}

const entries = (story) => Object.values(story.lorebook.entries);

describe('A new story from a Story Bundle', () => {
    it('brings every passage in order and leaves the bundle as it was', () => {
        const bundle = bundleOf();
        const before = structuredClone(bundle);
        const story = storyFromBundle(bundle, NOW);
        expect(bundle).toEqual(before);
        expect(story.title).toBe('The Frozen Harbour');
        expect(story.passages.map(passage => passage.mes)).toEqual(PROSE);
        expect(story.passages[0]).toEqual({ name: 'Narrator', is_user: false, is_system: false, send_date: NOW.toISOString(), mes: PROSE[0], extra: {} });
        expect(story.metadata.story_mode.enabled).toBe(true);
        expect(story.metadata.story_mode).not.toHaveProperty('promptConfig');
    });

    it('moves headings, beats, notes, the archive and ideas to the new passage numbers', () => {
        const bundle = bundleOf({
            beats: [
                { id: 'b-gap', anchor: 4, text: 'The lamp goes out.', length: 'short', status: 'pending', written: null },
                { id: 'b-done', anchor: 3, text: 'He leaves.', length: 'short', status: 'accepted', written: 5 },
            ],
            archive: [{ id: 'arc-1', text: 'A cut passage.', originalIndex: 5, archivedAt: '2026-12-06T00:00:00.000Z' }],
            librarian: {
                lastAnalyzedMesId: 5,
                passageRevisions: { 1: 'note', 3: 'third' },
                timelineEvents: [
                    { id: 't-kept', event: 'The gate is locked', mesId: 2, sourceMesIds: [1, 2, 6] },
                    { id: 't-lost', event: 'A note', mesId: 1 },
                ],
            },
            ideas: {
                version: 1,
                items: [
                    { id: 'i-here', status: 'chosen', title: 'The thaw', text: 'It starts early.', anchor: 6 },
                    { id: 'i-gone', status: 'chosen', title: 'The note', text: 'It lies.', anchor: 4 },
                ],
            },
        });
        const { metadata: { story_mode: meta }, state } = storyFromBundle(bundle, NOW);
        expect(meta.outline.map(({ id, anchor, rev }) => [id, anchor, rev])).toEqual([
            ['ch-ice', 0, anchorRevision(PROSE[0])],
            ['sc-gate', 1, anchorRevision(PROSE[1])],
            ['ch-thaw', 3, anchorRevision(PROSE[3])],
        ]);
        expect(meta.beats.map(({ id, anchor, written }) => [id, anchor, written])).toEqual([['b-gap', 2, null], ['b-done', 2, 3]]);
        expect(state.archive.map(({ id, originalIndex }) => [id, originalIndex])).toEqual([['arc-1', 3]]);
        expect(state.librarian.lastAnalyzedMesId).toBe(3);
        expect(state.librarian.passageRevisions).toEqual({ 2: 'third' });
        const event = (id) => state.librarian.timelineEvents.find(item => item.id === id);
        expect(event('t-kept')).toMatchObject({ mesId: 1, sourceMesIds: [1, 4] });
        expect(event('t-lost')).not.toHaveProperty('mesId');
        expect(state.ideas.items.map(({ id, anchor }) => [id, anchor])).toEqual([['i-here', 4], ['i-gone', null]]);
    });

    it('writes each person into the lorebook once and points at the entry', () => {
        const people = cast().people;
        const bundle = bundleOf({ cast: cast(), includePrivate: true, lore: people.map((person, index) => entryOf(person, index + 7)) });
        const story = storyFromBundle(bundle, NOW);
        expect(entries(story).map(entry => entry.comment)).toEqual(['Kuro', 'Coco']);
        for (const person of story.metadata.story_mode.cast.people) {
            const entry = story.lorebook.entries[person.loreUid];
            expect(entry).toMatchObject({ uid: person.loreUid, comment: person.name, content: describePerson(person), sbstoryCast: person.id });
        }
        expect(entries(story).map(entry => entry.disable)).toEqual([false, true]);
        expect(JSON.stringify(story.lorebook)).not.toContain('PRIVATE-SENTINEL');
    });

    it('keeps a handwritten entry that shares a person\'s name', () => {
        const [kuro] = cast().people;
        const bundle = bundleOf({
            cast: cast(),
            lore: [
                entryOf(kuro, 1),
                { uid: 2, world: 'Harbour', comment: 'Kuro', key: ['warden'], keysecondary: ['gate'], content: 'My own notes on him.', constant: true, disable: true },
            ],
        });
        const story = storyFromBundle(bundle, NOW);
        expect(entries(story).map(entry => entry.content)).toEqual([describePerson(kuro), 'My own notes on him.']);
        expect(entries(story)[1]).toMatchObject({ uid: 1, key: ['warden'], keysecondary: ['gate'], constant: true, disable: true });
        expect(entries(story)[1]).not.toHaveProperty('sbstoryCast');
    });

    it('carries a long lorebook entry to its last word', () => {
        const content = `${'The harbour rules. '.repeat(2000)}The last word.`;
        const bundle = bundleOf({ lore: [{ uid: 1, world: 'Harbour', comment: 'Rules', key: ['rules'], content }] });
        expect(entries(storyFromBundle(bundle, NOW))[0].content).toBe(content);
    });

    it('opens an older bundle without people or ideas, and one with passage numbers that make no sense', () => {
        const old = storyFromBundle(bundleOf(), NOW);
        expect(old.metadata.story_mode).not.toHaveProperty('cast');
        expect(old.state).not.toHaveProperty('ideas');
        expect(old.lorebook).toEqual({ entries: {} });

        const damaged = bundleOf();
        for (const chapter of damaged.manuscript.chapters) for (const scene of chapter.scenes) for (const passage of scene.passages) passage.index = 2;
        const story = storyFromBundle(damaged, NOW);
        expect(story.passages.map(passage => passage.mes)).toEqual(PROSE);
        for (const { anchor } of story.metadata.story_mode.outline) expect(anchor).toBe(0);
    });

    it('says what is in the file, and warns about private parts only when it holds some', () => {
        const plain = openingQuestion(bundleOf());
        expect(plain).toContain('Open \'The Frozen Harbour\' as a new story? It holds 17 words. Your other stories stay as they are.');
        expect(plain).not.toMatch(/private|prompt/u);

        const shared = openingQuestion(bundleOf({ cast: cast(), promptBlocks: { customBlocks: [{ id: 'tone', name: 'Tone', content: 'Quiet.' }] } }));
        expect(shared).toContain('1 person, 1 prompt block');
        expect(shared).toContain('Its prompt blocks are used in this story only.');
        expect(shared).not.toContain('private parts');

        const full = openingQuestion(bundleOf({ cast: cast(), includePrivate: true }));
        expect(full).toContain('2 people');
        expect(full).toContain('This file also holds private parts');
    });
});

describe('Opening a Story Bundle file', () => {
    const file = (text) => new File([text], 'harbour.neconyan-story.json', { type: 'application/json' });
    let answer;
    let toasts;

    beforeEach(() => {
        answer = true;
        toasts = [];
        globalThis.toastr = { error: (message) => toasts.push(message) };
        globalThis.SillyTavern = {
            getContext: () => ({
                chat: [],
                chatMetadata: {},
                currentUserHandle: 'owner',
                getRequestHeaders: () => ({}),
                POPUP_TYPE: { CONFIRM: 2 },
                POPUP_RESULT: { AFFIRMATIVE: 1 },
                callGenericPopup: async () => (answer ? 1 : 0),
            }),
        };
        globalThis.fetch = jest.fn();
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
        delete globalThis.toastr;
        delete globalThis.SillyTavern;
        delete globalThis.fetch;
    });

    it('sends nothing for a damaged file or when the answer is no', async () => {
        expect(await openStoryBundle(file('{ not json'))).toBeNull();
        expect(toasts).toEqual(['This file is not a Story Bundle.']);
        answer = false;
        expect(await openStoryBundle(file(JSON.stringify(bundleOf())))).toBeNull();
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('sends the story once and says so when the server refuses it', async () => {
        globalThis.fetch.mockResolvedValue({ ok: false, status: 413, json: async () => ({ code: 'STORY_TOO_LARGE', error: 'Too large.' }) });
        expect(await openStoryBundle(file(JSON.stringify(bundleOf())))).toBeNull();
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(globalThis.fetch.mock.calls[0][0]).toBe('/api/story-studio/manuscripts/import');
        expect(toasts).toEqual(['This story is larger than one story can be here, so it was not opened. The file is unchanged.']);
    });
});
