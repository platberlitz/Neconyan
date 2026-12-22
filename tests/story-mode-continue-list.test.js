/* global globalThis */
import { afterEach, describe, expect, test } from '@jest/globals';
import { setChatFlag } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js';
import { canContinueStory, forkStoryState, hasStoryWork } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/timelines.js';

const beats = [{ id: 'b1', text: 'Light the lamp' }];

describe('which saved chats Continue a story offers', () => {
    test.each([
        ['an outline', { outline: [{ id: 'c1', title: 'One' }] }],
        ['beats', { beats }],
        ['chapter summaries', { summaries: [{ id: 's1' }] }],
        ['an archive', { archive: [{ id: 'a1' }] }],
        ['a title', { title: 'The lantern boat' }],
        ['a branch made in the story', { timeline: { id: 't2', parentId: 't1', forkMesId: 0 } }],
        ['a brief', { prewriter: { activeBrief: 'Keep it quiet.', level: 'light' } }],
        ['a custom prompt block', { promptConfig: { templates: {}, roleOverrides: {}, customBlocks: [{ id: 'p1' }] } }],
        ['a wizard draft', { wizard: { checklist: { title: '', characters: [] }, answers: { premise: 'A harbour.' }, log: [] } }],
    ])('a chat an older version marked as left still counts when it holds %s', (_name, work) => {
        expect(hasStoryWork(work)).toBe(true);
        expect(canContinueStory({ ...work, enabled: false })).toBe(true);
        expect(canContinueStory(work)).toBe(true);
        expect(canContinueStory({ ...work, enabled: false, optedOut: true })).toBe(false);
    });

    test.each([
        ['nothing', undefined],
        ['only the old flag', { enabled: false }],
        ['empty lists', { enabled: false, outline: [], beats: [], summaries: [], archive: [] }],
        ['preferences and badges', { paper: 'sage', contextBudget: { tokens: 4000 }, counts: { words: 50, passages: 1 } }],
        ['the record a renamed parent stamps', { timeline: { id: 't2', parentId: 't1' } }],
        ['pre-writer switches', { prewriter: { activeBrief: '', level: 'light', clarify: true, guided: true } }],
        ['default prompts', { promptConfig: { templates: {}, roleOverrides: {}, customBlocks: [] } }],
        ['an empty wizard', { wizard: { checklist: { title: '', characters: [], outline: { chapters: [], beats: [] } }, answers: {}, skipped: ['tone'], log: [], opening: '' } }],
    ])('an ordinary chat holding %s is not offered', (_name, state) => {
        expect(canContinueStory(state)).toBe(false);
    });

    test('a marked story is always offered', () => {
        expect(canContinueStory({ enabled: true })).toBe(true);
    });

    test('a new branch does not inherit the choice to stop', () => {
        const fork = forkStoryState({ enabled: false, optedOut: true, beats: [] }, 1, { id: 't2', forkMesId: 1 }, { words: 5, passages: 1 });
        expect(fork).not.toHaveProperty('optedOut');
    });
});

describe('the saved choice', () => {
    const original = globalThis.SillyTavern;
    afterEach(() => { globalThis.SillyTavern = original; });

    test('stopping marks the chat, starting again clears the mark, and a failed save restores the old state', async () => {
        let saved = true;
        const context = { chatId: 'Draft', chat: [], chatMetadata: { story_mode: { beats } }, saveMetadata: async () => saved };
        globalThis.SillyTavern = { getContext: () => context };
        expect(await setChatFlag(false)).toBe(true);
        expect(context.chatMetadata.story_mode).toEqual({ beats, enabled: false, optedOut: true });
        expect(await setChatFlag(true)).toBe(true);
        expect(context.chatMetadata.story_mode).toEqual({ beats, enabled: true });
        saved = false;
        await setChatFlag(false).catch(() => {});
        expect(context.chatMetadata.story_mode).toEqual({ beats, enabled: true });
    });
});
