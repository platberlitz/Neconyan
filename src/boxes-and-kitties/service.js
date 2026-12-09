// Server-side play service for Boxes & Kitties. Express-free, so the routes stay
// thin and the tests can drive the same code paths.

import { EventEmitter } from 'node:events';
import fs from 'node:fs';

import { GENRES, genreFor } from './content/genres.js';
import { DEFAULT_GM_ID, HOUSE_GMS, housePackFor, packHash, publicPack } from './content/gm-packs.js';
import { LANTERN_BELOW_SCENARIO, LANTERN_BELOW_WORLD } from './content/the-lantern-below.js';
import { createJobRunner } from './jobs.js';
import { rulesPromptTerms } from './prompts/rules-core.js';
import { beginEvents, battleSummaryLine } from './rules/battle-flow.js';
import { createAvatar } from './rules/gm-avatar.js';
import { canonicalJson, clone, sha256Hex } from './rules/canonical.js';
import { buildCharacter, CharacterError } from './rules/character.js';
import { JOB_ATTEMPTS, MAX_ACTIVE_CAMPAIGNS, SPEECH_MAX_CHARS } from './rules/constants.js';
import { GM_MEMBER_IDS, partyChangeError } from './rules/party.js';
import { PlayError } from './rules/play-error.js';
import { budgetFor, clampPowerSheet, freezePowers } from './rules/powers.js';
import { checkSay } from './rules/speech.js';
import { ARCHETYPES, LENGTHS, RULES_TABLES, TIERS } from './rules/tables/v1.js';
import * as tm from './rules/turn-machine.js';
import { battleTerms, rulesTerms } from './rules/version.js';
import { commitEvents, createCampaign, loadCampaign, readPersona, readWorld, saveVolatileState } from './store/campaign-store.js';
import { crashPoint } from './store/crash-points.js';
import { readJson, writeJsonAtomic } from './store/files.js';
import { accountLockKey, campaignLockKey, withLock } from './store/lock.js';
import { StoreError, archiveDir, assertCampaignId, campaignDir, featureRoot, settingsPath } from './store/paths.js';
import { publicCampaign, publicTurn } from './store/public.js';
import { ensureRecovered, resetRecoveryMemo } from './store/recover.js';
import { reduce } from './store/reducer.js';
import { countActive, emptyRegister, readRegister, tombstone, writeRegister } from './store/register.js';
import { SETTINGS_SCHEMA } from './store/schemas.js';
import { readArchive, sealCampaign, verifyArchive } from './store/seal.js';
import { campaignSeed } from './store/secret.js';
import { createInitialState } from './store/state.js';
import {
    CUSTOM_GM_COPY,
    CUSTOM_GM_PATTERN,
    cardEvidence,
    gmFilePath,
    importCardGm,
    listCharacterSprites,
    listCustomGms,
    readGmPack,
    readGmSource,
    writeGmPack,
} from './gms.js';
import gmVoiceModule from './modules/gm-voice.js';
import { createStepContext, runBkModelStep } from './run-step.js';
import { ORCHESTRATION_MODES, gmVoiceFor, narrateJobEvents } from './turn-job.js';

export const SCENARIOS = Object.freeze({
    [LANTERN_BELOW_SCENARIO.id]: Object.freeze({ scenario: LANTERN_BELOW_SCENARIO, world: LANTERN_BELOW_WORLD }),
});

const JOB_PHASES = new Set(['narrating', 'rerolling']);
const bus = new EventEmitter();
bus.setMaxListeners(0);

const jobFaults = new Map();
const processedReports = new WeakSet();
const accountDirectories = new Map();
const NARRATION_PASSES = 3;
let narratorOverride = null;
let spriteListerOverride = null;

const runner = createJobRunner({ execute: executeJob, onFailure: handleJobFailure });

function now() {
    return new Date().toISOString();
}

function streamKey(root, id) {
    return `${root}:${id}`;
}

function rootFor(accountRoot) {
    return featureRoot(accountRoot);
}

function publish(root, id, payload) {
    bus.emit(streamKey(root, id), payload);
}

export function subscribe(accountRoot, id, listener) {
    const key = streamKey(rootFor(accountRoot), assertCampaignId(id));
    bus.on(key, listener);
    return () => bus.off(key, listener);
}

function signatureIdFor(campaign) {
    return campaign.frozen?.signature ?? GENRES[campaign.frozen?.genre]?.mechanics?.signatureRule ?? 'none';
}

function gameFor(loaded, world, at = now()) {
    const { campaign, dir } = loaded;
    return {
        campaignId: campaign.id,
        seed: campaignSeed(dir),
        tierId: campaign.frozen.tier,
        lengthId: campaign.frozen.length,
        signatureId: signatureIdFor(campaign),
        genreId: campaign.frozen.genre,
        world,
        at,
    };
}

function viewOf(root, id, loaded, world = readWorld(loaded.dir)) {
    const view = publicCampaign(loaded.campaign, world, loaded.state, readPersona(loaded.dir));
    const job = runner.liveFor(streamKey(root, id));
    if (job) view.state.pending = { jobId: job.id, kind: job.kind };
    return view;
}

function registerRow(root, id) {
    return readRegister(root)?.campaigns?.[id] ?? null;
}

// Opens a live campaign or explains why it cannot be played.
function openLive(root, id) {
    if (registerRow(root, id)?.status === 'removed') {
        throw new StoreError(410, 'campaign_removed', 'That campaign was removed from this device.');
    }
    if (!fs.existsSync(campaignDir(root, id))) {
        if (fs.existsSync(archiveDir(root, id))) {
            throw new StoreError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
        }
        throw new StoreError(404, 'not_found', 'No campaign has that id.');
    }
    return loadCampaign(root, id);
}

async function ready(accountRoot) {
    const root = rootFor(accountRoot);
    const report = await ensureRecovered(root, { isJobLive: jobId => runner.isLive(jobId) });
    if (report && !processedReports.has(report)) {
        processedReports.add(report);
        for (const need of report.needsJob ?? []) {
            await withLock(campaignLockKey(root, need.id), () => {
                try {
                    const loaded = loadCampaign(root, need.id);
                    ensureJob(root, need.id, loaded.state);
                } catch {
                    // A campaign that cannot load is left for the register to report.
                }
            });
        }
    }
    return root;
}

function needsJob(state) {
    if (state.status === 'ending') return true;
    return state.status === 'active' && JOB_PHASES.has(state.phase);
}

// Accepts the job a campaign is waiting for, unless one is already running.
function ensureJob(root, id, state) {
    if (!needsJob(state)) return null;
    const key = streamKey(root, id);
    const live = runner.liveFor(key);
    if (live) return live.id;
    const kind = state.status === 'ending' ? 'epilogue' : (state.pending?.kind ?? (state.phase === 'rerolling' ? 'reroll' : 'turn'));
    crashPoint('job:before-accept');
    const job = runner.accept({ key, kind, root, id, attempt: state.pending?.attempt ?? 1 });
    if (state.pending) {
        state.pending.jobId = job.id;
        saveVolatileState(root, id, state);
    }
    crashPoint('job:after-accept');
    return job.id;
}

function jobEvents(state, game) {
    if (state.status === 'ending') return tm.epilogueJob(state, game).events;
    if (state.status !== 'active') return null;
    if (state.phase === 'narrating') return tm.turnJob(state, game).events;
    if (state.phase === 'rerolling') return tm.rerollJob(state, game).events;
    return null;
}

/** Remembers an account's folders so background jobs can reach its saved connection profiles. */
export function rememberDirectories(accountRoot, directories) {
    if (typeof accountRoot !== 'string' || !directories || typeof directories !== 'object') return;
    accountDirectories.set(rootFor(accountRoot), directories);
}

function narratorSetting(root) {
    if (narratorOverride) return narratorOverride;
    const values = readSettings(root).values ?? {};
    const narrator = values.narrator;
    if (narrator?.kind !== 'profile' || typeof narrator.profileId !== 'string' || !narrator.profileId) return null;
    return { profileId: narrator.profileId, orchestration: values.orchestration ?? 'auto' };
}

// The model connection a job narrates with, or null for template narration.
async function narratorFor(root) {
    if (narratorOverride) return narratorOverride;
    const setting = narratorSetting(root);
    const directories = accountDirectories.get(root);
    if (!setting || !directories) return null;
    try {
        const [{ captureGenerationBinding }, { runChatProfile }] = await Promise.all([
            import('../generation/profiles.js'),
            import('../generation/service.js'),
        ]);
        const binding = captureGenerationBinding(directories, { kind: 'profile', profileId: setting.profileId });
        return { binding, generate: runChatProfile, directories, orchestration: setting.orchestration };
    } catch {
        return null;
    }
}

function finishJob(root, id, loaded, world, events, at) {
    let state = loaded.state;
    if (events.length) {
        crashPoint('job:before-commit');
        state = commitEvents(root, id, state, events, { at, campaign: loaded.campaign });
        crashPoint('job:after-commit');
        publish(root, id, { type: 'state', view: viewOf(root, id, { ...loaded, state }, world) });
    }
    if (state.status === 'ending') {
        sealCampaign(root, id, { at });
        publish(root, id, { type: 'sealed', id });
    }
}

function narrationInput(loaded, world) {
    return { campaign: loaded.campaign, world, state: loaded.state, persona: readPersona(loaded.dir) };
}

// Rulings are sealed under the lock; the model narrates outside it, and the
// narrated events commit only when nothing moved the campaign meanwhile.
async function executeJob(job) {
    if (job.kind === 'opening') return executeOpening(job);
    if (job.kind === 'gm-adapt') return executeGmAdapt(job);
    const { root, id } = job;
    const narrator = await narratorFor(root);
    const jobContext = createStepContext({ directories: narrator?.directories ?? null });
    for (let pass = 0; pass < NARRATION_PASSES; pass += 1) {
        const prepared = await withLock(campaignLockKey(root, id), () => {
            if (job.abandoned) return null;
            if (pass === 0) crashPoint('job:start');
            if (!fs.existsSync(campaignDir(root, id))) return null;
            const loaded = loadCampaign(root, id);
            const world = readWorld(loaded.dir);
            const game = gameFor(loaded, world);
            const events = jobEvents(loaded.state, game);
            if (events === null) return null;
            const fault = jobFaults.get(job.kind);
            if (fault && fault.remaining > 0 && loaded.state.status === 'active') {
                fault.remaining -= 1;
                throw new Error(fault.code);
            }
            if (!narrator || !events.length || pass === NARRATION_PASSES - 1) {
                finishJob(root, id, loaded, world, events, game.at);
                return null;
            }
            return { loaded, world, game, events };
        });
        if (!prepared) return;
        const { loaded, world, game } = prepared;
        const narrated = await narrateJobEvents({
            loaded: narrationInput(loaded, world),
            events: prepared.events,
            gm: gmVoiceFor(loaded.campaign),
            binding: narrator.binding,
            generate: narrator.generate,
            orchestration: narrator.orchestration,
            jobContext,
            at: game.at,
        });
        const done = await withLock(campaignLockKey(root, id), () => {
            if (job.abandoned || !fs.existsSync(campaignDir(root, id))) return true;
            const fresh = loadCampaign(root, id);
            if (fresh.state.seq !== loaded.state.seq) return false;
            finishJob(root, id, fresh, world, narrated.events, game.at);
            return true;
        });
        if (done) return;
    }
}

function ensureOpeningJob(root, id) {
    if (!narratorSetting(root)) return;
    const key = `${streamKey(root, id)}:opening`;
    if (runner.liveFor(key)) return;
    runner.accept({ key, kind: 'opening', root, id, attempt: 1 });
}

// Swaps the template opening for the GM's, unless play has already moved on.
async function executeOpening(job) {
    const { root, id } = job;
    const narrator = await narratorFor(root);
    if (!narrator) return;
    const prepared = await withLock(campaignLockKey(root, id), () => {
        if (job.abandoned || !fs.existsSync(campaignDir(root, id))) return null;
        const loaded = loadCampaign(root, id);
        const { state } = loaded;
        if (state.status !== 'active' || state.turns?.length || state.opening?.source !== 'template') return null;
        const world = readWorld(loaded.dir);
        const events = [{ type: 'opening.narrated', turn: state.turn, data: { narration: state.opening.text, source: 'template' } }];
        return { loaded, world, game: gameFor(loaded, world), events };
    });
    if (!prepared) return;
    const { loaded, world, game } = prepared;
    const narrated = await narrateJobEvents({
        loaded: narrationInput(loaded, world),
        events: prepared.events,
        gm: gmVoiceFor(loaded.campaign),
        binding: narrator.binding,
        generate: narrator.generate,
        orchestration: narrator.orchestration,
        jobContext: createStepContext({ directories: narrator.directories ?? null }),
        at: game.at,
    });
    if (narrated.events[0]?.data?.source === 'template') return;
    await withLock(campaignLockKey(root, id), () => {
        if (job.abandoned || !fs.existsSync(campaignDir(root, id))) return;
        const fresh = loadCampaign(root, id);
        if (fresh.state.seq !== loaded.state.seq) return;
        const state = commitEvents(root, id, fresh.state, narrated.events, { at: game.at, campaign: fresh.campaign });
        publish(root, id, { type: 'state', view: viewOf(root, id, { ...fresh, state }, world) });
    });
}

function gmLockKey(root) {
    return `${root}:bk-gms`;
}

// Reads the copied card fields as data and replaces the fallback Voice Sheet.
// Without a model, or when both attempts fail, the fallback sheet stays.
async function executeGmAdapt(job) {
    const { root, gmId } = job;
    const pack = readGmPack(root, gmId);
    if (!pack || pack.status !== 'adapting') return;
    const source = readGmSource(root, gmId);
    const narrator = await narratorFor(root);
    let result = { voiceSource: 'fallback' };
    if (source && narrator) {
        const artifact = await runBkModelStep(createStepContext({ directories: narrator.directories ?? null }), {
            module: gmVoiceModule,
            ctx: { card: cardEvidence(source.fields ?? {}), fallback: pack.voiceSheet, name: pack.displayName },
            binding: narrator.binding,
            generate: narrator.generate,
            namespace: `bk-gm:${gmId}`,
        });
        result = { voiceSheet: gmVoiceModule.toDiff(artifact.value).voiceSheet, voiceSource: artifact.source };
    }
    await settleGm(root, gmId, result);
}

function settleGm(root, gmId, result) {
    return withLock(gmLockKey(root), () => {
        const pack = readGmPack(root, gmId);
        if (!pack || pack.status !== 'adapting') return;
        writeGmPack(root, { ...pack, ...result, status: 'ready' });
    });
}

async function handleJobFailure(job, error) {
    if (job.kind === 'opening') return;
    if (job.kind === 'gm-adapt') {
        await settleGm(job.root, job.gmId, { voiceSource: 'fallback' });
        return;
    }
    const { root, id } = job;
    await withLock(campaignLockKey(root, id), () => {
        if (!fs.existsSync(campaignDir(root, id))) return;
        const loaded = loadCampaign(root, id);
        const { state } = loaded;
        if (!needsJob(state)) return;
        if (state.status === 'active') {
            const world = readWorld(loaded.dir);
            const game = gameFor(loaded, world);
            const code = typeof error?.message === 'string' && /^[a-z_]{1,40}$/.test(error.message) ? error.message : 'job_failed';
            const events = tm.jobFailed(state, game, job.kind, code).events;
            const next = commitEvents(root, id, state, events, { at: game.at, campaign: loaded.campaign });
            publish(root, id, { type: 'state', view: viewOf(root, id, { ...loaded, state: next }, world) });
            if (next.phase === 'paused-error') return;
            ensureJob(root, id, next);
            return;
        }
        ensureJob(root, id, state);
    });
}

function staleState(error, root, id, loaded) {
    if (error instanceof PlayError && error.code === 'stale_seq') {
        error.state = viewOf(root, id, loaded).state;
    }
    return error;
}

// Runs one play command under the campaign lock: check, commit, then accept the job.
async function play(accountRoot, id, command, body) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => {
        const loaded = openLive(root, id);
        const world = readWorld(loaded.dir);
        const game = gameFor(loaded, world);
        let result;
        try {
            result = command(loaded.state, game, body);
        } catch (error) {
            throw staleState(error, root, id, loaded);
        }
        let state = loaded.state;
        if (result.events?.length) {
            state = commitEvents(root, id, state, result.events, { at: game.at, campaign: loaded.campaign });
        }
        const jobId = ensureJob(root, id, state) ?? runner.liveFor(streamKey(root, id))?.id ?? null;
        const view = viewOf(root, id, { ...loaded, state }, world);
        if (result.events?.length) publish(root, id, { type: 'state', view });
        return { result, view, jobId };
    });
}

export async function getCampaign(accountRoot, id) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => {
        const loaded = openLive(root, id);
        ensureJob(root, id, loaded.state);
        return viewOf(root, id, loaded);
    });
}

export async function choose(accountRoot, id, body) {
    const { result, view, jobId } = await play(accountRoot, id, tm.choose, body);
    const extra = result.battle ? { battle: result.battle } : {};
    return { status: 202, body: { seq: view.state.seq, ruling: result.ruling, duplicate: Boolean(result.duplicate), ...extra, state: view.state, jobId } };
}

function partyCommand(state, game, body) {
    if (state.status !== 'active') throw new PlayError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
    if (body.seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
    if (state.mode === 'battle' || state.phase !== 'awaiting-advance') {
        throw new PlayError(409, 'wrong_phase', 'The party can only change at an act break.');
    }
    const problem = partyChangeError(state.party, body.active);
    if (problem) throw new PlayError(problem.status, problem.code, problem.message);
    const same = canonicalJson(body.active) === canonicalJson(state.party.active);
    return { events: same ? [] : [{ type: 'party.changed', turn: state.turn, data: { active: [...body.active] } }] };
}

export async function setParty(accountRoot, id, body) {
    const { view } = await play(accountRoot, id, partyCommand, body);
    return { status: 200, body: { seq: view.state.seq, state: view.state } };
}

export async function getBattle(accountRoot, id) {
    const view = await getCampaign(accountRoot, id);
    if (view.state.mode !== 'battle' || !view.state.battle) {
        throw new PlayError(409, 'not_in_battle', 'There is no battle under way.');
    }
    return { seq: view.state.seq, battle: view.state.battle, choices: view.state.choices };
}

export async function reroll(accountRoot, id, body) {
    const { result, view, jobId } = await play(accountRoot, id, tm.reroll, body);
    return { status: 202, body: { seq: view.state.seq, duplicate: Boolean(result.duplicate), state: view.state, jobId } };
}

export async function advance(accountRoot, id, body) {
    const { view, jobId } = await play(accountRoot, id, tm.advance, body);
    return { status: 200, body: { seq: view.state.seq, state: view.state, jobId } };
}

export async function forfeit(accountRoot, id, body) {
    const { view, jobId } = await play(accountRoot, id, tm.forfeit, body);
    return { status: 202, body: { seq: view.state.seq, state: view.state, jobId } };
}

export async function resume(accountRoot, id, body) {
    const { view, jobId } = await play(accountRoot, id, tm.resume, body);
    return { status: 202, body: { seq: view.state.seq, state: view.state, jobId } };
}

function tableCommand(state, game, body) {
    if (state.status !== 'active') throw new PlayError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
    if (body.seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
    const table = { ...(state.table ?? {}) };
    for (const field of ['voice', 'art']) {
        if (body[field] !== undefined) table[field] = body[field];
    }
    const changed = canonicalJson(table) !== canonicalJson(state.table ?? {});
    return { events: changed ? [{ type: 'table.changed', turn: state.turn, data: { table } }] : [] };
}

export async function setTable(accountRoot, id, body) {
    const { view } = await play(accountRoot, id, tableCommand, body);
    return { status: 200, body: { seq: view.state.seq, state: view.state } };
}

export function sayCheck(body) {
    const { spoken, speechGuard } = checkSay(body.say);
    return { status: 200, body: { ok: true, spoken, speechGuard, maxChars: SPEECH_MAX_CHARS } };
}

export async function campaignTurns(accountRoot, id, { before = null, limit = 20 } = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => {
        const loaded = openLive(root, id);
        const turns = [];
        let state = null;
        for (const record of loaded.log.events) {
            state = reduce(state, record);
            if (record.type === 'turn.narrated' && state.turns?.length) turns.push(publicTurn(state.turns[state.turns.length - 1]));
        }
        const eligible = before === null ? turns : turns.filter(turn => turn.n < before);
        const page = eligible.slice(-limit);
        return { turns: page, more: eligible.length > page.length };
    });
}

function scenarioHash(scenario) {
    return sha256Hex(canonicalJson(scenario));
}

function campaignBudget(tier, lengthId) {
    const budget = tier.rerollsPerCampaign;
    if (budget === null || budget === undefined) return null;
    if (typeof budget === 'number') return budget;
    return budget[lengthId] ?? 0;
}

// Resolves a GM id to its pack: a house GM or an adapted character card.
async function gmPackFor(root, id) {
    const pack = housePackFor(id) ?? (CUSTOM_GM_PATTERN.test(id) ? readGmPack(root, id) : null);
    if (pack) return pack;
    throw new StoreError(400, 'unknown_gm', 'Choose a Game Master from the list.');
}

function gmJobKey(root, gmId) {
    return `${root}:bk-gm:${gmId}`;
}

function ensureGmJob(root, pack) {
    if (pack.status !== 'adapting') return null;
    const key = gmJobKey(root, pack.id);
    const live = runner.liveFor(key);
    if (live) return live.id;
    return runner.accept({ key, kind: 'gm-adapt', root, gmId: pack.id, attempt: 1 }).id;
}

// Restarts an interrupted adaptation whenever the pack is listed.
function gmView(root, pack) {
    return { ...publicPack(pack), jobId: ensureGmJob(root, pack) };
}

// Copies a character card into a custom GM and starts adapting its voice.
// The card is read once, server-side; only a short list of fields is kept.
export async function adaptGm(accountRoot, body, directories) {
    const root = await ready(accountRoot);
    if (!directories?.root) throw new StoreError(400, 'no_characters', 'This account has no characters to read.');
    return withLock(gmLockKey(root), async () => {
        const { pack, created } = await importCardGm(root, directories, body.avatar, {
            at: now(),
            listSprites: spriteListerOverride ?? listCharacterSprites,
        });
        const jobId = ensureGmJob(root, pack);
        return { status: created ? 202 : 200, body: { gm: { ...publicPack(pack), jobId }, copy: CUSTOM_GM_COPY } };
    });
}

export async function listGms(accountRoot) {
    const root = await ready(accountRoot);
    return {
        house: Object.values(HOUSE_GMS).map(publicPack),
        custom: listCustomGms(root).map(pack => gmView(root, pack)),
        defaultId: DEFAULT_GM_ID,
        copy: CUSTOM_GM_COPY,
    };
}

export async function getGm(accountRoot, gmId) {
    const root = await ready(accountRoot);
    const pack = await gmPackFor(root, gmId);
    return { gm: pack.kind === 'custom' ? gmView(root, pack) : publicPack(pack) };
}

// Absolute path of a copied portrait or sprite, or null.
export async function gmFile(accountRoot, gmId, file) {
    const root = await ready(accountRoot);
    if (!CUSTOM_GM_PATTERN.test(gmId)) return null;
    return gmFilePath(root, gmId, file);
}

// The GM frozen into the campaign at Begin (INV-14): later edits to a pack
// never reach a running campaign.
function gmSnapshot(pack, extra) {
    return {
        id: pack.id,
        kind: pack.kind,
        hash: packHash(pack),
        displayName: pack.displayName,
        pronouns: pack.pronouns,
        tagline: pack.tagline,
        voiceSheet: clone(pack.voiceSheet),
        avatarNpc: clone(pack.avatarNpc),
        sprites: clone(pack.sprites),
        frame: pack.frame ?? 'sprite',
        ...extra,
    };
}

export async function beginCampaign(accountRoot, body) {
    const root = await ready(accountRoot);
    const entry = SCENARIOS[body.scenarioId];
    if (!entry) throw new StoreError(404, 'unknown_scenario', 'No scenario has that id.');
    const tierId = body.tier ?? entry.scenario.recommendedTier;
    const lengthId = body.length ?? entry.scenario.length;
    const tier = TIERS[tierId];
    const length = LENGTHS[lengthId];
    if (!tier) throw new StoreError(400, 'bad_tier', 'Choose a difficulty from the list.');
    if (!length) throw new StoreError(400, 'bad_length', 'Choose a length from the list.');
    let sheet;
    try {
        sheet = buildCharacter(body.character, tierId);
    } catch (error) {
        if (error instanceof CharacterError) throw new StoreError(400, error.code, error.message);
        throw error;
    }
    const genre = genreFor(entry.scenario.genre);
    const signatureId = genre.mechanics?.signatureRule ?? 'none';
    let companion = body.companion ?? null;
    if (companion !== null && !GM_MEMBER_IDS.includes(companion)) {
        throw new StoreError(400, 'bad_companion', 'Choose Beau or Bella to join you, or no one.');
    }
    const powers = freezePowers(clampPowerSheet(body.powers ?? null, budgetFor(tierId), { genreId: entry.scenario.genre }));
    const gmPack = await gmPackFor(root, body.gm ?? DEFAULT_GM_ID);
    const inStory = body.gmInStory === true;
    // A house GM in the story also fights beside you; its fall in battle is its death in the story.
    if (inStory && companion === null && GM_MEMBER_IDS.includes(gmPack.id)) companion = gmPack.id;
    const at = now();
    return withLock(accountLockKey(root), async () => {
        const register = readRegister(root) ?? emptyRegister();
        if (countActive(register) >= MAX_ACTIVE_CAMPAIGNS) {
            throw new StoreError(409, 'too_many_active', `Finish or forfeit a campaign first: ${MAX_ACTIVE_CAMPAIGNS} can be open at once.`);
        }
        const world = clone(entry.world);
        const frozen = {
            ...rulesTerms(),
            ...rulesPromptTerms(),
            tier: tierId,
            length: lengthId,
            genre: entry.scenario.genre,
            secondaryGenre: entry.scenario.secondaryGenre ?? null,
            signature: signatureId,
            content: clone(entry.scenario.content),
            scenario: { id: entry.scenario.id, source: entry.scenario.source, hash: scenarioHash(entry.scenario) },
            gm: gmSnapshot(gmPack, { asNpc: inStory, companion }),
            battleRules: battleTerms(),
            powersHash: powers.hash,
            persona: null,
            lore: null,
            webSearch: false,
            limits: {
                rerollsPerTurn: tier.rerollsPerTurn,
                rerollsPerCampaign: campaignBudget(tier, lengthId),
                secondWinds: tier.secondWinds,
                turnCap: length.turnCap,
                speech: { maxChars: SPEECH_MAX_CHARS },
            },
        };
        const initialState = createInitialState({ sheet, world, tierId, lengthId });
        const created = createCampaign(root, { title: entry.scenario.title, frozen, world, initialState, at });
        return withLock(campaignLockKey(root, created.id), () => {
            const loaded = { dir: created.dir, campaign: created.campaign, state: created.state };
            const game = gameFor(loaded, world, at);
            const joined = beginEvents(created.state, game, { powers: body.powers ?? null, companion });
            if (inStory) joined.push({ type: 'avatar.joined', turn: 0, data: { avatar: createAvatar(frozen.gm, { tierId }) } });
            const opening = tm.openingEvents(tm.applyPreview(created.state, joined, at), game);
            const state = commitEvents(root, created.id, created.state, [...joined, ...opening], { at, campaign: created.campaign });
            ensureOpeningJob(root, created.id);
            const view = viewOf(root, created.id, { ...loaded, state }, world);
            return { status: 201, body: { campaignId: created.id, state: view.state, campaign: view } };
        });
    });
}

export async function overview(accountRoot) {
    const root = await ready(accountRoot);
    const register = readRegister(root) ?? emptyRegister();
    const rows = Object.entries(register.campaigns).map(([id, row]) => ({ id, ...row }));
    const visible = rows.filter(row => !row.removedFromDevice);
    return {
        active: visible.filter(row => row.status === 'active' || row.status === 'ending'),
        archivedCount: visible.filter(row => row.status === 'archived').length,
        limits: { maxActiveCampaigns: MAX_ACTIVE_CAMPAIGNS },
        scenarios: Object.values(SCENARIOS).map(({ scenario }) => ({
            id: scenario.id,
            title: scenario.title,
            pitch: scenario.pitch,
            genre: scenario.genre,
            length: scenario.length,
            recommendedTier: scenario.recommendedTier,
            cover: scenario.cover,
        })),
        gms: {
            house: Object.values(HOUSE_GMS).map(publicPack),
            custom: listCustomGms(root).map(pack => gmView(root, pack)),
            defaultId: DEFAULT_GM_ID,
            copy: CUSTOM_GM_COPY,
        },
    };
}

export function rules() {
    return {
        ...rulesTerms(),
        tiers: RULES_TABLES.TIERS,
        lengths: RULES_TABLES.LENGTHS,
        skills: RULES_TABLES.SKILLS,
        archetypes: Object.fromEntries(Object.entries(ARCHETYPES).map(([id, archetype]) => [id, { label: archetype.label }])),
        bands: RULES_TABLES.BANDS,
        statuses: RULES_TABLES.STATUSES,
        jobAttempts: JOB_ATTEMPTS,
    };
}

export const SETTINGS_DEFAULTS = Object.freeze({
    defaultTier: 'alley-cat',
    defaultLength: 'standard',
    showOdds: true,
    narrator: null,
    orchestration: 'auto',
});
export { ORCHESTRATION_MODES };

function readSettings(root) {
    const saved = readJson(settingsPath(root), SETTINGS_SCHEMA, { optional: true });
    return saved ?? { schema: SETTINGS_SCHEMA, revision: 0, values: { ...SETTINGS_DEFAULTS } };
}

export async function getSettings(accountRoot) {
    const root = await ready(accountRoot);
    const settings = readSettings(root);
    return { revision: settings.revision, values: { ...SETTINGS_DEFAULTS, ...settings.values } };
}

export async function putSettings(accountRoot, body) {
    const root = await ready(accountRoot);
    return withLock(accountLockKey(root), () => {
        const settings = readSettings(root);
        if (body.revision !== settings.revision) {
            throw new StoreError(409, 'settings_conflict', 'Settings changed somewhere else. Here are the latest.', {
                settings: { revision: settings.revision, values: { ...SETTINGS_DEFAULTS, ...settings.values } },
            });
        }
        const values = { ...SETTINGS_DEFAULTS, ...settings.values, ...body.patch };
        const next = { schema: SETTINGS_SCHEMA, revision: settings.revision + 1, values };
        writeJsonAtomic(settingsPath(root), next);
        return { revision: next.revision, values };
    });
}

function archivedRows(root) {
    const register = readRegister(root) ?? emptyRegister();
    return Object.entries(register.campaigns)
        .filter(([, row]) => row.status === 'archived' && !row.removedFromDevice)
        .map(([id, row]) => ({ id, ...row }))
        .sort((a, b) => String(b.endedAt ?? '').localeCompare(String(a.endedAt ?? '')) || a.id.localeCompare(b.id));
}

export async function listArchive(accountRoot, { cursor = 0, limit = 20 } = {}) {
    const root = await ready(accountRoot);
    const rows = archivedRows(root);
    const page = rows.slice(cursor, cursor + limit).map(row => ({
        id: row.id,
        title: row.title ?? null,
        tier: row.tier ?? null,
        length: row.length ?? null,
        turn: row.turn,
        startedAt: row.startedAt ?? null,
        endedAt: row.endedAt ?? null,
        ending: row.ending ?? null,
    }));
    const next = cursor + page.length;
    return { items: page, cursor: next < rows.length ? String(next) : null, total: rows.length };
}

function openArchive(root, id) {
    if (registerRow(root, id)?.status === 'removed') {
        throw new StoreError(410, 'campaign_removed', 'That chronicle was removed from this device.');
    }
    if (!fs.existsSync(archiveDir(root, id))) {
        throw new StoreError(404, 'not_found', 'No chronicle has that id.');
    }
    return readArchive(root, id);
}

export async function getArchive(accountRoot, id) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => {
        const { chronicle } = openArchive(root, id);
        const verification = verifyArchive(root, id);
        return { chronicle, verified: verification.verified, verification: verification.status, problems: verification.problems };
    });
}

export function chronicleText(chronicle) {
    const lines = [
        chronicle.title,
        `${chronicle.character?.name ?? 'Unknown'} - ${chronicle.difficulty}, ${chronicle.length}`,
        '',
    ];
    if (chronicle.opening?.text) lines.push(chronicle.opening.text, '');
    for (const turn of chronicle.turns ?? []) {
        lines.push(`Turn ${turn.n}`);
        if (turn.narration) lines.push(turn.narration);
        if (turn.roll !== null && turn.roll !== undefined) lines.push(`Rolled ${turn.roll} vs ${turn.target}: ${turn.outcome}`);
        lines.push('');
    }
    for (const battle of chronicle.battles ?? []) {
        lines.push(battleSummaryLine(battle));
    }
    if (chronicle.battles?.length) lines.push('');
    if (chronicle.party?.fallen?.length) {
        lines.push('The Fallen');
        for (const fallen of chronicle.party.fallen) lines.push(`${fallen.name}, turn ${fallen.turn}: ${fallen.cause}`);
        lines.push('');
    }
    if (chronicle.party?.parted?.length) {
        lines.push('Parted Ways');
        for (const parted of chronicle.party.parted) lines.push(`${parted.name}, turn ${parted.turn}: ${parted.reason}`);
        lines.push('');
    }
    if (chronicle.ending) lines.push(`${chronicle.ending.title}: ${chronicle.ending.cause ?? ''}`.trim());
    if (chronicle.epilogue?.text) lines.push('', chronicle.epilogue.text);
    if (chronicle.epitaph) lines.push('', chronicle.epitaph);
    return `${lines.join('\n').trim()}\n`;
}

export async function exportArchive(accountRoot, id, format = 'json') {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => {
        const { chronicle, seal } = openArchive(root, id);
        if (format === 'text') return { type: 'text/plain; charset=utf-8', filename: `${id}.txt`, body: chronicleText(chronicle) };
        return { type: 'application/json; charset=utf-8', filename: `${id}.json`, body: `${JSON.stringify({ chronicle, seal }, null, 2)}\n` };
    });
}

// The one way to delete a chronicle: the player types its title, and a tombstone stays.
export async function removeArchive(accountRoot, id, body) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => withLock(accountLockKey(root), () => {
        const { chronicle } = openArchive(root, id);
        if (body.confirm !== chronicle.title) {
            throw new StoreError(400, 'confirm_mismatch', 'Type the chronicle title exactly to remove it.');
        }
        fs.rmSync(archiveDir(root, id), { recursive: true, force: true });
        const register = readRegister(root) ?? emptyRegister();
        const row = tombstone(register, id, { at: now() });
        writeRegister(root, register);
        return { removed: true, id, tombstone: row };
    }));
}

// Test hooks: these never run in normal play.
export const testing = Object.freeze({
    runner,
    failJobs(kind, count, code = 'job_failed') {
        jobFaults.set(kind, { remaining: count, code });
    },
    clearFaults() {
        jobFaults.clear();
    },
    // Narrates with a scripted provider: { binding, generate, orchestration }; null restores settings.
    setNarrator(narrator) {
        narratorOverride = narrator ? { directories: null, orchestration: 'auto', ...narrator } : null;
    },
    // Lists a card's expression sprites without the protected media store.
    setSpriteLister(lister) {
        spriteListerOverride = lister;
    },
    idle() {
        return runner.idle();
    },
    // Forgets in-memory jobs and recovery, as a restarted server would.
    restart() {
        runner.reset();
        resetRecoveryMemo();
        jobFaults.clear();
    },
});
