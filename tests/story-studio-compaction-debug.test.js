/* global globalThis */
'use strict';

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
    BUDGET_LIMITS,
    MAX_SUMMARY_CHARS,
    SUMMARIES_PROMPT_KEY,
    applySummaries,
    chapterRange,
    compactEra,
    contextUsage,
    getSummaries,
    librarianRole,
    nextChapterToCompact,
    normalizeContextBudget,
    normalizeSummaries,
    normalizeSummary,
    removeSummary,
    saveSummaries,
    setCompacted,
    summariesBefore,
    summarizeChapter,
    uncompactChapter,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/compaction.js';
import {
    RingBuffer,
    TRACE_SIZE,
    clearTrace,
    getLastActivatedLore,
    getTrace,
    lastActivation,
    install as installDebug,
    loreEntry,
    normalizeEntry,
    onChatCompletionPromptReady,
    onPromptCombined,
    onStudioRequest,
    onWorldInfoActivated,
    promptText,
    recallSnapshot,
    recordEntry,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/debug.js';
import { changeTemperature, routingRows } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/presets.js';
import { ROLE_DEFINITIONS, ROLE_LIBRARIAN, ROLE_PREWRITER } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/routing.js';
import * as api from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js';

const extensionRoot = new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/', import.meta.url);

function source(relative) {
    return readFileSync(new URL(relative, extensionRoot), 'utf8');
}

const OUTLINE = [
    { id: 'ch1', kind: 'chapter', anchor: 0, title: 'The Harbour' },
    { id: 'ch2', kind: 'chapter', anchor: 3, title: 'The Storm' },
    { id: 'ch3', kind: 'chapter', anchor: 6, title: 'The Lighthouse' },
];

function storyChat() {
    return [
        { mes: 'The ferry docked at dawn.', is_user: false, extra: {} },
        { mes: 'Mara counted the gulls.', is_user: false, extra: { mewmoryKeepHidden: true } },
        { mes: 'A note the writer hid.', is_user: false, is_system: true, extra: {} },
        { mes: 'Clouds rolled in from the west.', is_user: false, extra: {} },
        { mes: 'The mast cracked.', is_user: false, extra: {} },
        { mes: 'They bailed water until noon.', is_user: false, extra: {} },
        { mes: 'The lamp turned on its own.', is_user: false, extra: {} },
    ];
}

let context;

function makeContext(overrides = {}) {
    const listeners = new Map();
    return {
        chatId: 'chat-a',
        characterId: '7',
        chat: storyChat(),
        chatMetadata: { story_mode: { outline: OUTLINE.map((entry) => ({ ...entry })) } },
        extensionSettings: { 'Neconyan-Story-Mode': {}, connectionManager: { profiles: ['lib', 'lib-profile', 'pre'].map(id => ({ id, api: 'openrouter' })) } },
        CONNECT_API_MAP: { openrouter: { selected: 'openai' } },
        getPresetManager: api => api === 'openai' ? { getAllPresets: () => ['Tidy'] } : null,
        saveSettingsDebounced: jest.fn(),
        saveMetadata: jest.fn(async () => true),
        saveChat: jest.fn(async () => true),
        setExtensionPrompt: jest.fn(),
        substituteParams: (text) => String(text).replaceAll('{{char}}', 'Mara'),
        generateRaw: jest.fn(async () => 'An in-process summary.'),
        ConnectionManagerRequestService: { sendRequest: jest.fn(async () => 'A routed summary.') },
        eventTypes: {
            WORLD_INFO_ACTIVATED: 'world_info_activated',
            GENERATE_AFTER_COMBINE_PROMPTS: 'generate_after_combine_prompts',
            CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready',
        },
        eventSource: {
            listeners,
            on: jest.fn((name, listener) => listeners.set(name, listener)),
            removeListener: jest.fn((name) => listeners.delete(name)),
        },
        ...overrides,
    };
}

beforeEach(() => {
    context = makeContext();
    globalThis.SillyTavern = { getContext: () => context };
});

afterEach(() => {
    delete globalThis.SillyTavern;
});

describe('Story Studio context budget', () => {
    it('normalises the budget and keeps only a summarise step as deferred work', () => {
        expect(normalizeContextBudget(null)).toEqual({ mode: 'all', limit: 0, autoCompactChapters: false });
        expect(normalizeContextBudget({ mode: 'all', limit: 900 })).toEqual({ mode: 'all', limit: 0, autoCompactChapters: false });
        expect(normalizeContextBudget({ mode: 'words', limit: 10 }).limit).toBe(BUDGET_LIMITS.words.min);
        expect(normalizeContextBudget({ mode: 'tokens', limit: 'lots' }).limit).toBe(BUDGET_LIMITS.tokens.fallback);
        expect(normalizeContextBudget({ mode: 'passages', limit: 1e9 }).limit).toBe(BUDGET_LIMITS.passages.max);
        expect(normalizeContextBudget({
            mode: 'passages', limit: 40, autoCompactChapters: true, deferredStep: { kind: 'summarize', chapterId: 'ch1' },
        })).toEqual({ mode: 'passages', limit: 40, autoCompactChapters: true, deferredStep: { kind: 'summarize', chapterId: 'ch1' } });
        expect(normalizeContextBudget({ mode: 'passages', deferredStep: { kind: 'delete', chapterId: 'ch1' } }).deferredStep).toBeUndefined();
    });

    it('measures what the visible story uses and flags when it runs over', () => {
        const usage = contextUsage({ mode: 'passages', limit: 4 }, context.chat);
        expect(usage.passages).toBe(6);
        expect(usage.used).toBe(6);
        expect(usage.over).toBe(true);
        expect(contextUsage({ mode: 'all', limit: 0 }, context.chat).over).toBe(false);
    });

    it('never offers the chapter still being written for automatic compaction', () => {
        expect(nextChapterToCompact(OUTLINE, [], context.chat)).toBe('ch1');
        expect(nextChapterToCompact(OUTLINE, [{ chapterIds: ['ch1'] }], context.chat)).toBe('ch2');
        const single = [OUTLINE[0]];
        expect(nextChapterToCompact(single, [], context.chat)).toBeNull();
    });
});

describe('Story Studio summaries', () => {
    it('caps summary text and drops summaries without text or a valid range', () => {
        const long = normalizeSummary({ text: 'x'.repeat(5000), fromAnchor: 0, toAnchor: 2, kind: 'era', chapterIds: ['ch1', 'ch1'] });
        expect(long.text).toHaveLength(MAX_SUMMARY_CHARS);
        expect(long.kind).toBe('era');
        expect(long.chapterIds).toEqual(['ch1']);
        expect(normalizeSummary({ text: '', fromAnchor: 0, toAnchor: 1 })).toBeNull();
        expect(normalizeSummary({ text: 'Fine', fromAnchor: 4, toAnchor: 1 })).toBeNull();
        expect(normalizeSummaries([
            { id: 'sum-b', text: 'Later', fromAnchor: 3, toAnchor: 5 },
            { id: 'sum-a', text: 'Earlier', fromAnchor: 0, toAnchor: 2 },
        ]).map((item) => item.id)).toEqual(['sum-a', 'sum-b']);
    });

    it('finds a chapter range from the outline and the chat length', () => {
        expect(chapterRange('ch1', { outline: OUTLINE, chatLength: 7 })).toMatchObject({ from: 0, to: 2, last: false });
        expect(chapterRange('ch3', { outline: OUTLINE, chatLength: 7 })).toMatchObject({ from: 6, to: 6, last: true });
        expect(chapterRange('missing', { outline: OUTLINE, chatLength: 7 })).toBeNull();
    });

    it('summarises a chapter through the Librarian connection with its own temperature', async () => {
        context.extensionSettings['Neconyan-Story-Mode'] = {
            roleBindings: { [ROLE_LIBRARIAN]: { connectionProfileId: 'lib-profile', presetName: 'Tidy', temperature: 0.3 } },
        };
        expect(librarianRole()).toBe(ROLE_LIBRARIAN);

        const summary = await summarizeChapter('ch1');

        const [profileId, messages, , custom, overridePayload] = context.ConnectionManagerRequestService.sendRequest.mock.calls[0];
        expect(profileId).toBe('lib-profile');
        expect(custom).toMatchObject({ includePreset: true, presetName: 'Tidy' });
        expect(overridePayload).toEqual({ temperature: 0.3 });
        expect(messages[1].content).toContain('The ferry docked at dawn.');
        expect(messages[1].content).not.toContain('A note the writer hid.');
        expect(context.generateRaw).not.toHaveBeenCalled();

        expect(summary).toMatchObject({ kind: 'chapter', chapterIds: ['ch1'], fromAnchor: 0, toAnchor: 2, title: 'The Harbour', text: 'A routed summary.' });
        expect(context.chatMetadata.story_mode.summaries).toHaveLength(1);
        expect(context.chatMetadata.story_mode.outline).toHaveLength(3);
    });

    it('hides covered passages with a Studio flag and leaves Mewmory and writer flags alone', async () => {
        await summarizeChapter('ch1');

        const [first, second, hidden, untouched] = context.chat;
        expect(first.is_system).toBe(true);
        expect(first.extra.story_mode).toEqual({ compacted: true });
        expect(second.is_system).toBe(true);
        expect(second.extra.mewmoryKeepHidden).toBe(true);
        expect(second.extra.story_mode.compacted).toBe(true);
        expect(hidden.is_system).toBe(true);
        expect(hidden.extra.story_mode).toBeUndefined();
        expect(untouched.is_system).toBeFalsy();
        expect(context.saveChat).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(context.chat.map((message) => message.extra))).not.toContain('ferry');
    });

    it('falls back to the in-process request without a Librarian or Prewriter connection', async () => {
        expect(librarianRole()).toBe(ROLE_LIBRARIAN);
        await summarizeChapter('ch2', { compact: false });
        expect(context.generateRaw).toHaveBeenCalledWith(expect.objectContaining({ preserveReasoningBudget: true }));
        expect(context.chat[3].is_system).toBeFalsy();
    });

    it('uses the Prewriter connection when only the Prewriter is routed', () => {
        context.extensionSettings['Neconyan-Story-Mode'] = { roleBindings: { [ROLE_PREWRITER]: { connectionProfileId: 'pre' } } };
        expect(librarianRole()).toBe(ROLE_PREWRITER);
    });

    it('injects only active summaries before the continued passage', async () => {
        await summarizeChapter('ch1');
        await summarizeChapter('ch2', { compact: false });

        const before = summariesBefore(6);
        expect(before.map((item) => item.chapterIds[0])).toEqual(['ch1']);
        expect(summariesBefore(2)).toEqual([]);

        const value = applySummaries(6);
        expect(value).toContain('[Earlier in the story, summarised]');
        expect(value).toContain('The Harbour:');
        expect(context.setExtensionPrompt).toHaveBeenLastCalledWith(SUMMARIES_PROMPT_KEY, value, 0, 0, false, 0);
        expect(SUMMARIES_PROMPT_KEY).toBe('page_sbstory_summaries');
    });

    it('escapes macros in summaries so the page prompt can travel to durable jobs', async () => {
        context.ConnectionManagerRequestService.sendRequest.mockResolvedValueOnce('Mara met {{user}} by the pier.');
        context.extensionSettings['Neconyan-Story-Mode'] = { roleBindings: { [ROLE_LIBRARIAN]: { connectionProfileId: 'lib' } } };
        await summarizeChapter('ch1');
        expect(applySummaries(6)).not.toContain('{{');
    });

    it('restores a chapter when it is uncompacted and keeps the summary for later', async () => {
        await summarizeChapter('ch1');
        const restored = await uncompactChapter('ch1');

        expect(restored).toBe(2);
        expect(context.chat[0].is_system).toBe(false);
        expect(context.chat[0].extra.story_mode).toBeUndefined();
        expect(context.chat[1].extra).toEqual({ mewmoryKeepHidden: true });
        expect(context.chat[2].is_system).toBe(true);
        expect(getSummaries()).toHaveLength(1);
        expect(summariesBefore(6)).toEqual([]);
    });

    it('refuses a full summary collection before requesting a model or hiding prose', async () => {
        const pinned = Array.from({ length: 200 }, (_, i) => ({
            id: 'sum-' + i, kind: 'chapter', chapterIds: ['saved-' + i], pinned: true,
            text: 'Saved summary.', fromAnchor: 0, toAnchor: 1,
        }));
        context.chatMetadata.story_mode.summaries = pinned;
        await expect(summarizeChapter('ch1')).rejects.toThrow('200 summaries');
        expect(context.chatMetadata.story_mode.summaries).toEqual(pinned);
        expect(context.chat[0].is_system).toBeFalsy();
        expect(context.generateRaw).not.toHaveBeenCalled();
        expect(context.saveChat).not.toHaveBeenCalled();
    });

    it('keeps passages and summaries together when the host declines the save', async () => {
        context.saveChat.mockResolvedValueOnce(false);
        await expect(summarizeChapter('ch1')).rejects.toThrow();
        expect(getSummaries()).toEqual([]);
        expect(context.chat[0].is_system).toBeFalsy();
        expect(context.saveChat).toHaveBeenCalledWith({ throwOnError: true });
        expect(context.saveMetadata).not.toHaveBeenCalled();
    });

    it('discards a summary if a source passage changes while waiting', async () => {
        context.generateRaw.mockImplementationOnce(async () => {
            context.chat[0].mes += ' Another line.';
            return 'Old summary';
        });
        await expect(summarizeChapter('ch1')).rejects.toThrow();
        expect(getSummaries()).toEqual([]);
        expect(context.saveChat).not.toHaveBeenCalled();
    });

    it('keeps the new chat and unrelated edits intact on a late save refusal', async () => {
        const previous = context;
        previous.saveChat.mockImplementationOnce(async () => {
            previous.chat[0].mes += ' Changed while saving.';
            previous.chat[0].extra.concurrentNote = 'Keep';
            previous.chatMetadata.story_mode.note = 'New annotation.';
            context = makeContext();
            return false;
        });
        await expect(summarizeChapter('ch1')).rejects.toThrow();
        expect(previous.chat[0].mes).toContain('Changed while saving.');
        expect(previous.chat[0].is_system).toBeFalsy();
        expect(previous.chat[0].extra).toEqual({ concurrentNote: 'Keep' });
        expect(previous.chatMetadata.story_mode.note).toBe('New annotation.');
        expect(previous.chatMetadata.story_mode.summaries).toBeUndefined();
        expect(getSummaries()).toEqual([]);
        expect(context.saveChat).not.toHaveBeenCalled();
    });

    it('rolls passages back when the chat cannot be saved', async () => {
        context.saveChat.mockRejectedValueOnce(new Error('offline'));
        await expect(setCompacted([0, 3], true)).rejects.toThrow('The chat could not be saved, so nothing was hidden or restored.');
        expect(context.chat[0].is_system).toBeFalsy();
        expect(context.chat[0].extra).toEqual({});
        expect(context.chat[3].is_system).toBeFalsy();
    });

    it('merges unpinned summaries into an era and keeps pinned ones', async () => {
        await saveSummaries([
            { id: 'sum-one', kind: 'chapter', chapterIds: ['ch1'], fromAnchor: 0, toAnchor: 2, title: 'The Harbour', text: 'Docked.' },
            { id: 'sum-two', kind: 'chapter', chapterIds: ['ch2'], fromAnchor: 3, toAnchor: 5, title: 'The Storm', text: 'Bailed.' },
            { id: 'sum-pin', kind: 'chapter', chapterIds: ['ch3'], fromAnchor: 6, toAnchor: 6, title: 'The Lighthouse', text: 'Lamp.', pinned: true },
        ]);
        await expect(compactEra(['sum-one', 'sum-pin'])).rejects.toThrow('Pick at least two unpinned summaries to merge.');

        const era = await compactEra(['sum-one', 'sum-two', 'sum-pin']);

        expect(era).toMatchObject({ kind: 'era', chapterIds: ['ch1', 'ch2'], fromAnchor: 0, toAnchor: 5, title: 'The Harbour, The Storm' });
        expect(getSummaries().map((item) => item.id)).toEqual([era.id, 'sum-pin']);
    });

    it('restores every covered passage when a summary is deleted', async () => {
        const summary = await summarizeChapter('ch1');
        expect(await removeSummary(summary.id)).toBe(true);
        expect(context.chat[0].is_system).toBe(false);
        expect(context.chatMetadata.story_mode.summaries).toBeUndefined();
    });
});

describe('Story Studio role temperature in the popover', () => {
    it('lists the six roles and sets or clears a role temperature without touching its connection', () => {
        const rows = routingRows({}, { profiles: [], presetsFor: () => [] });
        expect(rows).toHaveLength(ROLE_DEFINITIONS.length);
        expect(rows.map((row) => row.role)).toEqual(['continuation', 'selection', 'beats', 'prewriter', 'librarian', 'workshop']);

        const bound = { librarian: { connectionProfileId: 'lib', presetName: 'Tidy' } };
        const warm = changeTemperature(bound, 'librarian', '0.85');
        expect(warm.librarian).toEqual({ connectionProfileId: 'lib', presetName: 'Tidy', temperature: 0.85 });
        expect(changeTemperature(warm, 'librarian', '').librarian).toEqual({ connectionProfileId: 'lib', presetName: 'Tidy' });
        expect(changeTemperature({}, 'prewriter', 7).prewriter).toBeUndefined();
        expect(bound.librarian.temperature).toBeUndefined();
    });
});

describe('Story Studio debug trace', () => {
    afterEach(() => {
        clearTrace('chat-x');
        clearTrace(api.chatKey());
    });

    it('keeps the newest twenty entries per chat', () => {
        const ring = new RingBuffer(3);
        for (const value of [1, 2, 3, 4, 5]) ring.push(value);
        expect(ring.toArray()).toEqual([3, 4, 5]);
        expect(ring.length).toBe(3);

        for (let index = 0; index < TRACE_SIZE + 5; index++) recordEntry({ kind: 'continue', prompt: `prompt ${index}` }, 'chat-x');
        const trace = getTrace('chat-x');
        expect(trace).toHaveLength(TRACE_SIZE);
        expect(trace[0].promptPreview).toBe('prompt 5');
        expect(getTrace('chat-y')).toEqual([]);
    });

    it('bounds prompt previews and normalises the request details', () => {
        const entry = normalizeEntry({ kind: 'nonsense', connectionProfileId: 'p1', presetName: 'Spiky', temperature: 'hot', prompt: 'y'.repeat(7000), elapsedMs: 42 });
        expect(entry.kind).toBe('continue');
        expect(entry.profile).toBe('p1');
        expect(entry.preset).toBe('Spiky');
        expect(entry.temperature).toBeNull();
        expect(entry.promptPreview.length).toBeLessThan(6100);
        expect(entry.promptPreview).toContain('1000 more characters');
        expect(entry.tokenEstimate).toBeGreaterThan(0);
        expect(promptText([{ role: 'system', content: 'Rules' }, { role: 'user', content: 'Go' }])).toBe('[system] Rules\n\n[user] Go');
    });

    it('remembers the last activated lore for each chat', () => {
        const key = api.chatKey();
        expect(key).toBe('character:7:chat-a');
        onWorldInfoActivated([{ uid: 4, world: 'Coast', comment: 'Lighthouse', key: ['lamp', 'tower'], constant: false }]);
        expect(getLastActivatedLore(key)).toEqual([{ uid: 4, world: 'Coast', comment: 'Lighthouse', keys: ['lamp', 'tower'], constant: false }]);
        expect(getLastActivatedLore('character:7:chat-b')).toEqual([]);
        // The Codex keeps its estimate until a send in that chat has really been scanned.
        expect(lastActivation('character:7:chat-b')).toBeNull();
        expect(lastActivation(key)).toMatchObject({ entries: [{ uid: 4, world: 'Coast' }] });
        expect(lastActivation(key).at).toBeGreaterThan(0);
        expect(loreEntry(null)).toBeNull();
    });

    it('records a continuation with the host prompt, lore, Mewmory recall and reasoning', () => {
        const key = api.chatKey();
        context.chat.push({
            mes: 'The lamp flickered.',
            extra: { mewmoryRecall: { records: ['lamp'], passages: 2, promises: 1, promiseCountVersion: 2 }, reasoning: 'Keep it quiet.' },
        });
        const mesId = context.chat.length - 1;
        const started = { kind: 'continue', role: 'continuation', connectionProfileId: 'p1', presetName: 'Prose', temperature: 0.7, direction: 'Quiet', chatKey: key, startedAt: 1000 };

        onStudioRequest({ ...started, phase: 'start' });
        onWorldInfoActivated([{ uid: 9, world: 'Coast', comment: 'Pier' }]);
        onPromptCombined({ prompt: 'ignored dry run', dryRun: true });
        onChatCompletionPromptReady({ chat: [{ role: 'system', content: 'Story rules' }], dryRun: false });
        onStudioRequest({ ...started, phase: 'end', success: true, mesId, elapsedMs: 1234 });

        const [entry] = getTrace(key);
        expect(entry).toMatchObject({ kind: 'continue', role: 'continuation', profile: 'p1', preset: 'Prose', temperature: 0.7, elapsedMs: 1234, success: true });
        expect(entry.promptPreview).toBe('[system] Story rules');
        expect(entry.lore.map((item) => item.uid)).toEqual([9]);
        expect(recallSnapshot(context.chat[mesId])).toEqual(entry.recall);
        expect(entry.recall).toMatchObject({ passages: 2, promises: 1 });
        expect(entry.reasoning).toContain('Keep it quiet.');
    });

    it('keeps the memory and passage counts of an old receipt without reporting an unverified promise', () => {
        const legacy = { records: ['lamp'], passages: 2, promises: 1 };
        expect(recallSnapshot({ extra: { mewmoryRecall: legacy } })).toEqual({ memories: 1, passages: 2, promises: 0 });
    });

    it('records Studio role requests with their own prompt and listens to the host events', async () => {
        const stop = installDebug();
        expect([...context.eventSource.listeners.keys()].sort()).toEqual([
            'chat_completion_prompt_ready',
            'generate_after_combine_prompts',
            'world_info_activated',
        ]);

        context.extensionSettings['Neconyan-Story-Mode'] = { roleBindings: { [ROLE_LIBRARIAN]: { connectionProfileId: 'lib', temperature: 0.2 } } };
        await summarizeChapter('ch1', { compact: false });

        const [entry] = getTrace(api.chatKey());
        expect(entry).toMatchObject({ kind: 'librarian', role: 'librarian', profile: 'lib', temperature: 0.2, success: true });
        expect(entry.promptPreview).toContain('The ferry docked at dawn.');
        expect(entry.lore).toEqual([]);

        stop();
        expect(context.eventSource.listeners.size).toBe(0);
    });

    it('keeps the trace in memory only', () => {
        const text = source('src/debug.js');
        expect(text).not.toMatch(/accountStorage|localStorage|sessionStorage|saveSettings|saveMetadata|setStudioMeta/);
        expect(text).toContain('WORLD_INFO_ACTIVATED');
        expect(text).toContain('GENERATE_AFTER_COMBINE_PROMPTS');
        expect(text).toContain('CHAT_COMPLETION_PROMPT_READY');
    });
});

describe('Story Studio compaction contracts', () => {
    it('never stores prose in message extras or touches the Mewmory hidden flag', () => {
        const text = source('src/compaction.js');
        expect(text).not.toMatch(/(?:delete\s+[^;]*mewmoryKeepHidden|mewmoryKeepHidden\s*=(?!=))/);
        expect(text).not.toMatch(/accountStorage/);
        expect(text).toContain('compacted: true');
    });
});
