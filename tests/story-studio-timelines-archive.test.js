'use strict';
/* global globalThis */

import { storySidecarFixture } from './story-studio-repair-state-fixture.js';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
    ARCHIVE_RESTORE_MODES,
    archivePassage,
    archivePreview,
    cachedArchive,
    chapterTitleAt,
    findRestoreIndex,
    loadArchive,
    makeArchiveEntry,
    normalizeArchive,
    resetArchiveCache,
    restoreArchivedPassage,
    restoredMessage,
    sidecarIdentity,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/archive.js';
import {
    buildTimelineTree,
    createTimelineBranch,
    deleteTimeline,
    forkLabelFor,
    forkStoryState,
    setTimelineDeps,
    storyCounts,
    switchTimeline,
    timelineSource,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/timelines.js';
import {
    BINDER_MOUNTS,
    BINDER_VIEWS,
    binderViewLabel,
    buildOutlineTree,
    countOutlineWords,
    normalizeBinderView,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/binder.js';
import {
    buildManuscript,
    computeJoins,
    countWords,
    isCompactedProse,
    isManuscriptBlock,
    manuscriptSegments,
    textRevision,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/core.js';

const extensionRoot = new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/', import.meta.url);
const source = relative => readFileSync(fileURLToPath(new URL(relative, extensionRoot)), 'utf8');

const compacted = (mes, extra = { mewmoryKeepHidden: true }) => ({ mes, is_system: true, extra });

function storyChat() {
    return [
        { mes: 'The lighthouse stood dark.', is_user: false },
        { mes: 'Mara climbed the stairs.', is_user: false },
        { mes: 'Story Mode is on for this chat.', is_system: true },
        { mes: 'The lamp caught at last.', is_user: false, swipes: ['The lamp caught at last.', 'The lamp stayed cold.'], swipe_id: 0, swipe_info: [{}, {}] },
        { mes: 'Morning came grey.', is_user: false },
    ];
}

let context;
let fetchCalls;
let fetchReplies;
let sidecar;

function installContext(overrides = {}) {
    context = {
        chat: storyChat(),
        chatMetadata: { story_mode: { outline: [{ id: 'ch-1', kind: 'chapter', anchor: 0, title: 'Night', parent: null, rev: '' }], beats: [] } },
        characters: [{ avatar: 'mara.png' }],
        characterId: 0,
        groupId: null,
        getCurrentChatId: () => context.chatId,
        currentUserHandle: 'owner',
        chatId: 'Mara - 2026-12-06',
        extensionSettings: {},
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        saveChat: jest.fn(async () => true),
        saveMetadata: jest.fn(async () => true),
        reloadCurrentChat: jest.fn(async () => {}),
        deleteMessage: jest.fn(async (id) => {
            context.chat.splice(id, 1);
            return true;
        }),
        ...overrides,
    };
    globalThis.SillyTavern = { getContext: () => context };
}

function reply(status, data) {
    return { ok: status >= 200 && status < 300, status, json: async () => data };
}

beforeEach(() => {
    sidecar = storySidecarFixture();
    fetchCalls = [];
    fetchReplies = [];
    globalThis.fetch = jest.fn(async (url, init) => {
        fetchCalls.push({ url, body: JSON.parse(init?.body ?? '{}') });
        const next = fetchReplies.shift();
        return typeof next === 'function' ? next(url, init) : (next ?? sidecar.send(url, init));
    });
    installContext();
    resetArchiveCache();
});

afterEach(() => {
    delete globalThis.SillyTavern;
    delete globalThis.fetch;
});

describe('Story Studio compacted prose', () => {
    it('treats hidden Mewmory and compacted passages as manuscript, but not small system notes', () => {
        expect(isCompactedProse(compacted('Old chapter.'))).toBe(true);
        expect(isCompactedProse(compacted('Old chapter.', { story_mode: { compacted: true } }))).toBe(true);
        expect(isCompactedProse(compacted('Note', { mewmoryKeepHidden: true, isSmallSys: true }))).toBe(false);
        expect(isCompactedProse({ mes: 'System note', is_system: true })).toBe(false);
        expect(isCompactedProse({ mes: 'Prose', is_system: false, extra: { mewmoryKeepHidden: true } })).toBe(false);
        expect(isCompactedProse(null)).toBe(false);
        expect(isManuscriptBlock({ mes: 'Prose' })).toBe(true);
        expect(isManuscriptBlock(compacted('Hidden prose'))).toBe(true);
        expect(isManuscriptBlock({ mes: 'Note', is_system: true })).toBe(false);
    });

    it('keeps compacted chapters in the manuscript, its segments, joins and word counts', () => {
        const chat = [
            compacted('Chapter one, now hidden from the model.'),
            { mes: 'A note.', is_system: true },
            { mes: 'Chapter two begins.' },
        ];
        expect(buildManuscript(chat)).toBe('Chapter one, now hidden from the model.\n\nChapter two begins.');
        expect(manuscriptSegments(chat).map(segment => segment.index)).toEqual([0, 2]);
        expect(computeJoins([compacted('She turned and'), { mes: 'walked away.' }]).has(1)).toBe(true);
        expect(countOutlineWords(chat, { countWords })).toBe(10);
    });

    it('marks compacted chapters in the outline tree and counts their words', () => {
        const chat = [compacted('Hidden first chapter words.'), { mes: 'Second chapter.' }];
        const outline = [
            { id: 'ch-a', kind: 'chapter', anchor: 0, title: 'One', parent: null, rev: '' },
            { id: 'ch-b', kind: 'chapter', anchor: 1, title: 'Two', parent: null, rev: '' },
        ];
        const tree = buildOutlineTree(outline, chat, { countWords });
        expect(tree.chapters.map(node => [node.entry.id, node.words, node.compacted])).toEqual([
            ['ch-a', 4, true],
            ['ch-b', 2, false],
        ]);
    });

    it('stamps compacted blocks idempotently', () => {
        const ui = source('src/ui.js');
        expect(ui).toContain('if (mesEl.dataset.sbstoryCompacted !== \'true\')');
        expect(ui).toContain('mesEl.hasAttribute(\'data-sbstory-compacted\')');
        expect(ui).toContain('#chat .mes[data-sbstory-compacted]');
    });
});

describe('Story Studio binder views', () => {
    it('offers Outline, Timelines and Archive with the archived count', () => {
        expect(BINDER_VIEWS).toEqual(['outline', 'timelines', 'archive']);
        expect(BINDER_VIEWS.map(view => binderViewLabel(view, { archived: 3 }))).toEqual(['Outline', 'Timelines', 'Archive (3)']);
        expect(binderViewLabel('archive')).toBe('Archive (0)');
        expect(normalizeBinderView('nonsense')).toBe('outline');
        expect(BINDER_MOUNTS.budgetSlot).toBe('sbstory-binder-budget-slot');
    });
});

describe('Story Studio archive model', () => {
    it('captures text, versions, place, chapter and neighbour revisions', () => {
        const chat = storyChat();
        const entry = makeArchiveEntry(chat, 3, { reason: ' Cut ', chapterTitle: 'Night', id: 'arc-1', at: '2026-12-06T00:00:00.000Z' });
        expect(entry).toMatchObject({
            id: 'arc-1',
            reason: 'Cut',
            originalIndex: 3,
            chapterTitle: 'Night',
            text: 'The lamp caught at last.',
            swipes: ['The lamp caught at last.', 'The lamp stayed cold.'],
            swipeId: 0,
            beforeAnchorRev: textRevision(chat[2].mes),
            afterAnchorRev: textRevision(chat[4].mes),
        });
        expect(entry.message.mes).toBeUndefined();
        expect(entry.message.swipes).toBeUndefined();
        expect(makeArchiveEntry(chat, 99)).toBeNull();
        expect(makeArchiveEntry(chat, 0).beforeAnchorRev).toBe('');
    });

    it('rebuilds the message with its versions', () => {
        const entry = makeArchiveEntry(storyChat(), 3, { id: 'arc-1' });
        const message = restoredMessage(entry);
        expect(message.mes).toBe('The lamp caught at last.');
        expect(message.swipes).toEqual(['The lamp caught at last.', 'The lamp stayed cold.']);
        const plain = restoredMessage(makeArchiveEntry(storyChat(), 1, { id: 'arc-2' }));
        expect(plain.swipes).toBeUndefined();
        expect(plain.mes).toBe('Mara climbed the stairs.');
    });

    it('finds the restore place from the neighbours, then the old index', () => {
        const chat = storyChat();
        const entry = makeArchiveEntry(chat, 3, { id: 'arc-1' });
        const without = chat.filter((_, index) => index !== 3);
        expect(findRestoreIndex(without, entry, 'original')).toBe(3);
        const shifted = [{ mes: 'A new opening.' }, ...without];
        expect(findRestoreIndex(shifted, entry, 'original')).toBe(4);
        const beforeGone = shifted.filter(message => message.mes !== 'Story Mode is on for this chat.');
        expect(findRestoreIndex(beforeGone, entry, 'original')).toBe(beforeGone.findIndex(message => message.mes === 'Morning came grey.'));
        expect(findRestoreIndex([{ mes: 'x' }], entry, 'original')).toBe(1);
        expect(findRestoreIndex(without, entry, 'end')).toBe(without.length);
        expect(ARCHIVE_RESTORE_MODES).toEqual(['original', 'end']);
    });

    it('normalises the list and previews long passages', () => {
        expect(normalizeArchive([{ id: 'a', text: 'x' }, { id: 1, text: 'y' }, null, { id: 'b' }])).toEqual([{ id: 'a', text: 'x' }]);
        expect(normalizeArchive('nope')).toEqual([]);
        const preview = archivePreview({ text: 'word '.repeat(80) });
        expect(preview.length).toBeLessThanOrEqual(160);
        expect(preview.endsWith('\u2026')).toBe(true);
        expect(chapterTitleAt([{ kind: 'chapter', anchor: 0, title: 'One' }, { kind: 'scene', anchor: 2, title: 'S' }, { kind: 'chapter', anchor: 4, title: 'Two' }], 3)).toBe('One');
    });

    it('names the sidecar by chat and character or group', () => {
        expect(sidecarIdentity(context)).toEqual({ scope: 'character', chatId: 'Mara - 2026-12-06', characterAvatar: 'mara.png', groupId: null });
        expect(sidecarIdentity({ ...context, groupId: 7 }, 'g-chat')).toEqual({ scope: 'group', chatId: 'g-chat', characterAvatar: null, groupId: '7' });
    });
});

describe('Story Studio archive persistence', () => {
    it('saves the archive before taking the passage out and counts it', async () => {
        const entry = await archivePassage(3, 'Too slow');
        expect(entry.text).toBe('The lamp caught at last.');
        expect(entry.chapterTitle).toBe('Night');
        expect(fetchCalls.map(call => call.url)).toEqual(['/api/story-studio/state/get', '/api/story-studio/state/save', '/api/story-studio/state/save']);
        expect(fetchCalls[1].body).toMatchObject({ scope: 'character', chatId: 'Mara - 2026-12-06', characterAvatar: 'mara.png', patch: { archive: [expect.objectContaining({ id: entry.id })] } });
        expect(context.deleteMessage).toHaveBeenCalledWith(3, undefined, false, expect.objectContaining({ confirmSaved: true }));
        expect(context.chat.map(message => message.mes)).not.toContain('The lamp caught at last.');
        expect(context.saveChat).not.toHaveBeenCalled();
        expect(context.chatMetadata.story_mode.counts.archived).toBe(1);
        expect(cachedArchive()).toHaveLength(1);
    });

    it('keeps the passage when the archive cannot be saved', async () => {
        globalThis.toastr = { error: jest.fn() };
        fetchReplies.push(reply(404, null), reply(404, null));
        expect(await archivePassage(3, '')).toBeNull();
        expect(context.deleteMessage).not.toHaveBeenCalled();
        expect(context.chat).toHaveLength(5);
        expect(globalThis.toastr.error).toHaveBeenCalledWith(expect.any(String));
        delete globalThis.toastr;
    });

    it('refuses system notes', async () => {
        expect(await archivePassage(2, '')).toBeNull();
        expect(fetchCalls).toHaveLength(0);
    });

    it('restores at the old place or at the end and removes it from the archive', async () => {
        const entry = makeArchiveEntry(storyChat(), 3, { id: 'arc-1' });
        context.chat.splice(3, 1);
        context.chatMetadata.story_mode.counts = { archived: 1 };
        sidecar.state(context.chatId).archive = [entry];
        expect(await restoreArchivedPassage('arc-1', 'original')).toBe(3);
        expect(context.chat[3].mes).toBe('The lamp caught at last.');
        expect(context.chat[3].swipes).toHaveLength(2);
        expect(fetchCalls[1].body.patch.archive).toEqual([]);
        expect(context.chatMetadata.story_mode.counts.archived).toBe(0);
        expect(context.reloadCurrentChat).toHaveBeenCalled();

        context.chat.splice(3, 1);
        sidecar.state(context.chatId).archive = [entry];
        expect(await restoreArchivedPassage('arc-1', 'end')).toBe(4);
        expect(context.chat.at(-1).mes).toBe('The lamp caught at last.');
    });

    it('keeps failed reads distinct from an empty archive', async () => {
        fetchReplies.push(reply(404, null));
        await expect(loadArchive()).rejects.toMatchObject({ status: 404 });
        fetchReplies.push(reply(200, { ok: true }));
        await expect(loadArchive()).rejects.toThrow('invalid');
        expect(await loadArchive()).toEqual([]);
        expect(fetchCalls).toHaveLength(3);
    });

    it('replays a lost archive acknowledgement with the original ID and reference', async () => {
        const duplicate = structuredClone(context.chat[3]);
        context.chat.push(duplicate);
        fetchReplies.push(undefined, (url, init) => {
            sidecar.send(url, init);
            throw new Error('lost after write');
        });
        expect(await archivePassage(3)).toBeNull();
        const original = sidecar.state(context.chatId).archive[0].id;
        expect(await archivePassage(context.chat.indexOf(duplicate))).toBeNull();
        expect(context.deleteMessage).not.toHaveBeenCalled();
        expect((await archivePassage(3)).id).toBe(original);
        expect(context.chat).toContain(duplicate);
        expect(sidecar.state(context.chatId).archive).toHaveLength(1);
    });

    it('coalesces a cold read, rejects A-B-A and never paints a namesake archive', async () => {
        const { invalidateSource } = await import('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/state-contract.js');
        let complete;
        fetchReplies.push((url, init) => new Promise(resolve => { complete = () => resolve(sidecar.send(url, init)); }));
        const first = loadArchive();
        const second = loadArchive();
        expect(fetchCalls).toHaveLength(1);
        invalidateSource();
        context.characters[0].avatar = 'other.png';
        await loadArchive();
        expect(fetchCalls).toHaveLength(2);
        context.characters[0].avatar = 'mara.png';
        invalidateSource();
        complete();
        await expect(first).rejects.toThrow();
        await expect(second).rejects.toThrow();
        expect(cachedArchive()).toEqual([]);
        await loadArchive();
        expect(fetchCalls).toHaveLength(3);
    });

    it('preserves both copies when the host loses its deletion acknowledgement', async () => {
        context.chat.push(structuredClone(context.chat[3]));
        context.deleteMessage.mockImplementationOnce(async index => { context.chat.splice(index, 1); throw new Error('lost after delete'); });
        expect(await archivePassage(3)).toBeNull();
        const saved = sidecar.state(context.chatId).archive;
        expect(saved).toHaveLength(1);
        expect(saved[0].pendingDeletion).toBe(true);
        context.chat = structuredClone(context.chat);
        expect(await archivePassage(context.chat.length - 1)).toBeNull();
        expect(context.deleteMessage).toHaveBeenCalledTimes(1);
        expect(sidecar.state(context.chatId).archive).toEqual(saved);
    });

    it('keeps the saved recovery copy after an edit to the original swipes', async () => {
        fetchReplies.push(undefined, (url, init) => {
            const result = sidecar.send(url, init);
            context.chat[3].swipes.push('A newer version');
            return result;
        });
        expect(await archivePassage(3)).toBeNull();
        expect(context.deleteMessage).not.toHaveBeenCalled();
        expect(sidecar.state(context.chatId).archive[0].swipes).toHaveLength(2);
    });

    it.each(['text', 'swipe', 'reasoning'])('keeps a reimported original when its marked copy has a newer %s', async change => {
        const entry = makeArchiveEntry(context.chat, 3, { id: 'reimported' });
        context.chat.splice(3, 1);
        const saved = sidecar.state(context.chatId);
        saved.archive = [entry];
        expect(await restoreArchivedPassage(entry.id)).toBe(3);
        expect(saved.archive).toEqual([]);
        const live = context.chat[3];
        if (change === 'text') live.mes = 'Revised ending';
        if (change === 'swipe') live.swipes[1] = 'Alternate ending';
        if (change === 'reasoning') live.extra.reasoning = 'A new note';
        saved.archive = [structuredClone(entry)];
        const before = structuredClone(context.chat);
        const writes = context.saveChat.mock.calls.length;
        expect(await restoreArchivedPassage(entry.id)).toBe(-1);
        expect(context.chat).toEqual(before);
        expect(saved.archive).toEqual([entry]);
        expect(context.saveChat).toHaveBeenCalledTimes(writes);
    });

    it('retains the archive on declined restore and cleans up one marked copy after reload', async () => {
        const saved = sidecar.state(context.chatId);
        saved.archive = [makeArchiveEntry(context.chat, 3, { id: 'old' })];
        context.chat.splice(3, 1);
        context.saveChat.mockResolvedValueOnce(false);
        expect(await restoreArchivedPassage('old')).toBe(-1);
        expect(context.chat).toHaveLength(4);
        expect(saved.archive).toHaveLength(1);
        fetchReplies.push(undefined, reply(409, {}));
        expect(await restoreArchivedPassage('old')).toBe(-1);
        expect(context.chat).toHaveLength(5);
        context.chat = structuredClone(context.chat);
        context.chat[3].swipe_info[0].extra = { storyStudioArchiveId: 'old' };
        resetArchiveCache();
        expect(await restoreArchivedPassage('old')).toBe(3);
        expect(context.chat).toHaveLength(5);
        expect(saved.archive).toEqual([]);
    });

    it('accepts the host copy of archived reasoning and timestamps on the first swipe', async () => {
        const message = { mes: 'Nightfall.', send_date: 'today', gen_started: 10, gen_finished: 11, extra: { reasoning: 'The sun set.' } };
        const entry = makeArchiveEntry([message], 0, { id: 'old' });
        const saved = sidecar.state(context.chatId);
        saved.archive = [entry];
        fetchReplies.push(undefined, reply(409, {}));
        expect(await restoreArchivedPassage('old', 'end')).toBe(-1);
        const live = context.chat.at(-1);
        live.swipes = [live.mes];
        live.swipe_id = 0;
        live.swipe_info = [{ send_date: live.send_date, gen_started: 10, gen_finished: 11, extra: { ...live.extra } }];
        expect(await restoreArchivedPassage('old')).toBe(context.chat.length - 1);
        expect(saved.archive).toEqual([]);
        expect(context.chat.at(-1).swipe_info[0].extra).toEqual({ reasoning: 'The sun set.', storyStudioArchiveId: 'old' });
    });

    it.each([
        ['another version', live => live.swipes.push('Another night.')],
        ['different swipe text', live => { live.swipes[0] = 'Another night.'; }],
        ['changed swipe reasoning', live => { live.swipe_info[0].extra.reasoning = 'Reconsidered.'; }],
        ['changed generation time', live => { live.swipe_info[0].gen_finished = 'later'; }],
        ['different nested marker', live => { live.swipe_info[0].extra.storyStudioArchiveId = 'other'; }],
    ])('preserves a sparse recovery record when its initialized swipe has %s', async (_label, edit) => {
        const entry = makeArchiveEntry([{ mes: 'Nightfall.', send_date: 'today', extra: { reasoning: 'The sun set.' } }], 0, { id: 'old' });
        const saved = sidecar.state(context.chatId);
        saved.archive = [entry];
        fetchReplies.push(undefined, reply(409, {}));
        expect(await restoreArchivedPassage('old', 'end')).toBe(-1);
        const live = context.chat.at(-1);
        live.swipes = [live.mes];
        live.swipe_id = 0;
        live.swipe_info = [{ send_date: live.send_date, extra: { ...live.extra } }];
        edit(live);
        const before = structuredClone(context.chat);
        expect(await restoreArchivedPassage('old')).toBe(-1);
        expect(context.chat).toEqual(before);
        expect(saved.archive).toEqual([entry]);
        expect(context.saveChat).toHaveBeenCalledTimes(1);
    });

});

describe('Story Studio timelines model', () => {
    it('counts passages and words, compacted prose included', () => {
        const chat = [...storyChat(), compacted('Hidden but counted.')];
        expect(storyCounts(chat)).toEqual({ passages: 5, words: 19 });
        expect(forkLabelFor(chat, 0)).toBe('The lighthouse stood dark.');
        expect(forkLabelFor([{ mes: 'word '.repeat(30) }], 0)).toHaveLength(48);
        expect(forkLabelFor([{ mes: '  ' }], 0)).toBe('Passage 1');
    });

    it('forks story state up to the fork point', () => {
        const state = {
            outline: [{ id: 'a', anchor: 0 }, { id: 'b', anchor: 4 }],
            beats: [{ id: 'x', anchor: 2 }, { id: 'y', anchor: 3 }],
            archive: [{ id: 'arc' }],
            paper: 'cream',
            counts: { archived: 4, words: 99 },
        };
        const fork = forkStoryState(state, 2, { title: 'Dark turn', parentChatId: 'Main', forkMesId: 2 }, { passages: 3, words: 12 });
        expect(fork.outline.map(item => item.id)).toEqual(['a']);
        expect(fork.beats.map(item => item.id)).toEqual(['x']);
        expect(fork.archive).toBeUndefined();
        expect(fork.paper).toBe('cream');
        expect(fork.timeline).toEqual({ title: 'Dark turn', parentChatId: 'Main', forkMesId: 2 });
        expect(fork.counts).toEqual({ archived: 0, words: 12, passages: 3 });
        expect(state.outline).toHaveLength(2);
    });

    it('builds the timeline tree from metadata and host branch names', () => {
        const sources = [
            timelineSource({ file_name: 'Main.jsonl', chat_items: 9, token_estimate: 400 }),
            timelineSource({ file_name: 'Main - Branch #1.jsonl', chat_metadata: { main_chat: 'Main', story_mode: { timeline: { title: 'Storm', parentChatId: 'Main', forkMesId: 3, forkLabel: 'The lamp', createdAt: '2026-12-02' }, counts: { passages: 4, words: 40 } } } }),
            timelineSource({ file_name: 'Main - Branch #2.jsonl', chat_items: 2 }),
            timelineSource({ file_name: 'Calm.jsonl', chat_metadata: { story_mode: { timeline: { title: 'Calm', parentChatId: 'Main - Branch #1', forkMesId: 5, createdAt: '2026-12-03' } } } }),
            timelineSource({ file_name: 'Unrelated.jsonl' }),
        ];
        expect(sources[0]).toMatchObject({ id: 'Main', words: 300, passages: 9, approximate: true, isTimeline: false });
        expect(sources[1]).toMatchObject({ title: 'Storm', parentId: 'Main', forkMesId: 3, words: 40, approximate: false, isTimeline: true });
        const tree = buildTimelineTree(sources, 'Calm');
        expect(tree.map(item => [item.id, item.depth, item.current, item.root])).toEqual([
            ['Main', 0, false, true],
            ['Main - Branch #2', 1, false, false],
            ['Main - Branch #1', 1, false, false],
            ['Calm', 2, true, false],
        ]);
        expect(buildTimelineTree(sources, 'Missing')).toEqual([]);
        expect(buildTimelineTree(sources, 'Unrelated').map(item => item.id)).toEqual(['Unrelated']);
    });
});

describe('Story Studio timelines on host branches', () => {
    it('branches at a passage, opens it and records the timeline', async () => {
        const branchName = 'Mara - 2026-12-06 - Branch #1';
        context.chatMetadata.story_mode.beats = [{ id: 'b1', anchor: 1, text: 'x', length: 'medium', status: 'pending', written: null }, { id: 'b2', anchor: 4, text: 'y', length: 'medium', status: 'pending', written: null }];
        let header;
        const createBranch = jest.fn(async (_index, options) => { header = options.withMetadata; return branchName; });
        setTimelineDeps({ createBranch });
        context.openCharacterChat = jest.fn(async (name) => {
            context.chatId = name;
            context.chat = storyChat().slice(0, 4);
            context.chatMetadata = { main_chat: 'Mara - 2026-12-06', ...structuredClone(header) };
        });
        const name = await createTimelineBranch(3, 'Storm');
        expect(name).toBe(branchName);
        expect(createBranch).toHaveBeenCalledWith(3, expect.objectContaining({ assertSource: expect.any(Function) }));
        expect(context.openCharacterChat).toHaveBeenCalledWith(branchName);
        const state = context.chatMetadata.story_mode;
        expect(state.timeline).toMatchObject({ title: 'Storm', parentChatId: 'Mara - 2026-12-06', forkMesId: 3, forkLabel: 'The lamp caught at last.' });
        expect(state.beats.map(beat => beat.id)).toEqual(['b1']);
        expect(state.counts).toMatchObject({ passages: 3, archived: 0 });
        expect(context.saveMetadata).toHaveBeenCalled();
        expect(fetchCalls[0]).toEqual({
            url: '/api/story-studio/state/clone',
            body: { scope: 'character', characterAvatar: 'mara.png', groupId: null, fromChatId: 'Mara - 2026-12-06', toChatId: branchName, maxMesId: 3, operationId: expect.any(String) },
        });
    });

    it('retries a failed clone on the existing branch before opening it', async () => {
        let header;
        const createBranch = jest.fn(async (_index, options) => { header = options.withMetadata; return 'Existing branch'; });
        setTimelineDeps({ createBranch });
        context.openCharacterChat = jest.fn(async name => { context.chatId = name; context.chatMetadata = structuredClone(header); });
        fetchReplies.push(reply(503, null));
        expect(await createTimelineBranch(1, 'Turn')).toBeNull();
        expect(context.openCharacterChat).not.toHaveBeenCalled();
        expect(await createTimelineBranch(1, 'Turn')).toBe('Existing branch');
        expect(createBranch).toHaveBeenCalledTimes(1);
        expect(fetchCalls[0].body).toEqual(fetchCalls[1].body);
    });

    it('does nothing when the host makes no branch', async () => {
        setTimelineDeps({ createBranch: async () => null });
        expect(await createTimelineBranch(1)).toBeNull();
        expect(await createTimelineBranch(42)).toBeNull();
    });

    it('switches and deletes other timelines but never the open one', async () => {
        context.openCharacterChat = jest.fn(async (name) => {
            context.chatId = name;
        });
        const deleteCharacterChat = jest.fn(async () => true);
        setTimelineDeps({ deleteCharacterChat });
        expect(await switchTimeline('Mara - 2026-12-06')).toBe(false);
        expect(await deleteTimeline('Mara - 2026-12-06', { confirm: false })).toBe(false);
        expect(await deleteTimeline('Other', { confirm: false })).toBe(true);
        expect(deleteCharacterChat).toHaveBeenCalledWith(0, 'Other');
        context.callGenericPopup = jest.fn(async () => 0);
        context.POPUP_TYPE = { CONFIRM: 2 };
        context.POPUP_RESULT = { AFFIRMATIVE: 1 };
        expect(await deleteTimeline('Other')).toBe(false);
        expect(await deleteTimeline('<b>x</b> & "y"')).toBe(false);
        expect(context.callGenericPopup.mock.lastCall[0]).toContain('&lt;b&gt;x&lt;/b&gt; &amp; &quot;y&quot;');
        expect(await switchTimeline('Other')).toBe(true);
        expect(context.chatId).toBe('Other');
    });
});
