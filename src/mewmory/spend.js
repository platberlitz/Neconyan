import path from 'node:path';
import { withChatFileLocks } from '../chat-file-lock.js';
import { readJson, writeJson } from './store.js';

/** Days kept in the account-wide usage record; older days are dropped on the next write. */
export const SPEND_DAYS = 31;

function usagePath(directories) {
    return path.join(directories.root, 'mewmory', 'usage.json');
}

export function dayKey(now = new Date()) {
    now = new Date(now);
    const pad = value => String(value).padStart(2, '0');
    return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
}

function count(value) {
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function readUsage(directories) {
    const usage = readJson(usagePath(directories), null);
    return usage && typeof usage === 'object' && usage.days && typeof usage.days === 'object' ? usage : { days: {} };
}

/** Adds one model call to today's total for the whole account. Cached replies cost nothing and are skipped. */
export function recordSpend(directories, usage, now = new Date()) {
    if (!usage || usage.cached || !directories?.root) return;
    const input = count(usage.input);
    const output = count(usage.output);
    try {
        const filename = usagePath(directories);
        withChatFileLocks([filename], () => {
            const saved = readUsage(directories);
            const key = dayKey(now);
            const day = saved.days[key] || { requests: 0, input: 0, output: 0 };
            const role = typeof usage.role === 'string' && usage.role ? usage.role : 'other';
            const roles = day.roles && typeof day.roles === 'object' ? day.roles : {};
            const share = roles[role] || {};
            saved.days[key] = {
                requests: count(day.requests) + 1, input: count(day.input) + input, output: count(day.output) + output,
                // Split by job so the settings can show which kind of call uses the most.
                roles: { ...roles, [role]: { requests: count(share.requests) + 1, input: count(share.input) + input, output: count(share.output) + output } },
            };
            const keep = Object.keys(saved.days).sort().slice(-SPEND_DAYS);
            saved.days = Object.fromEntries(keep.map(name => [name, saved.days[name]]));
            writeJson(filename, saved);
        });
    } catch (error) {
        // The model call already happened; a usage record problem must not throw its result away.
        console.warn('Mewmory could not record today\'s model use:', error.message);
    }
}

export function spendToday(directories, now = new Date()) {
    let day = null;
    if (directories?.root) try {
        day = readUsage(directories).days[dayKey(now)];
    } catch {
        day = null;
    }
    const roles = day?.roles && typeof day.roles === 'object' ? day.roles : {};
    return {
        requests: count(day?.requests), input: count(day?.input), output: count(day?.output),
        roles: Object.fromEntries(Object.entries(roles).map(([role, share]) => [role,
            { requests: count(share?.requests), input: count(share?.input), output: count(share?.output) }])),
    };
}

/** Today's use against the daily limit. A limit of 0 means no limit. */
export function spendStatus(directories, config, now = new Date()) {
    const today = spendToday(directories, now);
    const limit = count(config?.dailyTokenLimit);
    const used = today.input + today.output;
    return { day: dayKey(now), ...today, used, limit, reached: limit > 0 && used >= limit };
}

export function overDailyLimit(directories, config, now = new Date()) {
    return spendStatus(directories, config, now).reached;
}
