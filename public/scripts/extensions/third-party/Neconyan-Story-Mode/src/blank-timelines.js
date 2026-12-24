/**
 * Timelines of a blank story. Each branch is a story of its own on the server,
 * and only the branch records which story and passage it left from.
 */
import * as api from './api.js';
import { CHAT_KEY } from './core.js';
import { tellMemoriesLeftOut } from './blank-stories.js';
import { branchBlankStory, listBlankTimelines } from './standalone.js';
import { assertCurrentSource, captureSource, sourceIsCurrent } from './state-contract.js';
import { buildTimelineTree, forkLabelFor, storyCounts, timelineSource } from './timelines.js';

/** The open story with every branch around it. */
export async function listBranches() {
    const context = api.ctx();
    const source = captureSource(context);
    const { id, title } = context.standaloneStory;
    let stories = [];
    try {
        stories = await listBlankTimelines();
    } catch (error) {
        console.warn('[Story Mode] Timelines not listed', error);
        api.toast('error', 'The other timelines didn\'t load. Try again.');
    }
    if (!sourceIsCurrent(source, api.ctx())) return [];
    if (!stories.some((story) => story.id === id)) stories.push({ id, title, timeline: context.chatMetadata?.[CHAT_KEY]?.timeline });
    const live = storyCounts(context.chat);
    return buildTimelineTree(stories.map((story) => ({
        ...timelineSource({ file_id: story.id, chat_metadata: { [CHAT_KEY]: { timeline: story.timeline ?? {} } } }),
        title: story.title,
        ...(story.id === id ? live : { words: story.words, passages: story.passages }),
        approximate: false,
    })), id);
}

export async function openBranch(id) {
    const { openStoryById } = await import('./main.js');
    return openStoryById(id);
}

/** Makes a story from the passages up to this one and opens it. Resolves its id, or null. */
export async function createBranch(mesId) {
    const context = api.ctx();
    const source = captureSource(context);
    const message = source.chat?.[mesId];
    if (!message) return null;
    if (api.isBusy()) {
        api.toast('info', 'Let the current reply finish before branching.');
        return null;
    }
    try {
        await api.finishOpenEdit?.();
        assertCurrentSource(source, api.ctx());
        if (source.chat[mesId] !== message) throw new Error('The fork passage changed. Select it again.');
        const branch = await branchBlankStory(context.standaloneStory.id, mesId, forkLabelFor(source.chat, mesId));
        tellMemoriesLeftOut(branch);
        if (sourceIsCurrent(source, api.ctx())) await openBranch(branch.id);
        return branch.id;
    } catch (error) {
        console.error('[Story Mode] the branch was not made', error);
        api.toast('error', error.unknown
            ? 'The connection dropped before the branch was confirmed. Look under Timelines before you try again.'
            : error.message);
        return null;
    }
}
