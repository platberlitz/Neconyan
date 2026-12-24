/**
 * What the start page can do with stories that belong to no character, apart
 * from opening them: ask for a title, rename, duplicate and delete.
 */
import * as api from './api.js';
import { confirmPopup } from './archive.js';
import { blankStoryHasMemories, deleteBlankStory, duplicateBlankStory, renameBlankStory } from './standalone.js';
import { forgetStory } from './unsaved.js';

const TITLE_LENGTH = 200;

function report(message, error) {
    console.error('[Story Mode]', error);
    api.toast('error', message);
}

/** A new story can arrive without its memories: the text matters more, so it is kept and the writer is told. */
export function tellMemoriesLeftOut(story) {
    if (story?.memoriesLeftOut) api.toast('warning', 'The new story was made, but its memories could not be copied. Mewmory starts empty there.');
}

/** Asks for a title. Null means the person backed out; an empty title is a valid answer. */
export async function askTitle(question, { current = '', okButton } = {}) {
    const context = api.ctx();
    if (typeof context?.callGenericPopup !== 'function') return globalThis.prompt?.(question, current) ?? null;
    const value = await context.callGenericPopup(question, context.POPUP_TYPE?.INPUT ?? 3, current, { okButton });
    return typeof value === 'string' ? value.trim().slice(0, TITLE_LENGTH) : null;
}

/** The open story's title stands in the Meownuscript header and in the app's top bar. */
async function showNewTitle() {
    try {
        (await import('./studio.js')).refreshStudio(api.ctx());
        globalThis.NeconyanShell?.refreshTopBarLabel?.();
    } catch (error) {
        console.warn('[Story Mode] The new title could not be shown yet:', error);
    }
}

/** Each of these resolves true when the list has to be drawn again. */
export async function renameStory(story) {
    const title = await askTitle('Name this story', { current: story.title, okButton: 'Rename' });
    if (!title || title === story.title) return false;
    try {
        await renameBlankStory(story.id, title);
    } catch (error) {
        report('The story could not be renamed. Try again.', error);
        return false;
    }
    if (api.ctx()?.standaloneStory?.id === story.id) await showNewTitle();
    return true;
}

export async function duplicateStory(story) {
    try {
        tellMemoriesLeftOut(await duplicateBlankStory(story.id));
        return true;
    } catch (error) {
        report('The story could not be duplicated. Try again.', error);
        return false;
    }
}

export async function deleteStory(story) {
    const memories = await blankStoryHasMemories(story.id);
    let question = `Delete '${story.title}'? One recovery copy goes to your chat backups.`;
    if (memories === null) question = `Delete '${story.title}'? One recovery copy goes to your chat backups. Any memories it has are deleted with it.`;
    else if (memories) question = `Delete '${story.title}'? One recovery copy goes to your chat backups. Its memories are deleted with it.`;
    if (!await confirmPopup(question)) return false;
    try {
        await deleteBlankStory(story.id);
    } catch (error) {
        report('The story could not be deleted. Try again.', error);
        return false;
    }
    await forgetStory(story.id);
    return true;
}
