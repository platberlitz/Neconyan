import fs from 'node:fs';
import path from 'node:path';

import { withChatFileLocks } from '../chat-file-lock.js';
import { dayKey } from '../mewmory/spend.js';
import { readJson, writeJson } from '../mewmory/store.js';

/** This month and the twelve before it, so a whole year can be compared. */
export const USAGE_MONTHS = 13;
const MONTH_FILE = /^\d{4}-\d{2}\.json$/;
const NAME_LENGTH = 200;
const TOTALS = ['replies', 'counted', 'input', 'output', 'cached', 'reasoning', 'costed', 'cost', 'timed', 'time', 'waited', 'wait'];

const usageFolder = directories => path.join(directories.root, 'usage');

function amount(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function name(value) {
    return typeof value === 'string' ? value.trim().slice(0, NAME_LENGTH) : '';
}

function monthFiles(directories) {
    try {
        return fs.readdirSync(usageFolder(directories)).filter(file => MONTH_FILE.test(file)).sort();
    } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
    }
}

function readMonth(filename) {
    const saved = readJson(filename, null);
    return saved?.days && typeof saved.days === 'object' && !Array.isArray(saved.days) ? saved : { days: {} };
}

/**
 * Adds one reply to the day's totals. Only names and numbers are kept, never any text from the chat.
 * A failure is logged and goes no further, so counting can never cost anyone a reply.
 * @param {{ root: string }} directories
 * @param {object} reply
 * @param {Date} [now]
 */
export async function recordReply(directories, reply, now = new Date()) {
    try {
        const day = dayKey(now);
        const filename = path.join(usageFolder(directories), `${day.slice(0, 7)}.json`);
        await withChatFileLocks([filename], () => {
            const saved = readMonth(filename);
            const entries = Array.isArray(saved.days[day]) ? saved.days[day] : [];
            const names = { feature: name(reply.feature) || 'other', provider: name(reply.provider), model: name(reply.model), preset: name(reply.preset) };
            let entry = entries.find(item => Object.entries(names).every(([key, value]) => item?.[key] === value));
            if (!entry) {
                entry = names;
                entries.push(entry);
            }
            const usage = reply.usage;
            const counted = Boolean(usage) && (usage.input !== null || usage.output !== null);
            const added = {
                replies: 1,
                counted: counted ? 1 : 0,
                input: usage?.input,
                output: usage?.output,
                cached: usage?.cached,
                reasoning: usage?.reasoning,
                costed: typeof usage?.cost === 'number' ? 1 : 0,
                cost: usage?.cost,
                timed: reply.time > 0 ? 1 : 0,
                time: reply.time,
                waited: reply.wait > 0 ? 1 : 0,
                wait: reply.wait,
            };
            for (const key of TOTALS) entry[key] = amount(entry[key]) + amount(added[key]);
            saved.days[day] = entries;
            writeJson(filename, saved);
        });
        for (const file of monthFiles(directories).slice(0, -USAGE_MONTHS)) {
            fs.rmSync(path.join(usageFolder(directories), file), { force: true });
        }
    } catch (error) {
        console.warn('Could not record usage for a reply:', error.message);
    }
}

/**
 * Every saved day, oldest first, one row for each feature, provider, model and preset.
 * @returns {{ rows: object[], damaged: boolean }}
 */
export function readUsage(directories) {
    const rows = [];
    let damaged = false;
    for (const file of monthFiles(directories)) {
        let days;
        try {
            days = readMonth(path.join(usageFolder(directories), file)).days;
        } catch (error) {
            console.warn(`Could not read usage for ${file.slice(0, 7)}:`, error.message);
            damaged = true;
            continue;
        }
        for (const day of Object.keys(days).sort()) {
            if (!Array.isArray(days[day])) continue;
            for (const entry of days[day]) {
                rows.push({
                    day,
                    feature: name(entry?.feature) || 'other',
                    provider: name(entry?.provider),
                    model: name(entry?.model),
                    preset: name(entry?.preset),
                    ...Object.fromEntries(TOTALS.map(key => [key, amount(entry?.[key])])),
                });
            }
        }
    }
    return { rows, damaged };
}

/** Deletes every saved total. */
export async function clearUsage(directories) {
    const files = monthFiles(directories).map(file => path.join(usageFolder(directories), file));
    if (!files.length) return;
    await withChatFileLocks(files, () => {
        for (const file of files) fs.rmSync(file, { force: true });
    });
}
