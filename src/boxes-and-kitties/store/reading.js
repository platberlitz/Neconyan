// The reading record of a kamige (bk.read/1): what this account has read of it,
// over every run and telling. It lies outside the runs, so it outlives them.

import fs from 'node:fs';
import path from 'node:path';

import { canonicalJson } from '../rules/canonical.js';
import { joinReading, readingOf } from '../rules/reading.js';
import { readCampaignMeta, readWorld } from './campaign-store.js';
import { readLog } from './events.js';
import { readJson, writeJsonAtomic } from './files.js';
import { archiveDir, readRecordPath } from './paths.js';
import { reduce } from './reducer.js';
import { readRegister } from './register.js';
import { READ_SCHEMA } from './schemas.js';
import { eventsPath } from './state.js';

/** Which kamige a run tells, over all its tellings. */
export const kamigeKeyOf = campaign => campaign?.frozen?.scenario?.id ?? null;

export function readReading(root, key) {
    return key ? readJson(readRecordPath(root, key), READ_SCHEMA, { optional: true })?.scenes ?? {} : {};
}

/** Adds what was read in the run in `dir` to the record. Throws when it cannot be written. */
export function addReading(root, id, dir) {
    const campaign = readCampaignMeta(dir);
    const key = kamigeKeyOf(campaign);
    const world = readWorld(dir);
    if (!key || !world?.sealed?.kamige) return false;
    const older = readReading(root, key);
    const scenes = joinReading(older, readingOf(readLog(eventsPath(dir), id).events, world, reduce));
    if (canonicalJson(scenes) === canonicalJson(older)) return false;
    const file = readRecordPath(root, key);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonAtomic(file, { schema: READ_SCHEMA, key, scenes });
    return true;
}

/**
 * The finished tellings of a kamige, by their families. Any ending counts, giving up
 * included; two endings reached from saves of one telling are still one telling.
 */
export function endedTellings(root, key) {
    const families = Object.entries(readRegister(root)?.campaigns ?? {})
        .filter(([, row]) => row.kind === 'kamige' && row.status === 'archived' && !row.removedFromDevice && row.ending && row.closure !== 'continued-from-save')
        .filter(([id]) => kamigeKeyOf(readCampaignMeta(archiveDir(root, id))) === key)
        .map(([id, row]) => row.familyId ?? id);
    return [...new Set(families)];
}
