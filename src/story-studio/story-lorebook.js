import fs from 'node:fs';
import path from 'node:path';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { deleteAuthoringFileLocked, readAuthoringFileLocked, writeAuthoringFileLocked } from '../authoring-store.js';
import { StoryStudioError } from './errors.js';
import { roleplayAccountBase, roleplayAccountStamp, withRoleplayAccount } from '../roleplay-store.js';

/** Runs lorebook work under the account's file lock, or plainly in an account that has none yet. */
export function withLorebooks(directories, work) {
    const base = roleplayAccountBase(directories);
    return base ? withRoleplayAccount(base, roleplayAccountStamp(base), work) : work(null);
}

/** The app names a story's own lorebook after the story. Any other name was linked by hand or belongs to another story. */
function isOwnLorebook(name, storyId) {
    const own = `Chat Book ${storyId}`;
    return name === own || (name.startsWith(own) && /^ (?:\d+|\(\d+\))$/.test(name.slice(own.length)));
}

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const bookFile = (directories, book) => path.join(directories.worlds, `${book}.json`);

/** Writes a story's own lorebook under a name nothing else has and links it. Returns a function that takes it away again. */
function addOwnLorebook(directories, metadata, { storyId, bytes, lease }) {
    let name = `Chat Book ${storyId}`;
    for (let number = 2; fs.lstatSync(bookFile(directories, name), { throwIfNoEntry: false }); number++) name = `Chat Book ${storyId} ${number}`;
    const target = bookFile(directories, name);
    if (lease) writeAuthoringFileLocked(lease, target, bytes);
    else writeFileAtomicSync(target, bytes);
    metadata.world_info = name;
    return () => {
        if (lease) deleteAuthoringFileLocked(lease, target);
        else fs.rmSync(target, { force: true });
    };
}

/** Gives a new story the lorebook that came with it. Returns the undo function, or null for a story without entries. */
export function writeStoryLorebook(directories, metadata, { to, lorebook, lease = null }) {
    if (lorebook === undefined || lorebook === null) return null;
    const entries = lorebook.entries;
    if (!isPlainObject(entries) || !Object.entries(entries).every(([uid, entry]) => /^(0|[1-9]\d{0,8})$/.test(uid)
        && isPlainObject(entry) && entry.uid === Number(uid) && typeof entry.content === 'string')) {
        throw new StoryStudioError(400, 'STORY_STUDIO_INVALID_REQUEST', 'The lorebook entries could not be read. Nothing was changed.');
    }
    if (!Object.keys(entries).length) return null;
    if (!directories.worlds) throw new StoryStudioError(500, 'STORY_STUDIO_FAILED', 'There is nowhere to keep this story\'s lorebook. Nothing was changed.');
    fs.mkdirSync(directories.worlds, { recursive: true });
    return addOwnLorebook(directories, metadata, { storyId: to, bytes: Buffer.from(JSON.stringify({ entries }, null, 4)), lease });
}

/**
 * Gives a duplicated story its own copy of the first story's lorebook and links it in the copy's metadata.
 * Returns a function that takes the new lorebook away again, or null when none was made.
 */
export function copyStoryLorebook(directories, metadata, { from, to, lease = null }) {
    const name = metadata?.world_info;
    if (typeof name !== 'string' || !isOwnLorebook(name, from)) return null;
    // With the file gone there is nothing to copy, and keeping the link would let both stories fill one new lorebook.
    delete metadata.world_info;
    const source = directories.worlds && bookFile(directories, name);
    if (!source || !fs.existsSync(source)) return null;
    const bytes = lease ? readAuthoringFileLocked(lease, source)?.bytes : fs.readFileSync(source);
    return bytes ? addOwnLorebook(directories, metadata, { storyId: to, bytes, lease }) : null;
}
