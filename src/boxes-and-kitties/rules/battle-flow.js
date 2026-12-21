import { actCompletes, advanceOffers } from './arc.js';
import { buildDeck } from './battle-deck.js';
import { publicCheck } from './check-record.js';
import { SCAR_MAX_HEALTH_COST } from './constants.js';
import { battleTurns, createBattle, encounterById, encounterFor, encounterTie, PC_ID, resolveRound, scarCost } from './battle.js';
import { evaluateEnding } from './endings.js';
import { frameFor } from './frames.js';
import { allyMember, gmMember, GM_MEMBER_IDS } from './party.js';
import { PlayError } from './play-error.js';
import { budgetFor, clampPowerSheet, freezePowers } from './powers.js';
import { applyPreview, event } from './preview.js';
import { rewardAllyEvents, starterMembers } from './recruits.js';
import { battleTemplate } from '../templates/battle-narration.js';
import { MAX_ACTIVE_MEMBERS, STANCES } from './tables/battle-v1.js';

const LEAD_ROLES = Object.freeze(['striker', 'support', 'controller']);

const SCAR_GROUPS = Object.freeze({ health: 'combat', resolve: 'social' });

// draws collects every newly made battle draw so the batch can carry it.
function rollCtx(state, game) {
    return { seed: game.seed, campaignId: game.campaignId, turn: state.turn, committedDraws: game.committedDraws ?? null, draws: {}, adventure: state.adventure ?? null };
}

function withDraws(data, ctx) {
    return Object.keys(ctx.draws).length ? { ...data, draws: ctx.draws } : data;
}

/**
 * Events that set up the party and the frozen power sheet at Begin (spec 14.9, 14.11).
 * The sheet is clamped and hashed once here and never changes afterwards (INV-20).
 */
export function beginEvents(state, game, { powers = null, frozenPowers = null, companion = null, leads = [] } = {}) {
    const genreId = game.genreId ?? 'cosmic-horror';
    const frozen = frozenPowers ?? freezePowers(clampPowerSheet(powers, budgetFor(game.tierId), { genreId }));
    const events = [event('powers.frozen', state.turn, {
        powersHash: frozen.hash,
        cardIds: frozen.cards.map(card => card.id),
        cards: frozen.cards,
        budget: frozen.budget,
        notes: frozen.notes,
    })];
    const members = [];
    if (companion) {
        if (!GM_MEMBER_IDS.includes(companion)) throw new TypeError(`Unknown companion: ${companion}`);
        members.push(gmMember(companion, { tierId: game.tierId, genreId }));
    }
    // The player's chosen main characters travel from turn one, ahead of the world's own starters.
    // All main characters join on turn one: the first three enter the active battle line and the rest wait at camp.
    leads.forEach((lead, index) => members.push(allyMember({ id: lead.id, castId: lead.castId ?? lead.id, name: lead.name, role: LEAD_ROLES[index % LEAD_ROLES.length] }, { tierId: game.tierId, genreId })));
    members.push(...starterMembers(game.world, { tierId: game.tierId, genreId }));
    const seenIds = new Set();
    for (const member of members) {
        const dedupKey = member.npcId || member.id;
        if (seenIds.has(member.id) || (dedupKey && seenIds.has(dedupKey))) continue;
        seenIds.add(member.id);
        if (dedupKey) seenIds.add(dedupKey);
        events.push(event('ally.joined', state.turn, { member, from: 'start' }));
    }
    return events;
}

/**
 * The opt-in choice that starts an encounter waiting at this place. It rides
 * beside the exploration set, never inside it, so the set stays as sealed.
 */
export function encounterChoice(state, game, set) {
    if (state.mode === 'battle') return null;
    const encounter = encounterFor(game.world, state);
    if (!encounter) return null;
    const title = encounter.title || encounter.id;
    return {
        id: `t${state.turn}s${set}e0`,
        text: encounter.prompt || `Stand and face ${title}`,
        kind: 'encounter',
        encounterId: encounter.id,
        frame: frameFor(encounter.frame || 'fight', game.genreId ?? 'cosmic-horror'),
        skill: null,
        band: null,
        risk: encounter.risk || 'high',
        stakes: [],
        reward: [],
        target: null,
        chance: null,
        modifiers: [],
    };
}

/** The battle deck for the current round as a choices.offered event. */
export function battleOffer(state, game, set = 0) {
    const battle = state.battle;
    const ctx = { ...rollCtx(state, game), set };
    const choices = buildDeck(battle, { sheet: state.sheet, tierId: game.tierId, ctx });
    return event('choices.offered', state.turn, withDraws({
        turn: state.turn,
        set,
        source: 'battle',
        finale: false,
        choices,
        battleDeck: { set, situationalBurned: [...(battle.deck?.situationalBurned ?? [])] },
    }, ctx));
}

/**
 * Checks the optional stances map sent with a battle choice.
 * @returns {Record<string, string>}
 */
export function checkStances(state, stances) {
    if (stances === undefined || stances === null) return {};
    if (typeof stances !== 'object' || Array.isArray(stances)) {
        throw new PlayError(400, 'bad_stance', 'Stances must name party members.');
    }
    const entries = Object.entries(stances);
    if (!entries.length) return {};
    if (state.mode !== 'battle' || !state.battle) {
        throw new PlayError(409, 'not_in_battle', 'There is no battle under way.');
    }
    if (entries.length > MAX_ACTIVE_MEMBERS) {
        throw new PlayError(400, 'bad_stance', 'Stances must name party members.');
    }
    for (const [memberId, stance] of entries) {
        if (state.battle.actors?.[memberId]?.kind !== 'member' || !STANCES.includes(stance)) {
            throw new PlayError(400, 'bad_stance', 'That stance is not possible for that member.');
        }
    }
    return Object.fromEntries(entries);
}

function lockEvent(state, choice, say, extra = {}) {
    return event('choice.locked', state.turn, {
        turn: state.turn,
        set: state.choices.set,
        choiceId: choice.id,
        spokenDialogue: say.spoken,
        speechGuard: say.speechGuard,
        ...(choice.origin === 'free-action' ? { origin: 'free-action', freeAction: choice } : {}),
        ...(extra.calloutHeatState ? { calloutHeatState: extra.calloutHeatState } : {}),
    });
}

/** Starts the chosen encounter: the battle snapshot and the first deck. */
export function startEncounter(state, game, choice, say) {
    const encounter = encounterById(game.world, choice.encounterId);
    if (!encounter) throw new PlayError(400, 'unknown_choice', 'That choice is not on offer.');
    if (encounterTie(state, encounter.id) === 'remove') throw new PlayError(409, 'encounter_gone', 'A lead you solved already settled that fight.');
    const ctx = rollCtx(state, game);
    const battle = createBattle({
        encounter,
        state,
        tierId: game.tierId,
        genreId: game.genreId ?? 'cosmic-horror',
        ctx,
    });
    const events = [lockEvent(state, choice, say), event('battle.started', state.turn, withDraws({ battle }, ctx))];
    const previewed = applyPreview(state, events, game.at);
    events.push(battleOffer(previewed, game, 0));
    return {
        duplicate: false,
        events,
        ruling: null,
        battle: { round: 0, result: null, report: null },
        after: applyPreview(state, events, game.at),
    };
}

/**
 * Turns the player's pool after a round into sheet effects. Each Second Wind
 * spent in the round takes the pool to 0, spends the wind and leaves a scar.
 */
function poolEffects(state, pc, maxHealthCost) {
    const pool = pc.pool;
    if (pool !== 'health' && pool !== 'resolve') return { effects: [], winds: [] };
    const effects = [];
    const winds = [];
    let current = state.sheet[pool].now;
    let left = state.sheet.secondWinds ?? 0;
    for (let spend = 0; spend < pc.secondWindsSpent; spend += 1) {
        if (current > 0) effects.push({ type: pool, value: -current, source: 'battle' });
        effects.push({ type: 'secondWind.spend', pool, source: 'battle' });
        effects.push({ type: 'scar.add', group: SCAR_GROUPS[pool], source: 'battle', ...(maxHealthCost !== SCAR_MAX_HEALTH_COST ? { maxHealthCost } : {}) });
        left -= 1;
        current = 1;
        winds.push({ source: 'battle', group: SCAR_GROUPS[pool], left });
    }
    const delta = pc.hp - current;
    if (delta) effects.push({ type: pool, value: delta, source: 'battle' });
    return { effects, winds };
}

function pcRuling(state, choice, res, effects) {
    const action = res.log.actions.find(entry => entry.actorId === PC_ID) ?? null;
    return {
        turn: state.turn,
        choiceId: choice.id,
        skill: choice.skill ?? null,
        roll: action?.roll ?? null,
        target: action?.target ?? null,
        outcome: action?.outcome ?? null,
        line: action ? [action.verb, action.targetName, action.outcome, action.detail].filter(Boolean).join(': ') : null,
        effects,
        ...(action?.check ? { check: publicCheck(action.check) } : {}),
    };
}

// J15 answers count only for the round they were asked about.
function tacticsFor(battle, tactics) {
    if (!tactics || tactics.encounterId !== battle.encounterId || tactics.round !== battle.round) return null;
    return tactics.members ?? null;
}

/**
 * Resolves one battle round from the chosen card (spec 14.4). The spoken line
 * is recorded but never read by the maths (INV-19).
 */
export function battleRound(state, game, choice, say, stances, { callout = null, calloutHeatState = null } = {}) {
    const battle = state.battle;
    const ctx = rollCtx(state, game);
    const res = resolveRound(battle, {
        card: choice.card,
        sheet: state.sheet,
        tierId: game.tierId,
        signatureId: game.signatureId ?? 'none',
        stances,
        ctx,
        tactics: tacticsFor(battle, game.tactics),
    });
    const pool = poolEffects(state, res.pc, scarCost(game.signatureId ?? 'none'));
    const effects = [...pool.effects];
    if (res.log.escalation > 0) effects.push({ type: 'doom', value: res.log.escalation, source: 'escalation' });
    if (res.log.doom > 0) effects.push({ type: 'doom', value: res.log.doom, source: 'fumble' });
    effects.push(...(res.log.sheetEffects ?? []));
    if (res.end) effects.push(...res.end.effects);

    const events = [
        lockEvent(state, choice, say, { calloutHeatState }),
        ...(callout ? [event('gm.callout', state.turn, {
            category: callout.category,
            severity: callout.severity,
            level: callout.level,
            reason: callout.reason,
            inCharacterHook: callout.inCharacterHook || null,
            rawText: choice.rawText || choice.text,
            mode: 'battle',
            round: res.round,
            heat: calloutHeatState?.heat ?? 0,
            cleanTurns: calloutHeatState?.cleanTurns ?? 0,
            penalty: calloutHeatState?.penalty ?? 0,
        })] : []),
        event('battle.round-resolved', state.turn, withDraws({
            round: res.round,
            actions: res.log.actions,
            battle: res.battle,
            nextIntents: Object.values(res.battle.intents ?? {}).map(intent => intent.label),
            report: res.report,
            reportHash: res.reportHash,
            narration: battleTemplate(res.report, { pcName: state.sheet?.name, battleName: res.battle.name }).text || res.narration,
        }, ctx)),
        ...res.log.downed.map(entry => event('battle.actor-downed', state.turn, entry)),
        event('effects.applied', state.turn, { effects, stage: 'battle' }),
        ...pool.winds.map(entry => event('secondwind.spent', state.turn, entry)),
        ...res.log.died.map(entry => event('ally.died', state.turn, {
            memberId: entry.memberId,
            turn: state.turn,
            encounterId: battle.encounterId,
            cause: entry.cause,
        })),
    ];
    if (res.end) {
        for (const entry of res.end.injured) events.push(event('ally.injured', state.turn, entry));
        for (const entry of res.end.died) {
            events.push(event('ally.died', state.turn, { ...entry, turn: state.turn, encounterId: battle.encounterId }));
        }
        for (const entry of res.end.deserted) events.push(event('ally.deserted', state.turn, { ...entry, turn: state.turn }));
        events.push(event('battle.ended', state.turn, {
            encounterId: battle.encounterId,
            name: battle.name,
            frame: battle.frame,
            result: res.end.result,
            rounds: res.round,
            turns: battleTurns(res.round),
            loyalty: res.end.loyalty,
            downs: res.battle.downs ?? {},
            holds: res.end.holds ?? null,
            noCost: Boolean(res.end.noCost),
        }));
    }

    let after = applyPreview(state, events, game.at);
    if (res.end) {
        const joins = rewardAllyEvents(after, game, { rewards: res.battle.rewards ?? battle.rewards, result: res.end.result });
        if (joins.length > 0) {
            events.push(...joins);
            after = applyPreview(after, joins, game.at);
        }
    }
    const ending = evaluateEnding(after, game.world, {
        signatureId: game.signatureId ?? 'none',
        killedBy: 'battle',
        finale: null,
        check: null,
    });
    const tail = [];
    let result = res.end?.result ?? null;
    if (ending) {
        // The campaign can end while the battle still runs (Doom fills, say):
        // close the battle first so the record never holds an open fight.
        if (!res.end) {
            result = 'defeat';
            tail.push(event('battle.ended', state.turn, {
                encounterId: battle.encounterId,
                name: battle.name,
                frame: battle.frame,
                result: 'defeat',
                rounds: res.round,
                turns: battleTurns(res.round),
                loyalty: {},
                downs: res.battle.downs ?? {},
                holds: null,
                noCost: false,
            }));
        }
        tail.push(event('ending.triggered', state.turn, { ...ending, at: game.at ?? null }));
    } else if (res.end && actCompletes(after)) {
        tail.push(event('act.completed', state.turn, { act: after.act, offers: advanceOffers(after) }));
    }
    if (tail.length > 0) {
        events.push(...tail);
        after = applyPreview(after, tail, game.at);
    }
    return {
        duplicate: false,
        events,
        ruling: pcRuling(state, choice, res, effects),
        battle: { round: res.round, result, report: res.report },
        after,
    };
}

/** True while a battle is under way and waiting for its round to be narrated. */
export function battleContinues(state) {
    return state.mode === 'battle' && Boolean(state.battle) && !state.battle.result;
}

/** Narrates the resolved round and deals the next deck. */
export function battleJob(state, game) {
    const events = [event('battle.narrated', state.turn, {
        round: Math.max(1, (state.battle.round ?? 2) - 1),
        narration: state.battle.lastNarration ?? '',
        source: 'template',
    })];
    const previewed = applyPreview(state, events, game.at);
    events.push(battleOffer(previewed, game, 0));
    return { events, after: applyPreview(state, events, game.at) };
}

const RESULT_WORDS = Object.freeze({
    victory: 'you win',
    yielded: 'they yield',
    escaped: 'you get away',
    captured: 'you are taken',
    'broken-off': 'it breaks off with neither side done',
    defeat: 'you lose',
});

/** Closing line for the turn that held a whole battle. */
export function battleSummaryLine(summary) {
    if (!summary) return null;
    const words = RESULT_WORDS[summary.result] ?? summary.result;
    const rounds = summary.rounds === 1 ? '1 round' : `${summary.rounds} rounds`;
    return `${summary.name}: after ${rounds}, ${words}.`;
}
