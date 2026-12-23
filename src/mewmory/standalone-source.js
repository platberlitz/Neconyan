import { isManuscriptId } from '../story-studio/manuscripts.js';

/** A blank story's address. The marker is present only here, so the names of card and group memory files never change. */
export const standaloneLocator = id => ({ chat: id, avatar: '', group: false, standalone: true });

let stopWork = null;

/** The memory worker says here how its work is stopped, so deleting a story does not have to load the worker. */
export function onStandaloneDeleted(stop) {
    stopWork = stop;
}

/** Called once a blank story is gone. */
export function standaloneDeleted(directories, id, owner) {
    stopWork?.(directories, standaloneLocator(id), owner);
}

/**
 * What Mewmory may see of a blank story: its passages as narration, and the few story settings it needs. The cast's
 * Private notes, the outline and everything else a writer keeps beside the prose stay behind.
 */
export function standaloneSource({ metadata, messages, filename }) {
    const kept = {};
    for (const key of ['world_info', 'mewmory_off_record', 'integrity']) if (metadata[key] !== undefined) kept[key] = metadata[key];
    const timeline = metadata.story_mode?.timeline;
    if (isManuscriptId(timeline?.parentChatId) && Number.isSafeInteger(timeline.forkMesId)) {
        kept.main_chat = timeline.parentChatId;
        kept.branched_at = timeline.forkMesId;
    }
    return { metadata: kept, messages: messages.map(narration), filename };
}

function narration(message) {
    const passage = { ...message, name: '', is_user: false };
    if (message.extra?.story_mode) {
        const { story_mode: details, ...extra } = message.extra;
        passage.extra = extra;
        // A chapter summary hides its passages from the prompt. They are still part of the story, so their memories stay.
        if (details.compacted === true) passage.is_system = false;
    }
    return passage;
}
