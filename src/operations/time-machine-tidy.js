import fs from 'node:fs';
import path from 'node:path';
import { setImmediate as yieldToServer } from 'node:timers/promises';
import { flushAuthoringPathLocked, readAuthoringFileLocked } from '../authoring-store.js';
import { getJob, isTerminal } from '../jobs/store.js';
import { roleplayLease, withRoleplayAccount } from '../roleplay-store.js';
import { ROLEPLAY_SETTINGS_MAX_BYTES } from '../settings-read-limit.js';
import { listApplicationRecovery } from './jobs.js';
import { listOperations } from './store.js';
import { TIME_MACHINE_MODULE } from './time-machine.js';
import { isPlainObject, normalizeRow } from '../../public/scripts/extensions/third-party/Neconyan-Time-Machine/src/core.js';

const HOUR = 60 * 60 * 1000;
/** A file younger than this is never deleted. */
export const TIDY_MINIMUM_AGE = 7 * 24 * HOUR;
/** An unlisted file younger than this may belong to an upload or sweep that has not saved its list yet. */
export const TIDY_BUSY_AGE = HOUR;
const BATCH_SIZE = 20;
const SNAPSHOT_FILE = /^cardtm_(?:character|lorebook|preset)_(?:[A-Za-z0-9_-]*_)?(\d{13})(?:[_-][A-Za-z0-9_-]+)?\.json$/;
const SNAPSHOT_NAMES = /cardtm_[A-Za-z0-9_-]+\.json/g;

class TidyRefused extends Error {}

/** A server capture writes its files before it lists them, and an interrupted one can still be finished. */
function captureUnfinished(base) {
    const recoverable = new Set(listApplicationRecovery(base).map(record => record.key));
    return listOperations(base, 'time-machine-capture').some(record => {
        if (['completed', 'refused'].includes(record.state)) return false;
        if (!record.jobId || recoverable.has(record.key)) return true;
        const job = getJob(base.directories, record.jobId);
        return Boolean(job) && !isTerminal(job);
    });
}

/** Unlike the capture, nothing here may fall back to an empty list: that would make every file look unused. */
function readReferences(lease, lastCommit) {
    const filename = path.join(roleplayLease(lease).scope.directories.root, 'settings.json');
    const file = readAuthoringFileLocked(lease, filename, ROLEPLAY_SETTINGS_MAX_BYTES);
    let settings = null;
    try {
        settings = file && JSON.parse(file.bytes.toString('utf8'));
    } catch { /* refused below */ }
    const module = isPlainObject(settings) && isPlainObject(settings.extension_settings) ? settings.extension_settings[TIME_MACHINE_MODULE] : null;
    if (!isPlainObject(module) || !Array.isArray(module.snapshots)) throw new TidyRefused('snapshot-list-unreadable');
    const newest = module.snapshots.reduce((latest, row) => Math.max(latest, normalizeRow(row)?.ts ?? 0), 0);
    if (!newest) throw new TidyRefused('snapshot-list-empty');
    if (!lastCommit || typeof lastCommit !== 'string' || module.lastCommit !== lastCommit) throw new TidyRefused('snapshot-list-changed');
    // Searching the whole file also keeps set-aside rows, attachments and rows this version cannot read.
    return { newest, names: new Set(JSON.stringify(settings).match(SNAPSHOT_NAMES)) };
}

/** Lists old snapshot files that the saved settings do not mention. */
function findLeftovers(lease, lastCommit, now) {
    const { names, newest } = readReferences(lease, lastCommit);
    const folder = roleplayLease(lease).scope.directories.files;
    const leftovers = [];
    if (!fs.existsSync(folder)) return leftovers;
    for (const name of fs.readdirSync(folder)) {
        const match = SNAPSHOT_FILE.exec(name);
        if (!match || names.has(name)) continue;
        const stat = fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false });
        if (!stat?.isFile()) continue;
        // ctime cannot be set back, so a file copied in with its old date still counts as new.
        const age = now - Math.max(stat.mtimeMs, stat.ctimeMs);
        if (age < TIDY_BUSY_AGE) throw new TidyRefused('snapshot-upload-recent');
        const taken = Number(match[1]);
        if (Math.min(age, now - taken) < TIDY_MINIMUM_AGE || taken > newest) continue;
        leftovers.push(name);
    }
    return leftovers;
}

/** Removes from `names` every file that a settings backup still mentions. */
async function keepFilesInBackups(folder, names) {
    let backups = [];
    try {
        backups = (await fs.promises.readdir(folder)).filter(name => name.startsWith('settings_') && name.endsWith('.json'));
    } catch (error) {
        if (error.code !== 'ENOENT') throw new TidyRefused('settings-backup-unreadable');
    }
    for (const backup of backups) {
        if (!names.size) return;
        let text;
        try {
            text = await fs.promises.readFile(path.join(folder, backup), 'utf8');
        } catch (error) {
            if (error.code === 'ENOENT') continue;
            throw new TidyRefused('settings-backup-unreadable');
        }
        for (const name of text.match(SNAPSHOT_NAMES) ?? []) names.delete(name);
    }
}

/**
 * Deletes Time Machine files left behind by interrupted sweeps.
 * Every batch repeats all the checks, because a page or another device can change the list in between.
 * @param {{owner: string, directories: object}} base Account
 * @param {{lastCommit?: string}} input The newest list the page knows
 * @param {{now?: () => number, batchSize?: number, betweenBatches?: () => unknown}} [options] Test hooks
 * @returns {Promise<{deleted: number, refused: string|null}>} Files deleted, and why it stopped early if it did
 */
export async function tidyTimeMachineFiles(base, { lastCommit } = {}, { now = Date.now, batchSize = BATCH_SIZE, betweenBatches = yieldToServer } = {}) {
    let deleted = 0;
    const withLeftovers = action => {
        if (captureUnfinished(base)) throw new TidyRefused('snapshot-capture-unfinished');
        return withRoleplayAccount(base, null, lease => action(findLeftovers(lease, lastCommit, now()), lease));
    };
    try {
        const removable = new Set(withLeftovers(names => names));
        await keepFilesInBackups(base.directories.backups, removable);
        while (removable.size) {
            withLeftovers((names, lease) => {
                const current = new Set(names);
                const batch = [...removable].slice(0, batchSize);
                let last = null;
                try {
                    for (const name of batch) {
                        removable.delete(name);
                        if (!current.has(name)) continue;
                        const filename = path.join(base.directories.files, name);
                        fs.rmSync(filename, { force: true });
                        last = filename;
                        deleted++;
                    }
                } finally {
                    if (last) flushAuthoringPathLocked(lease, last);
                }
            });
            if (removable.size) await betweenBatches();
        }
        return { deleted, refused: null };
    } catch (error) {
        if (error instanceof TidyRefused) return { deleted, refused: error.message };
        throw error;
    }
}
