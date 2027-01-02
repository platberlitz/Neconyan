import fs from 'node:fs';
import path from 'node:path';
import { setImmediate as yieldToServer } from 'node:timers/promises';
import { flushAuthoringPathLocked, readAuthoringFileLocked } from '../authoring-store.js';
import { getJob, isTerminal } from '../jobs/store.js';
import { roleplayLease, withRoleplayAccount } from '../roleplay-store.js';
import { ROLEPLAY_SETTINGS_MAX_BYTES } from '../settings-read-limit.js';
import { listApplicationRecovery } from './jobs.js';
import { listOperations } from './store.js';
import { SNAPSHOT_LIMIT, TIME_MACHINE_MODULE } from './time-machine.js';
import { hashOf, isPlainObject, normalizeRow, validateSnapshotPayload } from '../../public/scripts/extensions/third-party/Neconyan-Time-Machine/src/core.js';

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

/** An import puts its snapshot files in place long before the settings that list them, and can go on after a stop. */
function importUnfinished(base) {
    return listOperations(base, 'account-import').some(record => !['completed', 'refused'].includes(record.state));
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
    const rows = module.snapshots.map(normalizeRow).filter(Boolean);
    const newest = rows.reduce((latest, row) => Math.max(latest, row.ts), 0);
    if (!newest) throw new TidyRefused('snapshot-list-empty');
    if (!lastCommit || typeof lastCommit !== 'string' || module.lastCommit !== lastCommit) throw new TidyRefused('snapshot-list-changed');
    // Searching the whole file also keeps set-aside rows, attachments and rows this version cannot read.
    return { rows, newest, names: new Set(JSON.stringify(settings).match(SNAPSHOT_NAMES)) };
}

/** Changes whenever the file is written, replaced or touched. */
function fileMark(filename) {
    const stat = fs.lstatSync(filename, { throwIfNoEntry: false });
    return stat?.isFile() ? [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':') : null;
}

/** Lists old snapshot files that the saved settings do not mention. */
function findLeftovers(lease, lastCommit, now) {
    const { rows, names, newest } = readReferences(lease, lastCommit);
    const folder = roleplayLease(lease).scope.directories.files;
    const leftovers = [];
    if (!fs.existsSync(folder)) return { rows, leftovers };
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
    return { rows, leftovers };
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

/** Reads a snapshot and what it holds, or null when it cannot be read or fails its own check. */
async function readSnapshot(folder, name, row = null) {
    try {
        const filename = path.join(folder, name);
        const mark = fileMark(filename);
        if (!mark || fs.lstatSync(filename).size > SNAPSHOT_LIMIT) return null;
        const payload = JSON.parse(await fs.promises.readFile(filename, 'utf8'));
        await validateSnapshotPayload(row ?? { name, kind: payload.kind, target: payload.target, ts: payload.ts, hash: null }, payload);
        // Worked out from the content itself. The hash in the file can be missing, or made in the older way.
        const content = { ...payload };
        for (const key of ['format', 'kind', 'target', 'label', 'ts', 'hash']) delete content[key];
        const hash = await hashOf(content);
        return hash && mark === fileMark(filename) ? { mark, kind: payload.kind, target: payload.target, hash } : null;
    } catch {
        return null;
    }
}

/**
 * Finds the leftovers whose content a listed snapshot of the same thing also holds.
 * A file that no list mentions is not proof that it is unwanted: a damaged, emptied or replaced list loses its older
 * versions, and the app then saves a new, healthy list. Such a file can be the only copy, so without a twin it stays.
 */
async function findTwins(folder, leftovers, rows) {
    const twins = new Map();
    const listed = new Map();
    for (const name of leftovers) {
        const leftover = await readSnapshot(folder, name);
        if (!leftover) continue;
        for (const row of rows) {
            if (row.name === name || row.kind !== leftover.kind || row.target !== leftover.target) continue;
            if (!listed.has(row.name)) listed.set(row.name, await readSnapshot(folder, row.name, row));
            const twin = listed.get(row.name);
            if (twin?.hash !== leftover.hash) continue;
            twins.set(name, { ...leftover, twin: row.name, twinMark: twin.mark });
            break;
        }
    }
    return twins;
}

/**
 * Deletes Time Machine files left behind by interrupted sweeps, if a listed snapshot holds the same content.
 * Every batch repeats all the checks, because a page or another device can change the list in between.
 * @param {{owner: string, directories: object}} base Account
 * @param {{lastCommit?: string}} input The newest list the page knows
 * @param {{now?: () => number, batchSize?: number, betweenBatches?: () => unknown}} [options] Test hooks
 * @returns {Promise<{deleted: number, refused: string|null}>} Files deleted, and why it stopped early if it did
 */
export async function tidyTimeMachineFiles(base, { lastCommit } = {}, { now = Date.now, batchSize = BATCH_SIZE, betweenBatches = yieldToServer } = {}) {
    let deleted = 0;
    const folder = base.directories.files;
    const withLeftovers = action => {
        if (captureUnfinished(base)) throw new TidyRefused('snapshot-capture-unfinished');
        if (importUnfinished(base)) throw new TidyRefused('account-import-unfinished');
        return withRoleplayAccount(base, null, lease => action(findLeftovers(lease, lastCommit, now()), lease));
    };
    try {
        const { rows, leftovers } = withLeftovers(found => found);
        const candidates = new Set(leftovers);
        await keepFilesInBackups(base.directories.backups, candidates);
        // Reading and comparing happens outside the account lock. The marks show below that nothing changed since.
        const removable = await findTwins(folder, candidates, rows);
        while (removable.size) {
            withLeftovers(({ rows, leftovers }, lease) => {
                const current = new Set(leftovers);
                const listed = new Map(rows.map(row => [row.name, row]));
                let last = null;
                try {
                    for (const [name, { mark, twin, twinMark, kind, target }] of [...removable].slice(0, batchSize)) {
                        removable.delete(name);
                        const filename = path.join(folder, name);
                        const row = listed.get(twin);
                        if (!current.has(name) || row?.kind !== kind || row.target !== target) continue;
                        if (fileMark(filename) !== mark || fileMark(path.join(folder, twin)) !== twinMark) continue;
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
