import fs from 'node:fs';

import { canonicalJson, clone, sha256Hex } from '../rules/canonical.js';
import { pairedRoll, rollFor, seedCommitFor } from '../rules/dice.js';
import { authoredEnding, writtenEnding } from '../rules/endings.js';
import { routeStory } from '../rules/routes.js';
import { RULES_HASH, RULES_VERSION } from '../rules/version.js';
import { commitEvents, frozenHash, loadCampaign, readWorld, syncRegisterRow } from './campaign-store.js';
import { crashPoint } from './crash-points.js';
import { appendBatch, buildBatch, genesisHash, readLog } from './events.js';
import { fsyncDirectory, readJson, writeFileAtomic } from './files.js';
import { StoreError, archiveDir, archiveRoot, assertCampaignId, campaignDir, campaignFile, campaignsDir } from './paths.js';
import { publicLines, publicSheet, publicTurn } from './public.js';
import { publicStageProp } from '../stage-prop-html.js';
import { reduce } from './reducer.js';
import { CAMPAIGN_SCHEMA, CHRONICLE_SCHEMA, SEAL_SCHEMA, WORLD_SCHEMA } from './schemas.js';
import { campaignSeed, verifySealSignature, signSeal } from './secret.js';
import { eventsPath, writeState } from './state.js';

// Files whose exact bytes the seal pins, so any edit to an archive shows up
// as Altered even when it keeps the JSON meaning (spacing, key order).
const PINNED_FILES = ['events.jsonl', 'campaign.json', 'world.json', 'chronicle.json'];
const SEAL_FIELDS = ['campaignId', 'chronicleHash', 'eventCount', 'files', 'headHash', 'rulesHash', 'rulesVersion', 'schema', 'sealedAt', 'seedCommit', 'seedReveal', 'signature'].join(',');

function jsonText(value) {
    return `${JSON.stringify(value, null, 2)}\n`;
}

function fileHash(dir, name) {
    return sha256Hex(fs.readFileSync(campaignFile(dir, name)));
}

/**
 * The plain epilogue used when no narrator is available. The turn machine
 * passes its own builder; this one only needs the ending and the sheet.
 */
export function defaultEpilogue(state, world) {
    const name = state.sheet?.name || 'The cat';
    const ending = state.ending ?? {};
    const title = ending.title || 'The end';
    const written = writtenEnding(state, world);
    return {
        text: written ?? authoredEnding(state, world) ?? `${name}'s story ends here: ${title}.${ending.cause ? ` ${ending.cause}.` : ''}`,
        source: written ? 'script' : 'template',
        epitaph: `${name}, turn ${ending.turn ?? state.turn}.`,
    };
}

function summaryFor(state, turns) {
    const counters = state.counters ?? {};
    return {
        turns,
        criticalFailures: counters.criticalFailures ?? 0,
        criticalSuccesses: counters.criticalSuccesses ?? 0,
        rerollsUsed: counters.rerollsUsed ?? 0,
        secondWindsUsed: counters.secondWindsUsed ?? 0,
        scars: state.sheet?.scars?.length ?? 0,
        doomFinal: state.clocks?.doom?.now ?? 0,
        fallbackTurns: counters.fallbackTurns ?? 0,
    };
}

function chronicleParty(party) {
    const members = party?.members ?? {};
    const ids = [...(party?.active ?? []), ...(party?.reserve ?? [])];
    return {
        members: ids.filter(id => members[id]).map(id => ({
            id,
            name: members[id].name,
            role: members[id].role,
            injuries: members[id].injuries?.length ?? 0,
            loyalty: members[id].loyalty,
        })),
        fallen: (party?.fallen ?? []).map(entry => ({ ...entry })),
        parted: (party?.parted ?? []).map(entry => ({ ...entry })),
    };
}

function freezeChronicleAssets(assets) {
    if (!assets || typeof assets !== 'object') return {};
    const out = {};
    for (const slot of Object.keys(assets).sort()) {
        const entry = assets[slot];
        if (!entry || typeof entry !== 'object' || !entry.assetId) continue;
        out[slot] = {
            assetId: String(entry.assetId),
            url: String(entry.url ?? ''),
            kind: entry.kind === 'sprite' ? 'sprite' : 'background',
            source: entry.source === 'qig' ? 'qig' : 'upload',
            focalX: Number.isFinite(Number(entry.focalX)) ? Number(entry.focalX) : 50,
            focalY: Number.isFinite(Number(entry.focalY)) ? Number(entry.focalY) : 50,
            cutout: Boolean(entry.cutout),
            label: String(entry.label ?? ''),
            model: entry.model ? String(entry.model) : null,
            sha256: String(entry.sha256 ?? ''),
            createdAt: entry.createdAt ?? null,
        };
    }
    return out;
}

/**
 * Replays the whole log to recover every turn (state keeps only the last 30)
 * and builds the chronicle from what the log says, nothing else.
 */
export function buildChronicle({ campaign, world, records, seedReveal, persona = null }) {
    let state = null;
    const turns = [];
    let sawPersonaVoiceOn = false;
    let sawPersonaVoiceOff = false;
    for (const record of records) {
        if (record.type === 'campaign.begun') {
            if (Array.isArray(record.data?.prefixTurns)) {
                for (const prefixTurn of record.data.prefixTurns) {
                    const pt = publicTurn(prefixTurn, record.data.state);
                    turns.push(pt);
                    if (pt.writeForPlayer) sawPersonaVoiceOn = true;
                    else sawPersonaVoiceOff = true;
                }
            }
        }
        state = reduce(state, record);
        if (record.type === 'turn.narrated' && state.turns?.length) {
            const narratedTurn = publicTurn(state.turns[state.turns.length - 1], state);
            turns.push(narratedTurn);
            if (narratedTurn.writeForPlayer) sawPersonaVoiceOn = true;
            else sawPersonaVoiceOff = true;
        }
    }
    if (!state) {
        throw new StoreError(500, 'empty_log', 'The campaign log is empty.');
    }
    const personaVoice = sawPersonaVoiceOn && sawPersonaVoiceOff
        ? 'mixed'
        : (sawPersonaVoiceOn ? 'on' : (sawPersonaVoiceOff ? 'off' : (state.table?.writeForPlayer ? 'on' : 'off')));
    const frozen = campaign.frozen ?? {};
    const ending = state.ending ?? {};
    const personaName = String(persona?.name ?? state.sheet?.name ?? '').trim();
    const personaSummary = personaName ? {
        name: personaName,
        title: String(persona?.title ?? '').trim(),
        pronouns: String(persona?.pronouns ?? '').trim(),
    } : null;
    const story = routeStory(state, world);
    const effectiveLength = state.lengthOverride ?? state.lengthId ?? frozen.length ?? null;
    return {
        schema: CHRONICLE_SCHEMA,
        campaignId: campaign.id,
        title: campaign.title,
        scenario: frozen.scenario ? { id: frozen.scenario.id ?? null, source: frozen.scenario.source ?? null } : null,
        gm: frozen.gm ? { id: frozen.gm.id ?? null, kind: frozen.gm.kind ?? null, displayName: frozen.gm.displayName ?? null } : null,
        ...(personaSummary ? { persona: personaSummary } : {}),
        genre: frozen.genre ?? null,
        difficulty: frozen.tier ?? state.tierId ?? null,
        ...(frozen.tier === 'ironcat' && frozen.origin?.continuedFromSave === true ? { tierDisplayLabel: 'Ironcat · Continued from save' } : {}),
        ...(frozen.origin ? { origin: clone(frozen.origin) } : {}),
        ...(state.closure ? { closure: state.closure } : {}),
        length: effectiveLength,
        ...(frozen.length && effectiveLength && effectiveLength !== frozen.length ? { startingLength: frozen.length } : {}),
        startedAt: campaign.createdAt ?? null,
        endedAt: state.sealedAt ?? ending.at ?? null,
        world: { title: world?.public?.title ?? '', pitch: world?.public?.pitch ?? '' },
        character: publicSheet(state.sheet),
        ending: {
            class: ending.class ?? null,
            id: ending.id ?? null,
            title: ending.title ?? '',
            cause: ending.cause ?? '',
            turn: ending.turn ?? null,
            ...(frozen.storyGenders ? { quiet: true } : {}),
            ...(story ? { story } : {}),
        },
        // Every completed turn counts once, rolled or not, inherited prefix included.
        summary: summaryFor(state, turns.length),
        opening: state.opening ? {
            text: state.opening.text,
            source: state.opening.source,
            ...(publicLines(state.opening.lines) ? { lines: publicLines(state.opening.lines) } : {}),
            ...(publicStageProp(state.opening.prop) ? { prop: publicStageProp(state.opening.prop) } : {}),
        } : null,
        turns,
        powers: (state.powers?.cards ?? []).map(card => ({ id: card.id, name: card.name, kind: card.kind, band: card.band, source: card.source })),
        battles: (state.battles ?? []).map(battle => ({ ...battle })),
        party: chronicleParty(state.party),
        assets: freezeChronicleAssets(state.assets),
        epilogue: state.epilogue ? {
            text: state.epilogue.text,
            source: state.epilogue.source,
            ...(publicLines(state.epilogue.lines) ? { lines: publicLines(state.epilogue.lines) } : {}),
            ...(state.epilogue.notice ? { notice: clone(state.epilogue.notice) } : {}),
        } : null,
        epitaph: state.epilogue?.epitaph ?? '',
        customPrompt: typeof state.table?.customPrompt === 'string' ? state.table.customPrompt : '',
        ...(typeof state.table?.useArtPacks === 'boolean' ? { useArtPacks: state.table.useArtPacks } : {}),
        rulesMeta: {
            rulesVersion: frozen.rulesVersion ?? RULES_VERSION,
            rulesHash: frozen.rulesHash ?? RULES_HASH,
            rulesPromptVersion: frozen.rulesPromptVersion ?? null,
            rulesPromptHash: frozen.rulesPromptHash ?? null,
            hardRulesLocked: true,
            personaVoice,
            limits: frozen.limits ? clone(frozen.limits) : null,
        },
        seal: {
            headHash: state.headHash,
            seedCommit: frozen.seedCommit ?? null,
            seedReveal,
            rulesVersion: frozen.rulesVersion ?? RULES_VERSION,
            rulesHash: frozen.rulesHash ?? RULES_HASH,
        },
    };
}

function appendSealedEvent(dir, id, state, at) {
    const batch = buildBatch({
        head: { seq: state.seq, hash: state.headHash ?? genesisHash(id) },
        at,
        events: [{ type: 'campaign.sealed', turn: state.turn, data: { sealedAt: at } }],
    });
    let next = state;
    for (const record of batch.records) {
        next = reduce(next, record);
    }
    appendBatch(eventsPath(dir), batch);
    writeState(dir, next);
    return next;
}

/**
 * Seals an ended campaign: epilogue (template when none), campaign.sealed in
 * the log, chronicle.json and seal.json inside the folder, then one rename
 * from campaigns/ to archive/. Every step can be re-run after a crash and
 * produces the same bytes, so recovery calls this again to finish the job.
 */
export function sealCampaign(root, id, { at = new Date().toISOString(), shadowDir, epilogueFor = defaultEpilogue } = {}) {
    assertCampaignId(id);
    const finalDir = archiveDir(root, id);
    if (fs.existsSync(finalDir) && !fs.existsSync(campaignDir(root, id))) {
        throw new StoreError(409, 'campaign_sealed', 'This campaign is already sealed.');
    }
    if (fs.existsSync(finalDir)) {
        throw new StoreError(409, 'archive_exists', 'An archive with this id already exists.');
    }
    const loaded = loadCampaign(root, id);
    const { dir, campaign } = loaded;
    let { state } = loaded;
    if (state.status === 'active') {
        throw new StoreError(409, 'not_ending', 'This campaign has not ended.');
    }
    if (state.status === 'ending' && !state.epilogue) {
        const epilogue = epilogueFor(state, readWorld(dir));
        state = commitEvents(root, id, state, [{
            type: 'epilogue.narrated',
            turn: state.turn,
            data: { text: String(epilogue.text ?? ''), source: epilogue.source ?? 'template', epitaph: String(epilogue.epitaph ?? '') },
        }], { at, campaign, shadowDir });
        crashPoint('seal:after-epilogue');
    }
    if (state.status !== 'archived') {
        state = appendSealedEvent(dir, id, state, at);
        crashPoint('seal:after-event');
    }

    const seedReveal = campaignSeed(dir);
    const log = readLog(eventsPath(dir), id);
    const chronicle = buildChronicle({ campaign, world: readWorld(dir), records: log.events, seedReveal, persona: loaded.persona ?? null });
    const chronicleText = jsonText(chronicle);
    writeFileAtomic(campaignFile(dir, 'chronicle.json'), chronicleText);
    crashPoint('seal:after-chronicle');

    const chronicleHash = sha256Hex(chronicleText);
    const files = {};
    for (const name of PINNED_FILES) {
        files[name] = fileHash(dir, name);
    }
    const seal = {
        schema: SEAL_SCHEMA,
        campaignId: id,
        headHash: log.head.hash,
        eventCount: log.eventCount,
        seedReveal,
        seedCommit: campaign.frozen?.seedCommit ?? null,
        rulesVersion: chronicle.seal.rulesVersion,
        rulesHash: chronicle.seal.rulesHash,
        chronicleHash,
        files,
        sealedAt: state.sealedAt ?? at,
        signature: signSeal(dir, log.head.hash, chronicleHash),
    };
    writeFileAtomic(campaignFile(dir, 'seal.json'), jsonText(seal));
    crashPoint('seal:before-rename');

    fs.mkdirSync(archiveRoot(root), { recursive: true });
    fs.renameSync(dir, finalDir);
    fsyncDirectory(campaignsDir(root));
    fsyncDirectory(archiveRoot(root));
    crashPoint('seal:after-rename');
    syncRegisterRow(root, id, state, campaign, { shadowDir });
    return { id, dir: finalDir, state, chronicle, seal };
}

/** True when the live folder holds a log that has ended but is not archived. */
export function needsSealing(state) {
    return state?.status === 'archived' || (state?.status === 'ending' && !state?.pending?.jobId && !!state?.epilogue);
}

function readRaw(dir, name) {
    try {
        return fs.readFileSync(campaignFile(dir, name), 'utf8');
    } catch {
        return null;
    }
}

/**
 * Checks an archive end to end and reports Verified or Altered with the
 * reasons. Any changed byte in the pinned files, the log chain, the seal, the
 * seed commitment or a single roll marks it Altered.
 */
export function verifyArchive(root, id) {
    assertCampaignId(id);
    const dir = archiveDir(root, id);
    if (!fs.existsSync(dir)) {
        throw new StoreError(404, 'not_found', 'That archive does not exist.');
    }
    const problems = [];
    const add = (code) => {
        if (!problems.includes(code)) {
            problems.push(code);
        }
    };

    const sealText = readRaw(dir, 'seal.json');
    let seal = null;
    try {
        seal = sealText === null ? null : JSON.parse(sealText);
    } catch {
        seal = null;
    }
    if (!seal || seal.schema !== SEAL_SCHEMA) {
        return { verified: false, status: 'altered', problems: ['seal_missing'] };
    }
    if (jsonText(seal) !== sealText) {
        add('seal_bytes');
    }
    if (Object.keys(seal).sort().join(',') !== SEAL_FIELDS) {
        add('seal_fields');
    }
    if (seal.campaignId !== id) {
        add('seal_campaign');
    }

    for (const name of PINNED_FILES) {
        const raw = readRaw(dir, name);
        if (raw === null || sha256Hex(raw) !== seal.files?.[name]) {
            add(`file_hash:${name}`);
        }
    }

    let log = null;
    try {
        log = readLog(eventsPath(dir), id, { tolerateTamper: true });
    } catch {
        add('log_unreadable');
    }
    let campaign = null;
    let world = null;
    try {
        campaign = readJson(campaignFile(dir, 'campaign.json'), CAMPAIGN_SCHEMA);
        world = readJson(campaignFile(dir, 'world.json'), WORLD_SCHEMA);
    } catch {
        add('meta_unreadable');
    }

    if (log) {
        if (log.tampered) {
            add('chain_broken');
        }
        if (log.tornBytes > 0) {
            add('log_torn');
        }
        const lastEvent = [...log.events].reverse().find(record => record.type !== 'batch.end');
        if (!lastEvent || lastEvent.type !== 'campaign.sealed') {
            add('not_sealed');
        } else if (lastEvent.data?.sealedAt !== seal.sealedAt) {
            add('sealed_at');
        }
        if (seal.headHash !== log.head.hash || seal.eventCount !== log.eventCount) {
            add('head_mismatch');
        }
        const begun = log.events.find(record => record.type === 'campaign.begun');
        const seedOk = typeof seal.seedReveal === 'string' && /^[0-9a-f]{64}$/.test(seal.seedReveal);
        const commit = seedOk ? seedCommitFor(seal.seedReveal) : null;
        if (!seedOk || commit !== seal.seedCommit || commit !== begun?.data?.seedCommit || commit !== campaign?.frozen?.seedCommit) {
            add('seed_commit');
        }
        if (campaign && begun?.data?.frozenHash !== frozenHash(campaign.frozen)) {
            add('frozen_altered');
        }
        if (seedOk && !log.tampered) {
            for (const record of log.events) {
                if (record.type !== 'roll.resolved') {
                    continue;
                }
                if (record.data?.familyDraw === true) {
                    const roll = record.data?.roll;
                    if (!Number.isInteger(roll) || roll < 1 || roll > 100) {
                        add('roll_mismatch');
                        break;
                    }
                    continue;
                }
                const turn = record.data?.turn ?? record.turn;
                const slot = record.data?.slot ?? 'check';
                let expected = null;
                try {
                    expected = pairedRoll(record.data?.pair, slot, draw => rollFor(seal.seedReveal, id, turn, draw));
                } catch {
                    expected = null;
                }
                if (expected !== record.data?.roll) {
                    add('roll_mismatch');
                    break;
                }
            }
        }
        if (campaign && world && seedOk && !log.tampered) {
            const chronicleText = readRaw(dir, 'chronicle.json');
            try {
                const rebuilt = buildChronicle({ campaign, world, records: log.events, seedReveal: seal.seedReveal });
                if (chronicleText === null || canonicalJson(JSON.parse(chronicleText)) !== canonicalJson(rebuilt)) {
                    add('chronicle_mismatch');
                }
            } catch {
                add('chronicle_mismatch');
            }
        }
    }

    const chronicleText = readRaw(dir, 'chronicle.json');
    if (chronicleText === null || sha256Hex(chronicleText) !== seal.chronicleHash) {
        add('chronicle_hash');
    }
    let signatureOk = false;
    try {
        signatureOk = verifySealSignature(dir, seal.headHash, seal.chronicleHash, seal.signature);
    } catch {
        signatureOk = false;
    }
    if (!signatureOk) {
        add('signature');
    }
    if (seal.rulesVersion !== (campaign?.frozen?.rulesVersion ?? RULES_VERSION) || seal.rulesHash !== (campaign?.frozen?.rulesHash ?? RULES_HASH)) {
        add('rules_terms');
    }

    const verified = problems.length === 0;
    return { verified, status: verified ? 'verified' : 'altered', problems };
}

/** Reads an archived chronicle and its seal without checking them. */
export function readArchive(root, id) {
    assertCampaignId(id);
    const dir = archiveDir(root, id);
    if (!fs.existsSync(dir)) {
        throw new StoreError(404, 'not_found', 'That archive does not exist.');
    }
    const chronicle = readJson(campaignFile(dir, 'chronicle.json'), CHRONICLE_SCHEMA);
    const seal = readJson(campaignFile(dir, 'seal.json'), SEAL_SCHEMA);
    return { dir, chronicle: clone(chronicle), seal: clone(seal) };
}
