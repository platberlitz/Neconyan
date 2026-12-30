import fs from 'node:fs';
import path from 'node:path';

import { canonicalJson, clone, sha256Hex } from '../rules/canonical.js';
import { seedCommitFor } from '../rules/dice.js';
import { levelledBatch } from '../rules/levels-flow.js';
import { crashPoint } from './crash-points.js';
import { appendBatch, buildBatch, genesisHash } from './events.js';
import { readJson, writeJsonAtomic, fsyncDirectory } from './files.js';
import { StoreError, assertCampaignId, campaignAsset, campaignDir, campaignFile, campaignsDir, newId } from './paths.js';
import { reduceAll } from './reducer.js';
import { readRegister, registerRowFor, updateRow, writeRegister, emptyRegister } from './register.js';
import { CAMPAIGN_SCHEMA, CAST_SCHEMA, PERSONA_SCHEMA, POWERS_SCHEMA, WORLD_SCHEMA } from './schemas.js';
import { campaignSeed, createSecret } from './secret.js';
import { eventsPath, loadState, writeState } from './state.js';
import { normaliseAutoArtSettings, readAccountArtSettings } from './art-settings.js';

export const CREATING_PREFIX = '.creating-';

export function frozenHash(frozen) {
    return sha256Hex(canonicalJson(frozen ?? {}));
}

function withoutHash(value) {
    const copy = clone(value);
    delete copy.hash;
    return copy;
}

export function campaignJsonPath(dir) {
    return campaignFile(dir, 'campaign.json');
}

export function readCampaignMeta(dir) {
    return readJson(campaignJsonPath(dir), CAMPAIGN_SCHEMA);
}

export function readWorld(dir) {
    return readJson(campaignFile(dir, 'world.json'), WORLD_SCHEMA);
}

export function readPowers(dir) {
    return readJson(campaignFile(dir, 'powers.json'), POWERS_SCHEMA, { optional: true });
}

export function readPersona(dir) {
    return readJson(campaignFile(dir, 'persona.json'), PERSONA_SCHEMA, { optional: true });
}

/** Rewrites persona.json; only the player card may change after Begin. */
export function writePersona(dir, persona) {
    writeJsonAtomic(campaignFile(dir, 'persona.json'), { ...clone(persona), schema: PERSONA_SCHEMA });
}

/** Reads one picture copied into the campaign at Begin, or null. */
export function readCampaignAsset(dir, name) {
    try {
        return fs.readFileSync(campaignAsset(dir, name));
    } catch (error) {
        if (error?.code === 'ENOENT') return null;
        throw error;
    }
}

/**
 * Writes campaign.json. Once a campaign has begun its frozen terms are fixed:
 * any write that would change them is refused, so only voice and art move.
 */
export function writeCampaignMeta(dir, campaign) {
    const file = campaignJsonPath(dir);
    const existing = readJson(file, CAMPAIGN_SCHEMA, { optional: true });
    if (existing && frozenHash(existing.frozen) !== frozenHash(campaign.frozen)) {
        throw new StoreError(409, 'frozen_terms', 'The campaign terms are fixed once it begins.');
    }
    if (existing && existing.id !== campaign.id) {
        throw new StoreError(409, 'frozen_terms', 'The campaign id cannot change.');
    }
    writeJsonAtomic(file, { ...campaign, schema: CAMPAIGN_SCHEMA });
}

export { registerRowFor };

/**
 * Brings the register row for one campaign up to date with its state.
 * Register writes happen inside one synchronous call, so no other request
 * on this Node thread can interleave with the read-modify-write.
 */
export function syncRegisterRow(root, id, state, campaign, { shadowDir } = {}) {
    const register = readRegister(root) ?? emptyRegister();
    const before = canonicalJson(register.campaigns[id] ?? null);
    const row = updateRow(register, id, registerRowFor(state, campaign));
    if (canonicalJson(row) !== before) {
        crashPoint('register:before');
        writeRegister(root, register, shadowDir === undefined ? {} : { shadowDir });
        crashPoint('register:after');
    }
    return row;
}

/**
 * Creates a campaign folder whole: everything is written under a hidden
 * staging folder, then renamed into place in one step. A crash part-way
 * leaves only the staging folder, which recovery deletes.
 */
/** The campaign record a new campaign keeps in campaign.json; its frozen terms commit to the seed. */
function campaignRecord({ id, title, frozen, world, at, seed, builtFrom, worldInput, bible, keepsakes, openingDirection }) {
    const fullFrozen = {
        ...clone(frozen ?? {}),
        seedCommit: seedCommitFor(seed),
        worldHash: sha256Hex(canonicalJson(world ?? {})),
    };
    return {
        schema: CAMPAIGN_SCHEMA,
        id,
        title: String(title ?? world?.public?.title ?? 'Untitled campaign'),
        createdAt: at,
        frozen: fullFrozen,
        voice: null,
        art: null,
        // The campaign build it started from (plan 3.4); the Campaign Register row is unchanged.
        ...(builtFrom ? { builtFrom: { buildId: builtFrom.buildId, version: builtFrom.version } } : {}),
        // The worldgen input the world was laid out over, so 'Keep as a build' compiles it back to the same world.
        // Outside the frozen terms: it changes no rule, and the Campaign Register row is unchanged.
        ...(worldInput?.seed ? { worldInput: withoutHash(worldInput) } : {}),
        // A campaign build's Bible entries and keepsakes, frozen at Begin: story notes that no rule reads.
        ...(bible?.length ? { bible: clone(bible) } : {}),
        ...(keepsakes?.length ? { keepsakes: clone(keepsakes) } : {}),
        // A campaign build's opening direction: guidance for the first scene, outside the frozen terms.
        ...(openingDirection ? { openingDirection: String(openingDirection) } : {}),
    };
}

/** The first batch of a campaign's log: the frozen terms and the starting state. */
function begunBatch(id, campaign, initialState, at) {
    return buildBatch({
        head: { seq: 0, hash: genesisHash(id) },
        at,
        events: [{
            type: 'campaign.begun',
            turn: 0,
            data: {
                campaignId: id,
                frozenHash: frozenHash(campaign.frozen),
                seedCommit: campaign.frozen.seedCommit,
                state: clone(initialState),
            },
        }],
    });
}

function nextBatch(id, state, events, at) {
    return buildBatch({ head: { seq: state.seq, hash: state.headHash ?? genesisHash(id) }, at, events });
}

/**
 * A campaign begun in memory only, as createCampaign begins one: the same
 * record and the same first events, with nothing written, no folder, no secret
 * file and no Campaign Register row. The sample opening of a campaign build
 * reads it and then lets it go.
 * @returns {{id: string, dir: null, seed: string, campaign: object, state: object}}
 */
export function campaignInMemory({ id = newId(), title, frozen, world, initialState, firstEvents = null, at = new Date().toISOString(), seed, builtFrom = null, worldInput = null, bible = null, keepsakes = null, openingDirection = null } = {}) {
    if (!initialState || typeof initialState !== 'object') {
        throw new StoreError(400, 'bad_state', 'A campaign needs a starting state.');
    }
    const campaign = campaignRecord({ id, title, frozen, world, at, seed, builtFrom, worldInput, bible, keepsakes, openingDirection });
    let state = reduceAll(begunBatch(id, campaign, initialState, at).records, null);
    const more = firstEvents ? firstEvents({ id, dir: null, seed, campaign, state }) : null;
    if (more?.length) state = reduceAll(nextBatch(id, state, more, at).records, state);
    return { id, dir: null, seed, campaign, state };
}

export function createCampaign(root, { id = newId(), title, frozen, world, persona = null, powers = null, cast = null, assets = [], initialState, firstEvents = null, at = new Date().toISOString(), shadowDir, builtFrom = null, worldInput = null, bible = null, keepsakes = null, openingDirection = null } = {}) {
    assertCampaignId(id);
    if (!initialState || typeof initialState !== 'object') {
        throw new StoreError(400, 'bad_state', 'A campaign needs a starting state.');
    }
    const finalDir = campaignDir(root, id);
    if (fs.existsSync(finalDir)) {
        throw new StoreError(409, 'campaign_exists', 'That campaign already exists.');
    }
    const parent = campaignsDir(root);
    fs.mkdirSync(parent, { recursive: true });
    const staging = path.join(parent, `${CREATING_PREFIX}${id}`);
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });

    const secret = createSecret(staging);
    const campaign = campaignRecord({ id, title, frozen, world, at, seed: secret.seed, builtFrom, worldInput, bible, keepsakes, openingDirection });
    writeJsonAtomic(campaignJsonPath(staging), campaign);
    writeJsonAtomic(campaignFile(staging, 'world.json'), { ...clone(world), schema: WORLD_SCHEMA });
    if (persona) {
        writeJsonAtomic(campaignFile(staging, 'persona.json'), { ...clone(persona), schema: PERSONA_SCHEMA });
    }
    if (powers) {
        writeJsonAtomic(campaignFile(staging, 'powers.json'), { ...clone(powers), schema: POWERS_SCHEMA });
    }
    if (cast) {
        writeJsonAtomic(campaignFile(staging, 'cast.json'), { ...clone(cast), schema: CAST_SCHEMA });
    }
    for (const asset of assets ?? []) {
        const file = campaignAsset(staging, asset.name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, asset.bytes);
    }
    const batch = begunBatch(id, campaign, initialState, at);
    appendBatch(eventsPath(staging), batch);
    let state = reduceAll(batch.records, null);
    const more = firstEvents ? firstEvents({ id, dir: staging, campaign, state }) : null;
    if (more?.length) {
        const next = nextBatch(id, state, more, at);
        appendBatch(eventsPath(staging), next);
        state = reduceAll(next.records, state);
    }
    writeState(staging, state);
    crashPoint('create:before-rename');
    fs.renameSync(staging, finalDir);
    fsyncDirectory(parent);
    syncRegisterRow(root, id, state, campaign, { shadowDir });
    return { id, dir: finalDir, campaign, state };
}

/**
 * Loads a live campaign, repairing a torn log tail or a stale state file.
 * Also checks that campaign.json still carries the terms the log froze.
 */
export function loadCampaign(root, id, { repair = true } = {}) {
    assertCampaignId(id);
    const dir = campaignDir(root, id);
    if (!fs.existsSync(dir)) {
        throw new StoreError(404, 'not_found', 'That campaign does not exist.');
    }
    const campaign = readCampaignMeta(dir);
    const loaded = loadState(dir, id, { repair });
    const begun = loaded.log.events.find(record => record.type === 'campaign.begun');
    if (begun && begun.data?.frozenHash && begun.data.frozenHash !== frozenHash(campaign.frozen)) {
        throw new StoreError(500, 'frozen_altered', 'The campaign terms on disk do not match the log.');
    }
    const art = readAccountArtSettings(root);
    const table = loaded.state?.table ?? {};
    const overrides = table.artOverrides && typeof table.artOverrides === 'object' ? table.artOverrides : {};
    const state = {
        ...loaded.state,
        table: {
            ...table,
            useArtPacks: overrides.useArtPacks ? table.useArtPacks !== false : art.useArtPacks,
            autoArt: overrides.autoArt ? normaliseAutoArtSettings(table.autoArt) : art.autoArt,
        },
    };
    return { dir, campaign, ...loaded, state };
}

/**
 * Appends one batch of events and moves the state forward. Order matters for
 * recovery: (a) log append with fsync, (b) state.json, (c) register row.
 * Must be called while holding the campaign lock.
 */
export function commitEvents(root, id, state, events, { at = new Date().toISOString(), campaign = null, shadowDir } = {}) {
    if (!Array.isArray(events) || events.length === 0) {
        throw new StoreError(500, 'empty_batch', 'Nothing to commit.');
    }
    const dir = campaignDir(root, id);
    // Levelling (plan 9.2): the milestones, levels and perks a batch earns land in the same batch.
    const levelled = levelledBatch(state, events, { campaignId: id, seed: () => campaignSeed(dir), at });
    const batch = buildBatch({
        head: { seq: state.seq, hash: state.headHash ?? genesisHash(id) },
        at,
        events: levelled,
    });
    const next = reduceAll(batch.records, state);
    appendBatch(eventsPath(dir), batch);
    writeState(dir, next);
    syncRegisterRow(root, id, next, campaign ?? readCampaignMeta(dir), { shadowDir });
    return next;
}

/**
 * Writes state.json for a field that is not logged (the live job id).
 */
export function saveVolatileState(root, id, state) {
    writeState(campaignDir(root, id), state);
    return state;
}

export function listLiveCampaignIds(root) {
    const parent = campaignsDir(root);
    if (!fs.existsSync(parent)) {
        return [];
    }
    return fs.readdirSync(parent, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && /^[a-z2-7]{20}$/.test(entry.name))
        .map(entry => entry.name)
        .sort();
}
