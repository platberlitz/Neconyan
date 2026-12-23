import fs from 'node:fs';
import path from 'node:path';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { deleteAuthoringFileLocked, readAuthoringFileLocked, writeAuthoringFileLocked } from '../authoring-store.js';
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

/**
 * Gives a duplicated story its own copy of the first story's lorebook and links it in the copy's metadata.
 * Returns a function that takes the new lorebook away again, or null when none was made.
 */
export function copyStoryLorebook(directories, metadata, { from, to, lease = null }) {
    const name = metadata?.world_info;
    if (typeof name !== 'string' || !isOwnLorebook(name, from)) return null;
    // With the file gone there is nothing to copy, and keeping the link would let both stories fill one new lorebook.
    delete metadata.world_info;
    const fileOf = book => path.join(directories.worlds, `${book}.json`);
    const source = directories.worlds && fileOf(name);
    if (!source || !fs.existsSync(source)) return null;
    const bytes = lease ? readAuthoringFileLocked(lease, source)?.bytes : fs.readFileSync(source);
    if (!bytes) return null;

    let copy = `Chat Book ${to}`;
    for (let number = 2; fs.lstatSync(fileOf(copy), { throwIfNoEntry: false }); number++) copy = `Chat Book ${to} ${number}`;
    const target = fileOf(copy);
    if (lease) writeAuthoringFileLocked(lease, target, bytes);
    else writeFileAtomicSync(target, bytes);
    metadata.world_info = copy;
    return () => {
        if (lease) deleteAuthoringFileLocked(lease, target);
        else fs.rmSync(target, { force: true });
    };
}
