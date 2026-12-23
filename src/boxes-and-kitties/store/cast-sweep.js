// Cast lists nothing uses any more. Setup keeps the cast it picked in the open
// tab only, so a list made there stays on disk when the player leaves Setup
// without beginning, and a deleted build leaves its own list behind. A list is
// removed only when it has not changed for CAST_SELECTION_GRACE_MS and no
// build (any saved version included), setup or campaign names its id. A file
// that cannot be read stops the sweep, so nothing is removed on a guess.

import fs from 'node:fs';
import path from 'node:path';

import { listDirectories } from './files.js';
import { archiveRoot, buildsDir, campaignsDir, castSelectionsDir } from './paths.js';

// Setup holds its list only in the browser, so the server cannot tell a tab
// left open for days from one that was closed: a week covers the open tab.
export const CAST_SELECTION_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
// Builds keep their lists for good and can keep 20 versions each, so lists
// already found in use are looked for again at most this often.
export const CAST_SWEEP_EVERY_MS = 15 * 60 * 1000;

const SELECTION_FILE = /^([a-z2-7]{20})\.json$/;
const lastLook = new Map();

function readNames(dir) {
    try {
        return fs.readdirSync(dir);
    } catch (error) {
        if (error?.code === 'ENOENT') return [];
        throw error;
    }
}

/** Lists older than the grace period, by id. */
function oldSelections(root, now, graceMs) {
    const dir = castSelectionsDir(root);
    const old = new Map();
    for (const name of readNames(dir)) {
        const match = SELECTION_FILE.exec(name);
        if (!match) continue;
        const file = path.join(dir, name);
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        if (stat?.isFile() && now - stat.mtimeMs >= graceMs) old.set(match[1], file);
    }
    return old;
}

/** Every file that can name a cast list: builds and their versions, setups, campaigns live and archived. */
function referenceFiles(root) {
    const files = [];
    const builds = buildsDir(root);
    for (const name of listDirectories(builds)) {
        files.push(path.join(builds, name, 'build.json'));
        const versions = path.join(builds, name, 'versions');
        for (const file of readNames(versions)) if (file.endsWith('.json')) files.push(path.join(versions, file));
    }
    const drafts = path.join(root, 'drafts');
    for (const name of listDirectories(drafts)) files.push(path.join(drafts, name, 'draft.json'));
    for (const parent of [campaignsDir(root), archiveRoot(root)]) {
        for (const name of listDirectories(parent)) {
            files.push(path.join(parent, name, 'campaign.json'), path.join(parent, name, 'cast.json'));
        }
    }
    return files;
}

function readText(file) {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch (error) {
        if (error?.code === 'ENOENT') return '';
        throw error;
    }
}

function sweep(root, candidates) {
    const unused = new Map(candidates);
    for (const file of referenceFiles(root)) {
        const text = readText(file);
        if (!text) continue;
        for (const id of unused.keys()) if (text.includes(id)) unused.delete(id);
        if (!unused.size) break;
    }
    for (const file of unused.values()) fs.rmSync(file, { force: true });
    return { removed: [...unused.keys()], kept: [...candidates.keys()].filter(id => !unused.has(id)) };
}

/**
 * Removes the cast lists no build, setup or campaign names. The whole look is
 * synchronous, so no other change on this server can land between the check
 * and the removal; callers still run it under the setups lock.
 * @param {string} root feature root
 * @param {{now?: number, graceMs?: number}} [options]
 * @returns {{removed: string[], kept: string[]}}
 */
export function sweepUnusedCastSelections(root, { now = Date.now(), graceMs = CAST_SELECTION_GRACE_MS } = {}) {
    const candidates = oldSelections(root, now, graceMs);
    return candidates.size ? sweep(root, candidates) : { removed: [], kept: [] };
}

/**
 * The sweep as the service runs it: it skips the full look while every old
 * list was found in use by a look in the last CAST_SWEEP_EVERY_MS, and never
 * fails the request it rides on.
 * @returns {{removed: string[], kept: string[]} | null} null when skipped or stopped
 */
export function tidyCastSelections(root, { now = Date.now() } = {}) {
    try {
        const candidates = oldSelections(root, now, CAST_SELECTION_GRACE_MS);
        if (!candidates.size) return { removed: [], kept: [] };
        const last = lastLook.get(root);
        if (last && now - last.at < CAST_SWEEP_EVERY_MS && [...candidates.keys()].every(id => last.kept.has(id))) return null;
        const result = sweep(root, candidates);
        lastLook.set(root, { at: now, kept: new Set(result.kept) });
        return result;
    } catch {
        return null;
    }
}
