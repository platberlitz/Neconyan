import { setImmediate as pause } from 'node:timers/promises';
import { beginServerWork } from '../android-wake.js';
import { isTerminal, selectJobs } from '../jobs/store.js';
import { roleplayAccountBase, withRoleplayAccount } from '../roleplay-store.js';
import { litterboxEnabled } from './store.js';
import { markLitterboxLocked, purgeDueItemLocked } from './timer.js';

/** Work that reads or replaces the whole account. The Litterbox waits for the next round. */
const ACCOUNT_JOBS = new Set([
    'operations.account-backup', 'operations.account-import', 'operations.account-reset',
    'operations.maintenance-report', 'operations.maintenance-delete',
]);

const accountBusy = directories => selectJobs(directories, job => ACCOUNT_JOBS.has(job.type) && !isTerminal(job)).length > 0;

async function sweepAccount(directories, { now, limit, budgetMs, recover, kinds, context }) {
    const base = roleplayAccountBase(directories);
    if (!base) return { skipped: 'no-account' };
    if (accountBusy(directories)) return { skipped: 'busy' };
    const started = performance.now();
    const { due } = withRoleplayAccount(base, null, lease => {
        recover(lease, directories);
        return markLitterboxLocked(lease, { now: now() });
    });
    let purged = 0;
    let failed = 0;
    for (const id of due.slice(0, limit)) {
        // Other requests get their turn between two items.
        await pause();
        if (performance.now() - started > budgetMs || accountBusy(directories)) break;
        try {
            if (withRoleplayAccount(base, null, lease => purgeDueItemLocked(lease, id, { now: now(), kinds, context }))) purged++;
        } catch (error) {
            if (error?.code === 'ELOCKED') throw error;
            failed++;
            console.warn(`Litterbox: item ${id} could not be deleted yet.`, error);
        }
    }
    return { purged, failed, left: due.length - purged };
}

/** One round over every account. A problem in one account never stops the others. */
export async function sweepLitterbox({ owners, directoriesFor, recover, kinds, context, now = Date.now, limit = 20, budgetMs = 5000 }) {
    const report = {};
    if (!litterboxEnabled()) return report;
    for (const owner of await owners()) {
        try {
            report[owner] = await sweepAccount(directoriesFor(owner), { now, limit, budgetMs, recover, kinds, context });
        } catch (error) {
            report[owner] = { skipped: error?.code === 'ELOCKED' ? 'locked' : 'failed' };
            if (error?.code !== 'ELOCKED') console.warn(`Litterbox: the round for ${owner} failed.`, error);
        }
    }
    return report;
}

/** Looks for items whose time is up, shortly after start and then every hour. Returns a stop function. */
export function startLitterboxSweeper({ firstDelayMs = 60_000, intervalMs = 60 * 60 * 1000, ...options }) {
    let timer = null;
    let stopped = false;
    const plan = delay => {
        if (stopped) return;
        timer = setTimeout(async () => {
            const endWork = beginServerWork();
            try {
                await sweepLitterbox(options);
            } catch (error) {
                console.warn('Litterbox: the hourly round failed.', error);
            } finally {
                endWork();
                plan(intervalMs);
            }
        }, delay);
        timer.unref?.();
    };
    plan(firstDelayMs);
    return () => {
        stopped = true;
        clearTimeout(timer);
    };
}
