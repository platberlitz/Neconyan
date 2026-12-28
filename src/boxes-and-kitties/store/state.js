import { clone } from '../rules/canonical.js';
import { emptyParty } from '../rules/party.js';
import { DISPOSITIONS, DISPOSITION_MIN, LENGTHS, TIERS } from '../rules/tables/v1.js';
import { normaliseProseSettings } from '../prompts/banned-names.js';
import { normaliseStorySettings } from '../prompts/story-controls.js';
import { normaliseTropeGuardSettings } from '../prompts/trope-guard.js';
import { normaliseAutoArtSettings } from '../art/qig.js';
import { personaModeOf } from '../narrative-policy.js';
import { crashPoint } from './crash-points.js';
import { readLog, truncateTorn } from './events.js';
import { readJson, writeJsonAtomic } from './files.js';
import { StoreError, campaignFile } from './paths.js';
import { STATE_SCHEMA, reduceAll } from './reducer.js';
import { needsStoryBackfill } from './story-so-far.js';

export { STATE_SCHEMA };

export function dispositionValue(word) {
    if (Number.isInteger(word)) {
        return word;
    }
    const index = DISPOSITIONS.indexOf(String(word ?? 'neutral'));
    return index === -1 ? 0 : index + DISPOSITION_MIN;
}

export function dispositionWord(value) {
    const index = Number(value) - DISPOSITION_MIN;
    return DISPOSITIONS[Math.min(DISPOSITIONS.length - 1, Math.max(0, index))] ?? 'neutral';
}

/**
 * The state a campaign starts with. It is logged whole inside campaign.begun,
 * so every later state can be rebuilt from the log alone.
 */
export function createInitialState({ sheet, world, tierId, lengthId, customPrompt = '', writeForPlayer = false, personaMode = null, prose = null, tropeGuard = null, story = null, useArtPacks = true, matchGmOutfitToGenre = true, autoArt = null }) {
    const tier = TIERS[tierId];
    const length = LENGTHS[lengthId];
    if (!tier || !length) {
        throw new StoreError(400, 'bad_terms', 'Unknown difficulty or length.');
    }
    const sealed = world?.sealed ?? {};
    const locations = sealed.locations ?? [];
    const start = locations.find(place => place.id === sealed.start) ?? locations[0] ?? { id: 'start', name: 'Start' };
    const cast = sealed.cast ?? [];
    const firstAct = (sealed.acts ?? []).find(act => act.n === 1);
    const npcs = {};
    for (const member of cast) {
        npcs[member.id] = {
            alive: true,
            disposition: dispositionValue(member.disposition),
            health: Number.isInteger(member.health) ? member.health : null,
        };
    }
    return {
        schema: STATE_SCHEMA,
        seq: 0,
        headHash: null,
        eventCount: 0,
        status: 'active',
        tierId,
        lengthId,
        turn: 1,
        act: 1,
        phase: 'awaiting-choice',
        sheet: clone(sheet),
        clocks: {
            doom: { now: tier.startDoom, max: length.doomMax },
            objective: { now: 0, max: firstAct?.objectiveSegments ?? length.objectiveSegments },
            extra: { actTurns: 0, calamitiesUsed: [], skillsUsed: {}, timeCritAct: null },
        },
        scene: {
            title: start.name ?? start.id,
            location: start.id,
            npcsPresent: cast.filter(member => (member.location ?? start.id) === start.id).map(member => member.id),
            npcExpressions: {},
            artCue: null,
        },
        npcs,
        flags: {},
        revealedFacts: [],
        journal: [],
        choices: {
            set: 0,
            source: null,
            finale: false,
            turnRerollsUsed: 0,
            campaignRerollsUsed: 0,
            offered: [],
            burned: [],
        },
        pending: null,
        current: null,
        advance: null,
        ending: null,
        epilogue: null,
        opening: null,
        summary: { text: '', throughTurn: 0 },
        table: {
            voice: null,
            art: null,
            useArtPacks: useArtPacks !== false,
            matchGmOutfitToGenre: matchGmOutfitToGenre !== false,
            gmOutfitChoice: null,
            autoArt: normaliseAutoArtSettings(autoArt),
            customPrompt: typeof customPrompt === 'string' ? customPrompt : '',
            writeForPlayer: personaModeOf({ personaMode, writeForPlayer }) !== 'off',
            personaMode: personaModeOf({ personaMode, writeForPlayer }),
            prose: normaliseProseSettings(prose),
            tropeGuard: normaliseTropeGuardSettings(tropeGuard),
            story: normaliseStorySettings(story),
        },
        promptCache: {},
        meta: { usage: {} },
        counters: { criticalFailures: 0, criticalSuccesses: 0, rerollsUsed: 0, secondWindsUsed: 0, fallbackTurns: 0 },
        turns: [],
        turnSets: [],
        mode: 'exploration',
        ...(sealed.noFights ? { noFights: true } : {}),
        battle: null,
        battles: [],
        party: emptyParty(),
        powers: null,
    };
}

export function statePath(dir) {
    return campaignFile(dir, 'state.json');
}

export function eventsPath(dir) {
    return campaignFile(dir, 'events.jsonl');
}

export function writeState(dir, state) {
    crashPoint('state:before');
    writeJsonAtomic(statePath(dir), state);
    crashPoint('state:after');
    return state;
}

function matchesLog(state, log) {
    return !!state
        && state.seq === log.head.seq
        && state.headHash === log.head.hash
        && state.eventCount === log.eventCount;
}

/**
 * Loads a campaign's state, repairing it from the log when a crash left the
 * two apart: a torn trailing batch is cut off and a stale state.json is
 * rebuilt with the pure reducer. The job id is not logged, so a rebuilt state
 * keeps the saved one only when the saved state is current.
 */
export function loadState(dir, campaignId, { repair = true } = {}) {
    const file = eventsPath(dir);
    const log = readLog(file, campaignId);
    let truncated = false;
    if (repair) {
        truncated = truncateTorn(file, log);
    }
    if (log.eventCount === 0) {
        throw new StoreError(404, 'not_found', 'That campaign has no saved events.');
    }
    let saved = null;
    try {
        saved = readJson(statePath(dir), STATE_SCHEMA, { optional: true });
    } catch (error) {
        // state.json is only a cache of the verified log: a damaged copy is rebuilt.
        if (error?.code !== 'bad_json') throw error;
    }
    // A campaign saved before the Story so far was written is replayed once so
    // the turns that left the kept window come back into it.
    if (matchesLog(saved, log) && !needsStoryBackfill(saved, log.events)) {
        return { state: saved, log, rebuilt: false, truncated };
    }
    const state = reduceAll(log.events);
    if (repair) {
        writeJsonAtomic(statePath(dir), state);
    }
    return { state, log, rebuilt: true, truncated };
}

export function rebuildState(records) {
    return reduceAll(records);
}

/** The state with fields the log does not carry removed, for comparisons. */
export function comparableState(state) {
    const copy = clone(state);
    if (copy.pending) {
        copy.pending.jobId = null;
    }
    return copy;
}
