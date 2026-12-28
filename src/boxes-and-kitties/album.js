// What the Album and the Hall of Records show of the tellings that ended. The browser gets
// what was found and how many endings there are, never the name of one that was not found.

import { uprightUrlFor } from './art/manifest.js';
import { storyCgAlt, storyIds } from './art/story-art.js';
import { joinTellings, opensMore } from './rules/loops.js';
import { attempt, canForget, hasAlbumPicture, runsOf, syncCarry } from './store/carry.js';
import { exists } from './store/files.js';
import { archiveDir } from './store/paths.js';
import { kamigeKeyOf } from './store/reading.js';
import { readCampaignMeta } from './store/campaign-store.js';

/** The title of an ending found, or null when the kamige no longer has it. */
const titleOf = (run, world) => (run.own && world ? world.sealed.endings.find(ending => ending.id === run.ending)?.title ?? null : run.title);

/** Whether this run opened something that no telling has begun with yet. */
function opensNext(runs, run, world) {
    if (run.told || !world || world.sealed.kamige.systems?.loops === false) return false;
    const before = runs.slice(0, runs.findIndex(entry => entry.id === run.id));
    return opensMore(world, joinTellings(before), joinTellings([...before, run]));
}

/**
 * One entry for each ending, leading to the newest game that found it, and to each older
 * telling that did. A telling is numbered by when it first ended; a deleted one keeps its number.
 */
function foundOf(root, runs, own, world) {
    const tellings = [...new Set(runs.map(run => run.family))];
    const found = new Map();
    for (const run of runs.filter(entry => entry.own === own)) {
        const { opens = false, games = new Map() } = found.get(run.ending) ?? {};
        if (exists(archiveDir(root, run.id))) {
            games.delete(run.family);
            games.set(run.family, run.id);
        }
        found.set(run.ending, { title: titleOf(run, world), opens: opens || opensNext(runs, run, world), games });
    }
    return [...found.values()].map(({ title, opens, games }) => {
        const [newest, ...older] = [...games].reverse();
        return {
            title,
            opens,
            archiveId: newest?.[1] ?? null,
            ...(older.length ? { older: older.map(([family, archiveId]) => ({ telling: tellings.indexOf(family) + 1, archiveId })) } : {}),
        };
    });
}

/** An older app filed a moment again for the telling begun after it: the same moment, drawn at the same time. */
function isOriginal([name, { label, at, cg, moment }], index, all) {
    if (cg) return all.findIndex(([, picture]) => (picture.moment ?? picture.cg) === (moment ?? cg)) === index;
    const keyOf = id => id.slice(id.indexOf('-') + 1);
    return !at || all.findIndex(([other, picture]) => picture.at === at && picture.label === label && keyOf(other) === keyOf(name)) === index;
}

/** Every kamige with what was found in it: the ones on offer, then those that are gone but not forgotten. */
export function albumEntries(root, cards, worldOf, storyInstalled = () => false) {
    const carries = syncCarry(root);
    const gone = [...carries.keys()].filter(key => !cards.some(card => card.id === key));
    return [...cards.map(card => ({ id: card.id, title: card.title })), ...gone.map(key => ({ id: key, title: carries.get(key).title, gone: true }))].map(({ id, title, gone: isGone = false }) => {
        const carry = carries.get(id);
        const world = worldOf(id);
        const runs = runsOf(carry);
        const stories = new Map(runs.filter(run => run.own && run.story).map(run => [run.route, run.story]));
        const kept = Object.entries(carry?.pictures ?? {});
        // Without its download a story shows no picture and no count of them, only that there is one to get.
        const missing = storyIds().includes(id) && !storyInstalled(id);
        const pictures = kept.filter(isOriginal).filter(([, { cg }]) => !(cg && missing)).map(([name, { label, cg }]) => {
            const url = `/api/boxes-and-kitties/kamige/${id}/album/${name}`;
            if (!cg) return { label, url: hasAlbumPicture(root, id, name) ? url : null };
            const shown = storyInstalled(id);
            const upright = shown && uprightUrlFor(cg);
            return { label, alt: storyCgAlt(id, cg) ?? label, url: shown ? url : null, ...(upright ? { uprightUrl: `${url}?variant=phone-portrait` } : {}) };
        });
        const entry = {
            id,
            title,
            total: world ? world.sealed.endings.length : carry?.total ?? 0,
            endings: foundOf(root, runs, true, world),
            early: foundOf(root, runs, false, world),
            stories: [...stories.values()],
            pictures,
            loops: world?.sealed.kamige.systems?.loops !== false,
            canForget: canForget(root, id, carry),
            ...(missing && (runs.length || kept.length) ? { download: true } : {}),
            ...(carry?.damaged ? { damaged: true } : {}),
        };
        return isGone && !runs.length && !kept.length && !entry.damaged ? null : entry;
    }).filter(Boolean);
}

/** What the ending page says of its own ending: found before or not, and whether it opened something. */
export function endingNote(root, id, worldOf) {
    for (const [key, carry] of syncCarry(root)) {
        const runs = runsOf(carry);
        const at = runs.findIndex(run => run.id === id);
        if (at < 0) continue;
        return {
            again: runs.slice(0, at).some(run => run.ending === runs[at].ending),
            opens: opensNext(runs, runs[at], worldOf(key)),
        };
    }
    return null;
}

/** The kamige of which one of their own endings was reached. */
export const finishedBefore = root => new Set([...syncCarry(root)].filter(([, carry]) => runsOf(carry).some(run => run.own)).map(([key]) => key));

/** One row for each kamige: its newest ended game, with the endings found in all of them. */
export function hallRows(root, rows, worldOf) {
    const carries = syncCarry(root);
    const seen = new Map();
    for (const row of rows) {
        const campaign = attempt(() => readCampaignMeta(archiveDir(root, row.id)));
        const key = kamigeKeyOf(campaign) ?? row.id;
        if (!campaign || seen.has(key)) continue;
        const found = foundOf(root, runsOf(carries.get(key)), true, worldOf(key)).map(ending => ending.title);
        seen.set(key, { ...row, kamigeId: key, found });
    }
    return [...seen.values()];
}
