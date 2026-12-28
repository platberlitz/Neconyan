// What the tellings of a kamige leave behind (bk.carry/1): the endings, stories, facts and
// special moments found, over every run. It lies outside the runs, so it outlives them.

import fs from 'node:fs';
import path from 'node:path';

import { drawnSince, momentsSince } from '../art/moments.js';
import { readAssetManifest } from '../art/store.js';
import { joinTellings, leavings } from '../rules/loops.js';
import { readCampaignAsset, readCampaignMeta, readWorld } from './campaign-store.js';
import { crashPoint } from './crash-points.js';
import { exists, listDirectories, readJson, removePath, writeFileAtomic, writeJsonAtomic } from './files.js';
import { StoreError, albumDir, archiveDir, campaignDir, carryPath, kamigeRecordsDir, newId, readRecordPath } from './paths.js';
import { kamigeKeyOf } from './reading.js';
import { readRegister } from './register.js';
import { familyIdOf } from './saves.js';
import { CARRY_SCHEMA } from './schemas.js';
import { loadState } from './state.js';

const ALBUM_DAMAGED = 'Couldn\'t open the Album. Nothing in it has been lost. Try again.';

const isPlain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isWhole = ({ runs, pictures, forgotten }) => isPlain(runs) && isPlain(pictures)
    && Object.values(runs).every(run => isPlain(run) && typeof run.family === 'string' && typeof run.ending === 'string' && Array.isArray(run.facts))
    && Object.values(pictures).every(isPlain)
    && Array.isArray(forgotten?.runs) && Array.isArray(forgotten.pictures);

const PICTURE_FILE = /^[A-Za-z0-9_-]{1,120}\.webp$/;

/** What one game says, or null when it cannot be read: it may not take the others with it. */
export function attempt(work) {
    try {
        return work();
    } catch {
        return null;
    }
}

function readCarry(root, key) {
    const blank = { schema: CARRY_SCHEMA, key, title: null, total: 0, runs: {}, pictures: {}, forgotten: { runs: [], pictures: [] } };
    try {
        const saved = readJson(carryPath(root, key), CARRY_SCHEMA, { optional: true });
        if (!saved) return blank;
        if (isWhole(saved)) return saved;
    } catch {
        // Told apart below: a file that cannot be read is not an empty one.
    }
    return { ...blank, damaged: true };
}

/** A damaged record is left as it lies: nothing found since is written over it. */
function writeCarry(root, carry) {
    if (carry.damaged) return;
    const file = carryPath(root, carry.key);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonAtomic(file, carry);
}

/** Copies the special moments of the run in `dir` that the record lacks. True when there was one. */
function keepPictures(root, carry, dir, family, since) {
    let kept = false;
    for (const item of Object.values(readAssetManifest(dir).items)) {
        if (!drawnSince(item, since)) continue;
        const name = `${family}-${item.moment.key}`;
        if (carry.pictures[name] || carry.forgotten.pictures.includes(name)) continue;
        const bytes = readCampaignAsset(dir, `${item.id}.webp`);
        if (!bytes) continue;
        fs.mkdirSync(albumDir(root, carry.key), { recursive: true });
        writeFileAtomic(path.join(albumDir(root, carry.key), `${name}.webp`), bytes);
        carry.pictures[name] = { label: item.label ?? '', at: item.createdAt ?? null };
        kept = true;
    }
    return kept;
}

/** Keeps the special moments of a game still being played, as soon as they are drawn. */
export function keepMoments(root, id) {
    const dir = campaignDir(root, id);
    const campaign = readCampaignMeta(dir);
    const key = kamigeKeyOf(campaign);
    if (!key || !readWorld(dir)?.sealed?.kamige) return;
    const carry = readCarry(root, key);
    if (carry.damaged) return;
    if (keepPictures(root, carry, dir, familyIdOf(campaign), momentsSince(campaign))) {
        carry.title ??= campaign.title ?? null;
        writeCarry(root, carry);
    }
}

/** Notes the story pictures a telling has reached. Only their ids are kept: the pack holds the drawings. */
function noteStoryPictures(carry, family, cgs, at) {
    let kept = false;
    for (const cg of cgs) {
        const name = `${family}-${cg.id}`;
        if (carry.pictures[name] || carry.forgotten.pictures.includes(name)) continue;
        carry.pictures[name] = { label: cg.caption, at, cg: cg.assetId ?? cg.id, ...(cg.assetId ? { moment: cg.id } : {}) };
        kept = true;
    }
    return kept;
}

/** Keeps the story pictures of a game still being played, as soon as it reaches them. */
export function keepStoryMoments(root, id, cgs) {
    if (!cgs.length) return;
    const campaign = readCampaignMeta(campaignDir(root, id));
    const key = kamigeKeyOf(campaign);
    if (!key) return;
    const carry = readCarry(root, key);
    if (carry.damaged || !noteStoryPictures(carry, familyIdOf(campaign), cgs, new Date().toISOString())) return;
    carry.title ??= campaign.title ?? null;
    writeCarry(root, carry);
}

/**
 * The same for ended games, also when their pack arrived after the ending. `packOf` names the
 * pack a kamige has now, or null. A game is read once for each pack, whether it had pictures or not.
 */
export function keepEndedStoryMoments(root, cgsOf, packOf) {
    for (const carry of syncCarry(root).values()) {
        const pack = carry.damaged ? null : packOf(carry.key);
        if (!pack) continue;
        let changed = false;
        for (const [id, run] of Object.entries(carry.runs)) {
            const dir = archiveDir(root, id);
            if (run.storyPictures === pack || !exists(dir)) continue;
            const cgs = attempt(() => cgsOf(readCampaignMeta(dir), loadState(dir, id, { repair: false }).state));
            if (!cgs) continue;
            noteStoryPictures(carry, run.family, cgs, run.endedAt ?? null);
            run.storyPictures = pack;
            changed = true;
        }
        if (changed) writeCarry(root, carry);
    }
}

/** Finishes a Forget that was stopped half-way. */
function finishForget(root, carry) {
    if (!carry.clearing) return;
    removePath(readRecordPath(root, carry.key));
    removePath(albumDir(root, carry.key));
    crashPoint('forget:after-clear');
    delete carry.clearing;
    writeCarry(root, carry);
}

/** Ended games on this device, oldest first. A game left by loading a save has not ended. */
function endedRuns(root) {
    return Object.entries(readRegister(root)?.campaigns ?? {})
        .filter(([, row]) => row.kind === 'kamige' && row.status === 'archived' && !row.removedFromDevice && row.ending && row.closure !== 'continued-from-save')
        .sort(([a, one], [b, two]) => String(one.endedAt ?? '').localeCompare(String(two.endedAt ?? '')) || a.localeCompare(b));
}

/**
 * Brings the records up to date with the ended games on this device and returns them by
 * kamige. It works from the sealed games, so an ending is never lost to a restart.
 */
export function syncCarry(root) {
    const carries = new Map();
    const open = key => {
        if (!carries.has(key)) {
            const carry = readCarry(root, key);
            finishForget(root, carry);
            carries.set(key, carry);
        }
        return carries.get(key);
    };
    for (const key of listDirectories(kamigeRecordsDir(root))) if (attempt(() => exists(carryPath(root, key)))) open(key);
    const known = new Set([...carries.values()].flatMap(carry => [...Object.keys(carry.runs), ...carry.forgotten.runs]));
    for (const [id, row] of endedRuns(root)) {
        if (known.has(id)) continue;
        const dir = archiveDir(root, id);
        const campaign = attempt(() => readCampaignMeta(dir));
        const key = kamigeKeyOf(campaign);
        if (!key) continue;
        const carry = open(key);
        if (carry.damaged) {
            carry.title = campaign.title ?? carry.title;
            continue;
        }
        const world = attempt(() => readWorld(dir));
        const state = attempt(() => loadState(dir, id, { repair: false }).state);
        if (!state?.ending || !world?.sealed?.kamige) continue;
        const family = row.familyId ?? id;
        carry.runs[id] = { family, ...leavings(state, world), endedAt: row.endedAt ?? null };
        carry.title = campaign.title ?? carry.title;
        carry.total = world.sealed.endings.length;
        keepPictures(root, carry, dir, family, momentsSince(campaign));
        writeCarry(root, carry);
    }
    return carries;
}

/** The ended runs of a record, oldest first. */
export const runsOf = carry => Object.entries(carry?.runs ?? {})
    .map(([id, run]) => ({ id, ...run }))
    .sort((a, b) => String(a.endedAt ?? '').localeCompare(String(b.endedAt ?? '')) || a.id.localeCompare(b.id));

/** What the next telling of this kamige starts with, or null. */
export function carriedInto(root, key, world) {
    if (!key || !world?.sealed?.kamige || world.sealed.kamige.systems?.loops === false) return null;
    return joinTellings(runsOf(syncCarry(root).get(key)));
}

/** A new telling has begun: whatever the ended ones opened is open now. */
export function markTold(root, key) {
    const carry = readCarry(root, key);
    const waiting = Object.values(carry.runs).filter(run => !run.told);
    if (!waiting.length) return;
    for (const run of waiting) run.told = true;
    writeCarry(root, carry);
}

/** Whether there is anything to forget: an ending, a picture or a line read. */
export const canForget = (root, key, carry) => !carry?.damaged
    && (Boolean(carry && (Object.keys(carry.runs).length || Object.keys(carry.pictures).length)) || exists(readRecordPath(root, key)));

/** Empties the Album, what carries over and the reading record. Games and saves stay. */
export function forgetTellings(root, key) {
    const ending = Object.entries(readRegister(root)?.campaigns ?? {})
        .some(([id, row]) => row.kind === 'kamige' && row.status === 'ending' && kamigeKeyOf(attempt(() => readCampaignMeta(campaignDir(root, id)))) === key);
    if (ending) throw new StoreError(409, 'still_ending', 'This kamige is still writing its ending. Wait for it to finish, then try again.');
    const carry = syncCarry(root).get(key) ?? readCarry(root, key);
    if (carry.damaged) throw new StoreError(409, 'album_damaged', ALBUM_DAMAGED);
    if (!canForget(root, key, carry)) {
        throw new StoreError(409, 'nothing_to_forget', 'There\'s nothing left to forget. Reload the Album to see it as it is now.');
    }
    const emptied = {
        ...carry,
        runs: {},
        pictures: {},
        forgotten: {
            runs: [...carry.forgotten.runs, ...Object.keys(carry.runs)],
            pictures: [...carry.forgotten.pictures, ...Object.keys(carry.pictures)],
        },
        clearing: true,
    };
    writeCarry(root, emptied);
    crashPoint('forget:after-write');
    finishForget(root, emptied);
}

/**
 * Starts a damaged record anew from the finished games still here. The damaged file is copied
 * aside first and then replaced in one step, so a stop in between never leaves none; the games
 * themselves are read again whenever the record is opened.
 */
export function rebuildCarry(root, key) {
    const { damaged, ...blank } = readCarry(root, key);
    if (!damaged) return;
    const file = carryPath(root, key);
    fs.copyFileSync(file, path.join(path.dirname(file), `carry.damaged-${newId()}.json`));
    crashPoint('rebuild:after-aside');
    writeCarry(root, blank);
    crashPoint('rebuild:after-write');
    syncCarry(root);
}

/** The story picture an Album entry points to, or null for a drawn moment. */
export function albumStoryPicture(root, key, name) {
    const pictures = readCarry(root, key).pictures;
    return Object.hasOwn(pictures, name) ? pictures[name].cg ?? null : null;
}

/** One picture of the Album, or null when it is gone. */
export function readAlbumPicture(root, key, name) {
    if (!PICTURE_FILE.test(`${name}.webp`)) return null;
    try {
        return fs.readFileSync(path.join(albumDir(root, key), `${name}.webp`));
    } catch (error) {
        if (error?.code === 'ENOENT') return null;
        throw error;
    }
}

export const hasAlbumPicture = (root, key, name) => exists(path.join(albumDir(root, key), `${name}.webp`));
