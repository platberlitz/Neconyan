// Saving and loading in a kamige: twenty slots, three automatic saves and
// 'Before your last load'. A save is a signed snapshot in a folder of its own,
// never changed afterwards; the index says which folder a slot holds.
//
// A load writes down what it was asked, with its own copy of the save, and reads
// only that copy. Until the new run is in place a stop leaves everything as it
// was; after that, recovery finishes the load.

import fs from 'node:fs';
import path from 'node:path';

import { drawnSince, momentsSince } from '../art/moments.js';
import { readAssetManifest, writeAssetManifest } from '../art/store.js';
import { MAX_ACTIVE_CAMPAIGNS } from '../rules/constants.js';
import { loadCampaign, readCampaignMeta, readWorld, syncRegisterRow } from './campaign-store.js';
import { buildContinuation, familyRunDirs, findLiveFamilyRun, listParkableActive, parkCampaignNow, resolveFamilyId } from './continuations.js';
import { SimulatedCrash, crashPoint } from './crash-points.js';
import { exists, fsyncDirectory, listDirectories, readJson, removePath, writeJsonAtomic } from './files.js';
import {
    StoreError, campaignDir, campaignsDir, isCampaignId, kamigeBeginningDir, kamigeHeldDir, kamigeLoadDir, kamigeLoadsDir, kamigeSlotsDir, newId,
} from './paths.js';
import { addReading } from './reading.js';
import { countActive, readRegister, writeRegister } from './register.js';
import { canSaveState, familyIdOf, inspectSnapshot, readFamily, reconcileFamilyDraws, withFamilyLock, writeFamily, writeSnapshot } from './saves.js';
import { SLOTS_SCHEMA } from './schemas.js';
import { sealCampaign } from './seal.js';

export const MANUAL_SLOTS = Object.freeze(Array.from({ length: 20 }, (_, index) => String(index + 1)));
export const BEFORE_LOAD = 'before';
export const AUTO_SLOTS = Object.freeze(['chapter', 'lock', 'finale', BEFORE_LOAD]);

const indexPath = (root, familyId) => path.join(kamigeSlotsDir(root, familyId), 'index.json');
const dataDir = (root, familyId, dir) => path.join(kamigeSlotsDir(root, familyId), 'data', dir);

export const isSlot = slot => MANUAL_SLOTS.includes(slot) || AUTO_SLOTS.includes(slot);

function assertSlot(slot, known) {
    if (!known.includes(slot)) throw new StoreError(400, 'slot_unknown', 'That save slot does not exist. Open the save list again.');
}

const SAVES_DAMAGED = 'The saves of this kamige cannot be read. They are kept on this device, and saving again starts a new list.';

const isPlain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isWhole = ({ slots, kept = [] }) => isPlain(slots)
    && Object.entries(slots).every(([slot, entry]) => isSlot(slot) && isCampaignId(entry?.dir) && typeof entry.digest === 'string')
    && Array.isArray(kept) && kept.every(isCampaignId);

/** The folders that hold saves, whatever the list says. */
const saveFolders = (root, familyId) => listDirectories(path.join(kamigeSlotsDir(root, familyId), 'data')).filter(isCampaignId);

/**
 * The save list. A damaged one, or one that is gone while its folders are not, is never
 * taken for an empty one: the folders still hold the saves. `kept` names the folders of a damaged list that was set aside.
 */
function openIndex(root, familyId) {
    const file = indexPath(root, familyId);
    let index = null;
    try {
        index = readJson(file, SLOTS_SCHEMA, { optional: true });
    } catch {
        return { slots: {}, kept: [], damaged: true };
    }
    if (!index) return { slots: {}, kept: [], damaged: exists(file) || saveFolders(root, familyId).length > 0 };
    return isWhole(index) ? { slots: index.slots, kept: index.kept ?? [], damaged: false } : { slots: {}, kept: [], damaged: true };
}

export const readSlots = (root, familyId) => openIndex(root, familyId).slots;

/** What to say in place of a save list that cannot be read, or null. */
export const slotsNotice = (root, familyId) => (openIndex(root, familyId).damaged ? SAVES_DAMAGED : null);

function assertReadable(root, familyId) {
    if (openIndex(root, familyId).damaged) throw new StoreError(409, 'save_damaged', SAVES_DAMAGED);
}

function writeSlots(root, familyId, slots) {
    const dir = kamigeSlotsDir(root, familyId);
    fs.mkdirSync(dir, { recursive: true });
    let { kept, damaged } = openIndex(root, familyId);
    if (damaged) {
        // Copied, not moved: a stop before the new list is written must not leave an empty one.
        const file = indexPath(root, familyId);
        if (exists(file)) fs.copyFileSync(file, path.join(dir, `index.damaged-${newId()}.json`));
        crashPoint('kamige-save:after-aside');
        const held = Object.values(slots).map(entry => entry.dir);
        kept = saveFolders(root, familyId).filter(name => !held.includes(name));
    }
    writeJsonAtomic(indexPath(root, familyId), { schema: SLOTS_SCHEMA, slots, ...(kept.length ? { kept } : {}) });
}

/** Whether a kamige can be saved now: whenever it waits for the player, in the middle of a conversation too. */
export function canSaveKamige(state, { busy = false } = {}) {
    if (!state?.kamige) return { ok: false, reason: 'not_a_kamige' };
    return canSaveState({
        ...state,
        mode: state.mode === 'dialogue' ? 'exploration' : state.mode,
        ...(state.adventure ? { adventure: { ...state.adventure, talk: null } } : {}),
    }, { busy });
}

function putSlot(root, familyId, slot, { campaign, state, dir, world = readWorld(dir) }, at) {
    // The list comes before the first folder, so that a first save stopped half way leaves an
    // empty list, and folders without any list always mean that the list was lost.
    if (!exists(indexPath(root, familyId)) && !openIndex(root, familyId).damaged) writeSlots(root, familyId, {});
    crashPoint('kamige-save:after-list');
    const name = newId();
    const target = dataDir(root, familyId, name);
    fs.mkdirSync(target, { recursive: true });
    const { digest } = writeSnapshot(target, { familyId, campaign, world, state, sourceDir: dir, at });
    fsyncDirectory(path.dirname(target));
    crashPoint('kamige-save:after-snapshot');
    const entry = {
        dir: name,
        digest,
        turn: state.turn,
        chapter: state.act,
        runId: campaign.id,
        sceneId: state.kamige.scene?.id ?? null,
        sceneTitle: world.sealed.kamige.chart.scenes.find(scene => scene.id === state.kamige.scene?.id)?.title ?? null,
        place: state.scene?.location ?? null,
        savedAt: at,
    };
    writeSlots(root, familyId, { ...readSlots(root, familyId), [slot]: entry });
    return entry;
}

/** Removes save folders that no slot holds any more. A list that cannot be read lets go of none. */
function sweepSlots(root, familyId) {
    const { slots, kept, damaged } = openIndex(root, familyId);
    if (damaged) return;
    const held = new Set([...Object.values(slots).map(entry => entry.dir), ...kept]);
    const data = path.join(kamigeSlotsDir(root, familyId), 'data');
    if (exists(data)) for (const name of listDirectories(data)) if (!held.has(name)) removePath(path.join(data, name));
}

function assertCanSave(state, busy) {
    const { ok, reason } = canSaveKamige(state, { busy });
    if (ok) return;
    if (reason === 'not_a_kamige') throw new StoreError(409, reason, 'This game is not a kamige, so it has no save slots.');
    throw new StoreError(409, 'save_not_ready', reason === 'busy' ? 'The next page is still being written. Wait for it, then save.' : 'You can save when the story waits for you. Go on to the next choice, then save.');
}

/** Saves the open place into a slot, over whatever was there. */
export function saveToSlot(root, loaded, slot, { busy = false, replace = false, at = new Date().toISOString() } = {}) {
    assertSlot(slot, MANUAL_SLOTS);
    const familyId = familyIdOf(loaded.campaign);
    return withFamilyLock(root, familyId, () => {
        assertCanSave(loaded.state, busy);
        if (!replace && readSlots(root, familyId)[slot]) throw new StoreError(409, 'slot_taken', 'There is already a save in that slot. Open the save list again.');
        const entry = putSlot(root, familyId, slot, loaded, at);
        sweepSlots(root, familyId);
        return entry;
    });
}

export function deleteSlot(root, familyId, slot, { busy = false } = {}) {
    if (!isSlot(slot)) assertSlot(slot, []);
    return withFamilyLock(root, familyId, () => {
        if (busy) throw new StoreError(409, 'save_not_ready', 'The next page is still being written. Wait for it, then delete.');
        assertReadable(root, familyId);
        const { [slot]: gone, ...rest } = readSlots(root, familyId);
        if (gone) writeSlots(root, familyId, rest);
        sweepSlots(root, familyId);
        return Boolean(gone);
    });
}

/** Which automatic save a state calls for: only at the very start of a scene. */
export function automaticSlot(state, world) {
    const scene = state?.kamige?.scene;
    if (!scene || scene.closed || scene.done?.length || state.kamige.testimony || !canSaveKamige({ ...state, pending: null }).ok || state.adventure?.talk) return null;
    const { scenes } = world.sealed.kamige.chart;
    const entry = scenes.find(item => item.id === scene.id);
    if (entry?.kind === 'route-lock') return 'lock';
    if (entry?.kind === 'finale') return 'finale';
    const seen = scenes.filter(item => item.act === entry?.act && state.kamige.past.includes(item.id));
    return entry && !seen.length ? 'chapter' : null;
}

/** Keeps the automatic save this place calls for, once for each time the story comes to it. */
export function keepAutomaticSave(root, loaded, { at } = {}) {
    const slot = automaticSlot(loaded.state, loaded.world);
    if (!slot) return null;
    const familyId = familyIdOf(loaded.campaign);
    const { slots: { [slot]: known }, damaged } = openIndex(root, familyId);
    // Only a save the player asks for starts a new list.
    if (damaged) return null;
    if (known?.runId === loaded.campaign.id && known.sceneId === loaded.state.kamige.scene.id && known.turn === loaded.state.turn) return null;
    // Nothing under the family lock ever waits, so this cannot run in the middle of a load.
    putSlot(root, familyId, slot, loaded, at);
    sweepSlots(root, familyId);
    return slot;
}

/** The telling a run belongs to, also when that run was set aside by a load. */
export function tellingOf(root, id) {
    const familyId = resolveFamilyId(root, id);
    if (familyId !== id || exists(campaignDir(root, id))) return familyId;
    const saves = path.dirname(path.dirname(kamigeSlotsDir(root, id)));
    if (!exists(saves)) return id;
    return listDirectories(saves).filter(isCampaignId).find(family => exists(kamigeSlotsDir(root, family)) && readFamily(root, family).runIds.includes(id)) ?? id;
}

const receiptOf = requestId => `load:${requestId}`;

/** Brings the pictures of moments drawn in the telling's other runs into the new one. */
function carryMoments(staging, dirs) {
    const manifest = readAssetManifest(staging);
    const since = momentsSince(readCampaignMeta(staging));
    const drawn = new Set(Object.values(manifest.items).filter(item => drawnSince(item, since)).map(item => item.moment.key));
    const before = drawn.size;
    for (const dir of dirs) {
        const assets = path.join(dir, 'assets');
        for (const [id, item] of Object.entries(readAssetManifest(dir).items)) {
            if (!drawnSince(item, since) || drawn.has(item.moment.key) || !exists(assets)) continue;
            const files = fs.readdirSync(assets).filter(name => name === id || name.startsWith(`${id}.`));
            if (!files.length) continue;
            fs.mkdirSync(path.join(staging, 'assets'), { recursive: true });
            for (const name of files) fs.copyFileSync(path.join(assets, name), path.join(staging, 'assets', name));
            manifest.items[id] = item;
            drawn.add(item.moment.key);
        }
    }
    if (drawn.size > before) writeAssetManifest(staging, manifest);
}

/** Lets go of runs set aside, each only once what was read in it is kept. */
function sweepHeld(root, familyId) {
    const held = kamigeHeldDir(root, familyId);
    if (!exists(held)) return;
    for (const id of listDirectories(held).filter(isCampaignId)) {
        const dir = path.join(held, id);
        try {
            addReading(root, id, dir);
        } catch (error) {
            if (error instanceof SimulatedCrash) throw error;
            console.warn('[Boxes & Kitties] The reading of a kamige could not be kept yet; its run stays until it is.', error.message);
            continue;
        }
        crashPoint('kamige-load:before-remove');
        if (id === familyId && !exists(kamigeBeginningDir(root, familyId))) fs.renameSync(dir, kamigeBeginningDir(root, familyId));
        else removePath(dir);
    }
}

const intentPath = (root, familyId) => path.join(kamigeLoadDir(root, familyId), 'intent.json');

/** Everything after the new run is in place. Safe to repeat from any point. */
function finishLoad(root, intent, { shadowDir, isJobActive } = {}) {
    const { familyId, continuationId: id, predecessorId, at } = intent;
    const next = loadCampaign(root, id);
    syncRegisterRow(root, id, next.state, next.campaign, { shadowDir });
    if (intent.parkId && exists(campaignDir(root, intent.parkId)) && loadCampaign(root, intent.parkId).state.parked !== true) {
        parkCampaignNow(root, intent.parkId, { at, shadowDir, isJobActive });
    }
    crashPoint('kamige-load:after-rename');
    if (predecessorId && exists(campaignDir(root, predecessorId))) {
        if (intent.ended) {
            sealCampaign(root, predecessorId, { at, shadowDir });
        } else {
            const target = path.join(kamigeHeldDir(root, familyId), predecessorId);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            removePath(target);
            fs.renameSync(campaignDir(root, predecessorId), target);
            fsyncDirectory(campaignsDir(root));
        }
    }
    crashPoint('kamige-load:after-held');
    if (predecessorId && !intent.ended) {
        const register = readRegister(root);
        if (register?.campaigns?.[predecessorId]) {
            delete register.campaigns[predecessorId];
            writeRegister(root, register, shadowDir === undefined ? {} : { shadowDir });
        }
    }
    const family = readFamily(root, familyId, { shadowDir });
    if (!family.requestReceipts[receiptOf(intent.requestId)]) {
        writeFamily(root, {
            ...family,
            saveUsed: false,
            currentId: id,
            loadCount: intent.loadCount,
            revision: family.revision + 1,
            runIds: [...family.runIds, id],
            requestReceipts: {
                ...family.requestReceipts,
                [receiptOf(intent.requestId)]: { id, loadedTurn: intent.loadedTurn, loadedAct: intent.loadedAct, loadCount: intent.loadCount, parkedId: intent.parkId, predecessorId, at },
            },
        }, { shadowDir });
    }
    crashPoint('kamige-load:after-family');
    sweepHeld(root, familyId);
    sweepSlots(root, familyId);
    removePath(kamigeLoadDir(root, familyId));
}

/** Takes back a load that never reached its new run: the slots and the open run are as they were. */
function undoLoad(root, familyId, intent) {
    if (intent) {
        const { slots: rest, damaged } = openIndex(root, familyId);
        delete rest[BEFORE_LOAD];
        if (intent.wroteBefore && !damaged) writeSlots(root, familyId, intent.before ? { ...rest, [BEFORE_LOAD]: intent.before } : rest);
        removePath(path.join(campaignsDir(root), `.creating-${intent.continuationId}`));
    }
    removePath(kamigeLoadDir(root, familyId));
    sweepSlots(root, familyId);
}

function settleLoad(root, familyId, { shadowDir } = {}) {
    if (!exists(kamigeLoadDir(root, familyId))) return null;
    const intent = readJson(intentPath(root, familyId), null, { optional: true });
    if (intent && exists(campaignDir(root, intent.continuationId))) {
        finishLoad(root, intent, { shadowDir });
        return { id: intent.continuationId, action: 'load-finalised' };
    }
    undoLoad(root, familyId, intent);
    return { id: familyId, action: 'load-undone' };
}

/** Finishes or takes back every load a stopped server left open, and tries again to let go of runs set aside. */
export function reconcileKamigeLoads(root, { shadowDir } = {}) {
    const actions = [];
    const loads = kamigeLoadsDir(root);
    if (exists(loads)) for (const familyId of listDirectories(loads).filter(isCampaignId)) actions.push(settleLoad(root, familyId, { shadowDir }));
    const saves = path.join(root, 'saves');
    if (exists(saves)) for (const familyId of listDirectories(saves).filter(isCampaignId)) sweepHeld(root, familyId);
    return actions.filter(Boolean);
}

const resultOf = (familyId, revision, { id, ...rest }, idempotent) => ({ idempotent, id, familyId, revision, ...rest });

export function loadFromSlot(root, {
    campaignId, slot, requestId, expectedCurrentId = null, expectedCurrentSeq = null, parkId = null, heldIds = null,
    isJobActive = () => false, at = new Date().toISOString(), shadowDir,
}) {
    assertSlot(slot, [...MANUAL_SLOTS, ...AUTO_SLOTS]);
    const familyId = tellingOf(root, campaignId);
    return withFamilyLock(root, familyId, () => {
        settleLoad(root, familyId, { shadowDir });
        const family = readFamily(root, familyId, { shadowDir });
        if (family.removed) throw new StoreError(410, 'campaign_removed', 'This kamige has been removed.');
        const done = family.requestReceipts[receiptOf(requestId)];
        if (done) {
            const rest = { ...done };
            delete rest.at;
            return resultOf(familyId, family.revision, rest, true);
        }
        assertReadable(root, familyId);
        const slots = readSlots(root, familyId);
        const chosen = slots[slot];
        if (!chosen) throw new StoreError(404, 'slot_unknown', 'There is no save in that slot. Choose another one.');
        const saved = inspectSnapshot(dataDir(root, familyId, chosen.dir), familyId, { expectedDigest: chosen.digest });
        if (!saved.ok) throw new StoreError(409, 'save_damaged', 'That save cannot be read. Choose another one.');

        const live = findLiveFamilyRun(root, familyId);
        const moved = live && ((heldIds && !heldIds.includes(live.id)) || (expectedCurrentId && live.id !== expectedCurrentId)
            || (expectedCurrentId === live.id && Number.isInteger(expectedCurrentSeq) && live.state.seq !== expectedCurrentSeq));
        if (moved) throw new StoreError(409, 'stale_state', 'The story moved on before loading. Refresh and try again.');
        const ended = Boolean(live && (live.state.status !== 'active' || live.state.ending));
        if (live && !ended) {
            const { ok, reason } = canSaveKamige({ ...live.state, parked: false }, { busy: isJobActive(live.id) });
            if (!ok) {
                throw new StoreError(409, 'save_not_ready', reason === 'busy'
                    ? 'The next page is still being written. Wait for it, then load.'
                    : 'You can load when the story waits for you. Go on to the next choice, then load.');
            }
        }
        const holdsPlace = Boolean(live && live.state.parked !== true);
        if (!holdsPlace && countActive(readRegister(root)) >= MAX_ACTIVE_CAMPAIGNS) {
            const active = listParkableActive(root, { excludeId: live?.id ?? null, isJobActive });
            if (!parkId) throw Object.assign(new StoreError(409, 'choose_park', 'Your Hall is full. Choose one game to wait while this save loads.'), { active });
            if (!active.some(row => (row.id ?? row) === parkId)) throw Object.assign(new StoreError(409, 'cannot_park', 'Choose one of the games in your Hall to wait.'), { active });
        } else {
            parkId = null;
        }

        const id = newId();
        const intent = {
            familyId, slot, requestId, parkId, ended, at,
            continuationId: id,
            predecessorId: live?.id ?? null,
            before: slots[BEFORE_LOAD] ?? null,
            wroteBefore: Boolean(live && !ended),
            digest: chosen.digest,
            loadCount: family.loadCount + 1,
            loadedTurn: saved.manifest.turn,
            loadedAct: saved.manifest.act,
        };
        const loadDir = kamigeLoadDir(root, familyId);
        const copy = path.join(loadDir, 'snapshot');
        const staging = path.join(campaignsDir(root), `.creating-${id}`);
        let placed = false;
        try {
            fs.mkdirSync(loadDir, { recursive: true });
            fs.cpSync(saved.slotDir, copy, { recursive: true });
            crashPoint('kamige-load:after-copy');
            writeJsonAtomic(intentPath(root, familyId), intent);
            crashPoint('kamige-load:after-intent');
            if (intent.wroteBefore) putSlot(root, familyId, BEFORE_LOAD, live, at);
            crashPoint('kamige-load:after-before');
            if (live) {
                try {
                    addReading(root, live.id, live.dir);
                } catch (error) {
                    // The run is kept until its reading can be written; the load itself goes on.
                    if (error instanceof SimulatedCrash) throw error;
                }
            }
            crashPoint('kamige-load:after-reading');
            fs.mkdirSync(staging, { recursive: true });
            const mine = inspectSnapshot(copy, familyId, { expectedDigest: chosen.digest });
            if (!mine.ok) throw new StoreError(409, 'save_damaged', 'That save cannot be read. Choose another one.');
            buildContinuation(staging, { id, slotDir: copy, manifest: mine.manifest, digest: mine.digest, familyId, loadCount: intent.loadCount, at });
            const runs = familyRunDirs(root, [...family.runIds, ...(live ? [live.id] : [])]);
            carryMoments(staging, runs.map(run => run.dir));
            reconcileFamilyDraws(root, familyId, runs, { at });
            fsyncDirectory(staging);
            crashPoint('kamige-load:before-rename');
            fs.renameSync(staging, campaignDir(root, id));
            placed = true;
            fsyncDirectory(campaignsDir(root));
        } catch (error) {
            if (!(error instanceof SimulatedCrash) && !placed) undoLoad(root, familyId, intent);
            throw error;
        }
        finishLoad(root, intent, { shadowDir, isJobActive });
        return resultOf(familyId, family.revision + 1, { id, loadedTurn: intent.loadedTurn, loadedAct: intent.loadedAct, loadCount: intent.loadCount, parkedId: parkId, predecessorId: intent.predecessorId }, false);
    });
}

/** What a kamige says about its saves in place of a campaign's one save. */
export function summarizeSlots(root, save, state, { busy = false } = {}) {
    const { ok, reason } = canSaveKamige(state, { busy });
    const { slots, damaged } = openIndex(root, save.familyId);
    const available = Object.keys(slots).length > 0;
    // A damaged list still opens: it is the list that says so.
    return { ...save, slots: true, used: false, damaged: false, available, canSave: ok, canLoad: (available || damaged) && !busy, reason, turn: null, act: null, savedAt: null };
}

/** Where a save's own files are. */
export const slotDirOf = (root, familyId, slot) => {
    const entry = readSlots(root, familyId)[slot];
    return entry ? dataDir(root, familyId, entry.dir) : null;
};

/** The save list as the browser may see it: which slots are full, and what each one shows. */
export function publicSlots(root, familyId) {
    const slots = readSlots(root, familyId);
    return [...AUTO_SLOTS, ...MANUAL_SLOTS].map(slot => {
        const entry = slots[slot];
        return { slot, auto: AUTO_SLOTS.includes(slot), saved: entry ? { turn: entry.turn, chapter: entry.chapter, sceneTitle: entry.sceneTitle, place: entry.place, savedAt: entry.savedAt } : null };
    });
}
