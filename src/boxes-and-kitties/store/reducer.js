import { RECENT_TURNS_KEPT, TRAINING_CAP } from '../rules/constants.js';
import { clone } from '../rules/canonical.js';
import { applyEffect } from '../rules/effects.js';
import { battleStats, changeParty, emptyParty, joinParty } from '../rules/party.js';
import { intentKey } from '../rules/stakes.js';
import { ACT_HP_FACTOR, MAX_INJURIES } from '../rules/tables/battle-v1.js';
import { normaliseStorySettings } from '../prompts/story-controls.js';
import { personaModeOf } from '../narrative-policy.js';
import { nextParticipation } from '../scene-cast.js';
import { applyRegisterEvent, emptyCampaignRegister, REGISTER_EVENT_TYPES } from '../rules/register.js';
import { ADVENTURE_HANDLERS, closeAdventureTurn, spendPrimed, talkRolled } from './adventure-reducer.js';
import { TRADE_HANDLERS } from './trade-reducer.js';
import { SHEET_HANDLERS } from './sheet-reducer.js';
import { LEVEL_HANDLERS } from './levels-reducer.js';
import { KAMIGE_HANDLERS, noteSceneDone } from './kamige-reducer.js';
import { noteLevelUse, refreshLevelCap } from '../rules/levels.js';
import { notePowerUpgrade } from '../rules/power-upgrades.js';
import { packHeld, payActPurse } from '../rules/trade.js';
import { isEventType } from './event-types.js';
import { foldTurns, storyNames } from './story-so-far.js';
import { StoreError } from './paths.js';

export const STATE_SCHEMA = 'bk.state/1';

function brief(choice) {
    return {
        id: choice.id,
        text: choice.text,
        skill: choice.skill,
        band: choice.band,
        risk: choice.risk,
        kind: choice.kind,
        target: choice.target,
    };
}

function ensureShape(state) {
    state.clocks.extra ??= {};
    state.clocks.extra.actTurns ??= 0;
    state.clocks.extra.calamitiesUsed ??= [];
    state.clocks.extra.skillsUsed ??= {};
    state.clocks.extra.calloutHeat ??= 0;
    state.clocks.extra.calloutCleanTurns ??= 0;
    state.clocks.extra.calloutPenalty ??= 0;
    state.counters ??= { criticalFailures: 0, criticalSuccesses: 0, rerollsUsed: 0, secondWindsUsed: 0, fallbackTurns: 0, calloutsTotal: 0 };
    state.counters.calloutsTotal ??= 0;
    state.turns ??= [];
    state.turnSets ??= [];
    state.mode ??= 'exploration';
    state.battle ??= null;
    state.battles ??= [];
    state.party ??= emptyParty();
    state.powers ??= null;
    state.avatar ??= null;
    // Tracker views (plan 5.2): places seen and people met. A state saved before
    // these existed starts from what it still holds.
    state.visited ??= [...new Set([...state.turns.map(turn => turn.location), state.scene?.location].filter(Boolean))];
    state.met ??= [...new Set(state.scene?.npcsPresent ?? [])];
    state.day ??= 1;
    state.parked ??= false;
    state.castPriority ??= null;
    state.castSeen ??= {};
    state.adventure ??= null;
    return state;
}

// Who of the chosen mains took part, kept only once a narrated scene reports it,
// so a second missed turn in a row can earn a targeted repair.
function noteParticipation(state, data, turn) {
    if (!data.participation || typeof data.participation !== 'object') return;
    state.castParticipation = nextParticipation(state.castParticipation ?? {}, data.participation, turn);
}

function addOnce(list, value) {
    if (value && !list.includes(value)) list.push(value);
}

// Every place the hero stands in and everyone who shares a scene with them stays known.
function noteDiscoveries(state) {
    if (!state?.scene || !Array.isArray(state.visited) || !Array.isArray(state.met)) return;
    addOnce(state.visited, state.scene.location);
    for (const id of state.scene.npcsPresent ?? []) addOnce(state.met, id);
}

function avatarLearns(state) {
    if (state.avatar?.alive) {
        state.avatar.knows = [...new Set([...state.avatar.knows, ...(state.revealedFacts ?? [])])];
    }
}

function avatarDies(state, turn) {
    if (!state.avatar?.alive) return;
    state.avatar.alive = false;
    state.avatar.health.now = 0;
    state.avatar.diedOnTurn = turn ?? state.turn;
    // A kamige can bond the Game Master, who is then one of its people too.
    if (state.npcs?.[state.avatar.id]) state.npcs[state.avatar.id].alive = false;
}

// The party sheet of the GM who is also in the story, if they fight.
function avatarMember(state) {
    const gmId = state.avatar?.gmId;
    if (!gmId) return null;
    return Object.values(state.party?.members ?? {}).find(member => member.gm === gmId) ?? null;
}

/**
 * The GM in the story and the GM in the party are one person with one Health
 * pool. Its maximum is the battle role's (act and injuries included); in a
 * fight it follows the fighter, a fight they live through leaves them on at
 * least 1, and the rest between acts restores them.
 */
function syncAvatarHealth(state, { settle = false, rest = false } = {}) {
    const avatar = state.avatar;
    const member = avatarMember(state);
    if (!avatar?.alive || !member) return;
    const max = battleStats(member, ACT_HP_FACTOR[state.act] ?? 1).hpMax;
    const actor = state.mode === 'battle' ? state.battle?.actors?.[member.id] ?? null : null;
    const grown = avatar.health.now + Math.max(0, max - avatar.health.max);
    const now = rest ? max : actor ? Number(actor.hp) || 0 : grown;
    avatar.health = { now: Math.max(settle ? 1 : 0, Math.min(max, now)), max };
}

function memberFalls(state, member, { turn, encounterId = null, cause = '' }) {
    if (state.party.fallen.some(entry => entry.id === member.id)) return;
    state.party.fallen.push({
        id: member.id,
        name: member.name,
        role: member.role,
        gm: member.gm ?? null,
        act: state.act,
        turn: turn ?? state.turn,
        encounterId,
        cause: String(cause ?? ''),
    });
}

function leaveParty(state, memberId) {
    const party = state.party;
    const member = party.members[memberId] ?? null;
    party.active = party.active.filter(id => id !== memberId);
    party.reserve = party.reserve.filter(id => id !== memberId);
    delete party.members[memberId];
    return member;
}

const HANDLERS = {
    'campaign.begun'(state, data) {
        return ensureShape(clone(data.state));
    },
    'opening.narrated'(state, data) {
        state.opening = { text: String(data.narration ?? ''), source: data.source ?? 'template' };
        if (Array.isArray(data.lines)) state.opening.lines = clone(data.lines);
        if (data.prop && typeof data.prop === 'object') state.opening.prop = clone(data.prop);
        if (Array.isArray(data.loreHits) && data.loreHits.length) state.opening.loreHits = clone(data.loreHits);
        if (Array.isArray(data.webSources) && data.webSources.length) state.opening.webSources = clone(data.webSources);
        if (data.tropeGuard && typeof data.tropeGuard === 'object') state.opening.tropeGuard = clone(data.tropeGuard);
        if (data.shortfall && typeof data.shortfall === 'object') state.opening.shortfall = clone(data.shortfall);
        noteParticipation(state, data, 0);
        return state;
    },
    'choices.offered'(state, data) {
        state.turn = data.turn;
        if (data.set === 0) {
            state.choices.turnRerollsUsed = 0;
            state.choices.burned = [];
            state.turnSets = [];
        }
        state.choices.set = data.set;
        state.choices.source = data.source ?? 'template';
        state.choices.finale = !!data.finale;
        state.choices.offered = clone(data.choices);
        if (data.live && typeof data.live === 'object') state.choices.live = clone(data.live);
        else delete state.choices.live;
        if (data.liveTopics && typeof data.liveTopics === 'object') state.choices.liveTopics = clone(data.liveTopics);
        else delete state.choices.liveTopics;
        if (data.encounter) state.choices.encounter = clone(data.encounter);
        else delete state.choices.encounter;
        // Lead route cards ride beside the set, as the encounter card does.
        const leads = Array.isArray(data.leads) ? data.leads : [];
        if (leads.length) state.choices.leads = clone(leads);
        else delete state.choices.leads;
        // So do the Talk chips, one per person present with something to say.
        if (Array.isArray(data.talks) && data.talks.length) state.choices.talks = clone(data.talks);
        else delete state.choices.talks;
        // The question a kamige's scene is asking.
        if (data.decision) state.choices.decision = clone(data.decision);
        else delete state.choices.decision;
        if (data.deduction) state.choices.deduction = clone(data.deduction);
        else delete state.choices.deduction;
        state.turnSets.push({ set: data.set, source: state.choices.source, burned: false, choices: [...data.choices, ...leads].map(brief) });
        if (data.battleDeck && state.battle) {
            state.battle.deck = clone(data.battleDeck);
        }
        state.phase = 'awaiting-choice';
        state.pending = null;
        return state;
    },
    'choices.reroll-spent'(state, data) {
        const offered = state.choices.offered ?? [];
        state.choices.burned.push({ set: data.set, ids: offered.map(choice => choice.id), intents: offered.map(intentKey) });
        state.choices.turnRerollsUsed += 1;
        state.choices.campaignRerollsUsed += 1;
        state.counters.rerollsUsed += 1;
        const last = state.turnSets[state.turnSets.length - 1];
        if (last) {
            last.burned = true;
        }
        if (state.mode === 'battle' && state.battle) {
            const burned = offered.filter(choice => choice.card?.type === 'situational').map(choice => choice.card.situationalId);
            state.battle.deck.situationalBurned = [...new Set([...state.battle.deck.situationalBurned, ...burned])];
        }
        state.phase = 'rerolling';
        state.pending = { kind: 'reroll', jobId: null, failures: 0, attempt: 1 };
        return state;
    },
    'choice.locked'(state, data) {
        state.current = {
            turn: data.turn,
            set: data.set,
            choiceId: data.choiceId,
            origin: data.origin ?? null,
            freeAction: data.freeAction ? clone(data.freeAction) : null,
            spoken: data.spokenDialogue ?? null,
            speechGuard: data.speechGuard ?? null,
            effects: [],
        };
        // A Talk chip rides beside the set, so the turn keeps the chip it locked.
        if (data.talk && typeof data.talk === 'object') state.current.talk = clone(data.talk);
        if (data.sceneCard) noteSceneDone(state, data.sceneCard.done, data.sceneCard.cut);
        if (data.calloutHeatState && typeof data.calloutHeatState === 'object') {
            if (Number.isInteger(data.calloutHeatState.heat)) state.clocks.extra.calloutHeat = data.calloutHeatState.heat;
            if (Number.isInteger(data.calloutHeatState.cleanTurns)) state.clocks.extra.calloutCleanTurns = data.calloutHeatState.cleanTurns;
            if (Number.isInteger(data.calloutHeatState.penalty)) state.clocks.extra.calloutPenalty = data.calloutHeatState.penalty;
        }
        if ((data.freeAction && (data.freeAction.kind === 'safe' || data.freeAction.kind === 'callout')) || data.noRoll === true) {
            state.clocks.extra.actTurns += 1;
        }
        state.phase = 'narrating';
        state.pending = { kind: 'turn', jobId: null, failures: 0, attempt: 1 };
        return state;
    },
    'gm.callout'(state, data) {
        state.counters.calloutsTotal = (state.counters.calloutsTotal ?? 0) + 1;
        if (Number.isInteger(data.heat)) state.clocks.extra.calloutHeat = data.heat;
        if (Number.isInteger(data.cleanTurns)) state.clocks.extra.calloutCleanTurns = data.cleanTurns;
        if (Number.isInteger(data.penalty)) state.clocks.extra.calloutPenalty = data.penalty;
        const callout = {
            category: data.category ?? 'deus_ex_machina',
            severity: data.severity ?? 'major',
            level: Number.isInteger(data.level) ? data.level : 1,
            reason: String(data.reason ?? ''),
            inCharacterHook: data.inCharacterHook ?? null,
            rawText: String(data.rawText ?? ''),
            mode: data.mode ?? state.mode ?? 'exploration',
            ...(Number.isInteger(data.round) ? { round: data.round } : {}),
        };
        if (state.current) state.current.callout = callout;
        return state;
    },
    'roll.resolved'(state, data) {
        if (typeof data.slot === 'string' && data.slot.startsWith('talk:')) return talkRolled(state, data);
        Object.assign(state.current ??= { turn: data.turn, effects: [] }, {
            roll: data.roll,
            target: data.target,
            outcome: data.outcome,
            skill: data.skill,
            slot: data.slot,
        });
        if (data.check && typeof data.check === 'object') state.current.check = clone(data.check);
        if (state.adventure) spendPrimed(state, data.check, data.ward);
        state.clocks.extra.actTurns += 1;
        if (data.skill) {
            state.clocks.extra.skillsUsed[data.skill] = (state.clocks.extra.skillsUsed[data.skill] ?? 0) + 1;
        }
        if (state.levels) noteLevelUse(state, data);
        if (data.outcome === 'CRITICAL SUCCESS') {
            state.counters.criticalSuccesses += 1;
        }
        if (data.outcome === 'CRITICAL FAILURE') {
            state.counters.criticalFailures += 1;
        }
        if (data.fallback) {
            state.counters.fallbackTurns += 1;
        }
        return state;
    },
    'effects.applied'(state, data) {
        // The ruling card lists what changed, so a clue that was already
        // known is applied as a no-op and left off the turn's effects.
        const changed = [];
        for (const effect of data.effects ?? []) {
            const known = effect?.type === 'fact.reveal' && (state.revealedFacts ?? []).includes(effect.id);
            applyEffect(state, effect);
            if (effect?.type === 'npc.disposition' && state.npcs?.[effect.npc]) addOnce(state.met, effect.npc);
            if (!known) changed.push(effect);
        }
        // Using or losing something makes room for what was waiting.
        packHeld(state);
        if (state.current && data.stage !== 'advance') {
            state.current.effects.push(...clone(changed));
        }
        avatarLearns(state);
        return state;
    },
    'avatar.joined'(state, data) {
        state.avatar = clone(data.avatar);
        syncAvatarHealth(state);
        avatarLearns(state);
        return state;
    },
    'avatar.assisted'(state, data) {
        if (!state.avatar) return state;
        state.avatar.assist.left = Math.max(0, Math.min(state.avatar.assist.left, Number(data.left) || 0));
        if (state.current) state.current.avatar = { ...(state.current.avatar ?? {}), assisted: true };
        return state;
    },
    'avatar.harmed'(state, data) {
        if (!state.avatar?.alive) return state;
        state.avatar.health.now = Math.max(0, Math.min(state.avatar.health.now, Number(data.now) || 0));
        if (state.current) state.current.avatar = { ...(state.current.avatar ?? {}), harm: Number(data.amount) || 0 };
        if (state.avatar.health.now === 0 || data.alive === false) {
            const member = avatarMember(state);
            avatarDies(state, data.turn);
            if (state.current) state.current.avatar.dead = true;
            // Dead outside a fight is dead in the party too: never a fighter again.
            if (member) {
                leaveParty(state, member.id);
                memberFalls(state, member, { turn: data.turn, cause: 'Fell outside battle' });
            }
        }
        return state;
    },
    'calamity.drawn'(state, data) {
        if (!state.clocks.extra.calamitiesUsed.includes(data.cardId)) {
            state.clocks.extra.calamitiesUsed.push(data.cardId);
        }
        if (state.current) {
            state.current.calamity = { cardId: data.cardId, title: data.title ?? '', mustDepict: data.mustDepict ?? '' };
        }
        return state;
    },
    'secondwind.spent'(state) {
        state.counters.secondWindsUsed += 1;
        return state;
    },
    'turn.narrated'(state, data) {
        const current = state.current ?? { turn: data.turn, effects: [] };
        const adventureTurn = state.adventure ? closeAdventureTurn(state) : {};
        state.turns.push({
            n: data.turn,
            act: state.act,
            sceneTitle: state.scene?.title ?? '',
            location: state.scene?.location ?? '',
            choiceSets: state.turnSets,
            chosen: current.choiceId ?? null,
            spoken: current.spoken ?? null,
            roll: current.roll ?? null,
            target: current.target ?? null,
            outcome: current.outcome ?? null,
            effects: current.effects ?? [],
            narration: String(data.narration ?? ''),
            narrationSource: data.source ?? 'template',
            writeForPlayer: data.writeForPlayer !== undefined ? Boolean(data.writeForPlayer) : Boolean(state.table?.writeForPlayer),
            personaMode: personaModeOf(data.personaMode !== undefined || data.writeForPlayer !== undefined ? data : state.table),
            ...(data.shortfall && typeof data.shortfall === 'object' ? { shortfall: clone(data.shortfall) } : {}),
            ...(data.participation && typeof data.participation === 'object' ? { participation: clone(data.participation) } : {}),
            ...(Array.isArray(data.lines) ? { lines: clone(data.lines) } : {}),
            ...(data.prop && typeof data.prop === 'object' ? { prop: clone(data.prop) } : {}),
            ...(Array.isArray(data.loreHits) && data.loreHits.length ? { loreHits: clone(data.loreHits) } : {}),
            ...(Array.isArray(data.webSources) && data.webSources.length ? { webSources: clone(data.webSources) } : {}),
            ...(data.tropeGuard && typeof data.tropeGuard === 'object' ? { tropeGuard: clone(data.tropeGuard) } : {}),
            ...(current.freeAction ? {
                freeAction: {
                    ...brief(current.freeAction),
                    origin: 'free-action',
                    rawText: current.freeAction.rawText ?? current.freeAction.text,
                },
            } : {}),
            ...(current.callout ? { callout: clone(current.callout) } : {}),
            ...(current.battle ? { battle: clone(current.battle) } : {}),
            ...(current.check ? { check: clone(current.check) } : {}),
            ...adventureTurn,
        });
        if (state.turns.length > RECENT_TURNS_KEPT) {
            const leaving = state.turns.splice(0, state.turns.length - RECENT_TURNS_KEPT);
            state.summary = foldTurns(state.summary, leaving, storyNames(state));
        }
        state.turnSets = [];
        state.current = null;
        state.turn = data.nextTurn ?? data.turn + 1;
        state.phase = data.nextPhase ?? 'awaiting-choice';
        state.pending = null;
        noteParticipation(state, data, data.turn ?? state.turn - 1);
        if (Array.isArray(data.featuredGuests) && data.featuredGuests.length) {
            state.castSeen ??= {};
            for (const guestId of data.featuredGuests) {
                if (typeof guestId === 'string' && guestId) {
                    state.castSeen[guestId] = data.turn ?? state.turn;
                    if (state.castPriority?.guestId === guestId) {
                        state.castPriority = null;
                    }
                }
            }
        }
        if (Array.isArray(data.journal)) {
            state.journal.push(...data.journal.map(String));
        }
        return state;
    },
    'scene.updated'(state, data) {
        state.scene = { ...state.scene, ...clone(data.scene ?? {}) };
        if (data.scene?.timeAdvance === 'day') state.day += 1;
        return state;
    },
    'summary.updated'(state, data) {
        state.summary = {
            text: String(data.text ?? ''),
            throughTurn: data.throughTurn ?? state.turn,
            ...(typeof data.source === 'string' ? { source: data.source } : {}),
        };
        return state;
    },
    'act.completed'(state, data) {
        state.advance = { act: data.act, offers: clone(data.offers ?? []) };
        // Closed between turns (an item or a hint filled the goal): the act break opens at once.
        if (data.settled === true && state.status === 'active' && state.phase === 'awaiting-choice') {
            state.phase = 'awaiting-advance';
            state.pending = null;
        }
        return state;
    },
    'advance.chosen'(state, data) {
        state.act = data.nextAct ?? state.act + 1;
        state.clocks.extra.actTurns = 0;
        state.clocks.extra.skillsUsed = {};
        state.clocks.extra.timeCritAct = null;
        state.clocks.extra.calloutHeat = 0;
        state.clocks.extra.calloutCleanTurns = 0;
        state.clocks.extra.calloutPenalty = 0;
        if (Number.isInteger(data.objectiveMax)) {
            state.clocks.objective = { now: 0, max: data.objectiveMax };
        }
        for (const [skill, amount] of Object.entries(data.training ?? {})) {
            if (Number.isInteger(amount) && amount > 0 && Number.isInteger(state.sheet.skills[skill])) {
                state.sheet.skills[skill] = Math.min(TRAINING_CAP, state.sheet.skills[skill] + amount);
            }
        }
        if (Number.isInteger(data.maxHealth) && data.maxHealth > 0) {
            state.sheet.health.max += data.maxHealth;
        }
        state.advance = null;
        state.lastAdvance = { act: data.act, advanceId: data.advanceId, rest: data.rest ?? 0 };
        for (const member of Object.values(state.party.members)) {
            member.downsThisAct = 0;
        }
        syncAvatarHealth(state, { rest: true });
        payActPurse(state);
        return state;
    },
    'powers.frozen'(state, data) {
        state.powers = {
            cards: clone(data.cards ?? []),
            hash: data.powersHash ?? null,
            budget: clone(data.budget ?? null),
            notes: clone(data.notes ?? []),
            earned: 0,
        };
        return state;
    },
    'power.added'(state, data) {
        state.powers ??= { cards: [], hash: null, budget: null, notes: [], earned: 0 };
        state.powers.cards.push(clone(data.card));
        state.powers.earned += 1;
        return state;
    },
    'power.upgraded'(state, data) {
        const index = state.powers?.cards.findIndex(card => card.id === data.card?.id) ?? -1;
        if (index !== -1) {
            state.powers.cards[index] = clone(data.card);
            if (state.levels) notePowerUpgrade(state, data);
        }
        return state;
    },
    'ally.joined'(state, data) {
        state.party = joinParty(state.party, data.member);
        syncAvatarHealth(state);
        return state;
    },
    'ally.injured'(state, data) {
        const member = state.party.members[data.memberId];
        if (member && member.injuries.length < MAX_INJURIES) {
            member.injuries.push(clone(data.injury));
        }
        syncAvatarHealth(state);
        return state;
    },
    'ally.died'(state, data) {
        const member = leaveParty(state, data.memberId);
        if (member?.gm && member.gm === state.avatar?.gmId) avatarDies(state, data.turn);
        if (member) memberFalls(state, member, { turn: data.turn, encounterId: data.encounterId ?? null, cause: data.cause });
        return state;
    },
    'ally.deserted'(state, data) {
        const member = leaveParty(state, data.memberId);
        if (member) {
            state.party.parted.push({
                id: member.id,
                name: member.name,
                role: member.role,
                act: state.act,
                turn: data.turn ?? state.turn,
                reason: String(data.reason ?? ''),
            });
        }
        return state;
    },
    'party.changed'(state, data) {
        state.party = changeParty(state.party, data.active ?? []);
        return state;
    },
    'battle.started'(state, data) {
        state.mode = 'battle';
        state.battle = clone(data.battle);
        state.current = null;
        state.pending = null;
        syncAvatarHealth(state);
        return state;
    },
    'battle.round-resolved'(state, data) {
        state.battle = clone(data.battle);
        if (state.battle && typeof data.narration === 'string') {
            state.battle.lastNarration = data.narration;
        }
        if (state.current) {
            state.current.battleRound = data.round;
        }
        if (state.adventure && Array.isArray(data.actions)) {
            for (const action of data.actions) if (action?.check) spendPrimed(state, action.check);
        }
        syncAvatarHealth(state);
        return state;
    },
    'battle.actor-downed'(state) {
        return state;
    },
    'battle.narrated'(state, data) {
        if (state.battle) {
            state.battle.lastNarration = String(data.narration ?? '');
            state.battle.lastNarrationSource = data.source ?? 'template';
            if (Array.isArray(data.lines)) state.battle.lastLines = clone(data.lines);
            else delete state.battle.lastLines;
            if (data.tropeGuard && typeof data.tropeGuard === 'object') state.battle.tropeGuard = clone(data.tropeGuard);
            else delete state.battle.tropeGuard;
        }
        state.current = null;
        state.pending = null;
        return state;
    },
    'battle.ended'(state, data) {
        const summary = {
            encounterId: data.encounterId ?? state.battle?.encounterId ?? null,
            name: data.name ?? state.battle?.name ?? '',
            frame: data.frame ?? state.battle?.frame ?? 'fight',
            result: data.result,
            rounds: data.rounds,
            turn: state.turn,
            act: state.act,
        };
        state.battles.push(summary);
        const turns = Number.isInteger(data.turns) && data.turns > 0 ? data.turns : 1;
        state.clocks.extra.actTurns += turns;
        for (const [id, delta] of Object.entries(data.loyalty ?? {})) {
            const member = state.party.members[id];
            if (member && Number.isInteger(delta)) {
                member.loyalty = Math.min(10, Math.max(0, member.loyalty + delta));
            }
        }
        for (const [id, downs] of Object.entries(data.downs ?? {})) {
            const member = state.party.members[id];
            if (member && Number.isInteger(downs)) {
                member.downsThisAct = (member.downsThisAct ?? 0) + downs;
            }
        }
        const narration = state.battle?.lastNarration ?? '';
        const closeReport = state.battle?.lastReport ?? data.report ?? null;
        const close = closeReport ? {
            report: closeReport,
            previous: state.battle?.previousReport ?? null,
            actors: clone(Object.values(state.battle?.actors ?? {})),
            name: summary.name,
            snapshot: clone({
                encounterId: summary.encounterId,
                name: summary.name,
                frame: summary.frame,
                round: Number.isInteger(summary.rounds) && summary.rounds > 0 ? summary.rounds : state.battle?.round ?? 1,
                maxRounds: state.battle?.maxRounds ?? 6,
                escalationFrom: state.battle?.escalationFrom ?? 5,
                tierId: state.battle?.tierId ?? 'standard',
                result: summary.result,
                escape: state.battle?.escape ?? null,
                objective: state.battle?.objective ?? null,
                actors: state.battle?.actors ?? {},
                intents: {},
                setups: [],
                revealed: state.battle?.revealed ?? {},
                lastNarration: narration,
                ...(Array.isArray(state.battle?.lastLines) ? { lastLines: state.battle.lastLines } : {}),
                lastReport: closeReport,
            }),
        } : null;
        syncAvatarHealth(state, { settle: true });
        state.mode = 'exploration';
        state.battle = null;
        if (state.current) {
            state.current.battle = { ...summary, narration };
            state.current.battleTurns = turns;
            if (close) state.current.battleClose = close;
        }
        return state;
    },
    'asset.assigned'(state, data) {
        state.assets ??= {};
        state.assets[data.slot] = clone(data.asset ?? null);
        return state;
    },
    'table.changed'(state, data) {
        const patch = clone(data.table ?? {});
        const prevStory = state.table?.story;
        state.table = { ...state.table, ...patch };
        if (Object.prototype.hasOwnProperty.call(patch, 'story')) {
            state.table.story = normaliseStorySettings(patch.story, prevStory);
        }
        return state;
    },
    'campaign.length-changed'(state, data) {
        if (typeof data.to === 'string' && data.to) {
            state.lengthOverride = data.to;
            state.lengthId = data.to;
        }
        if (state.levels) refreshLevelCap(state);
        if (Number.isInteger(data.doomMax) && data.doomMax > 0 && state.clocks?.doom) {
            state.clocks.doom.max = data.doomMax;
        }
        if (Number.isInteger(data.objectiveMax) && data.objectiveMax > 0 && state.clocks?.objective) {
            state.clocks.objective.max = data.objectiveMax;
        }
        return state;
    },
    'job.failed'(state, data) {
        state.pending ??= { kind: data.kind, jobId: null, failures: 0, attempt: 1 };
        state.pending.failures += 1;
        state.pending.jobId = null;
        state.pending.lastError = String(data.code ?? 'job_failed');
        return state;
    },
    'paused'(state, data) {
        state.pausedFrom = data.from ?? state.phase;
        state.phase = 'paused-error';
        if (state.pending) {
            state.pending.jobId = null;
        }
        return state;
    },
    'resumed'(state, data) {
        state.phase = state.pausedFrom ?? data.to ?? 'narrating';
        state.pausedFrom = null;
        state.pending = { kind: data.kind ?? state.pending?.kind ?? 'turn', jobId: null, failures: 0, attempt: (data.attempt ?? 1) };
        return state;
    },
    'ending.triggered'(state, data) {
        state.status = 'ending';
        state.phase = 'ending';
        state.ending = {
            class: data.class,
            id: data.id,
            title: data.title ?? '',
            cause: data.cause ?? '',
            turn: data.turn,
            at: data.at ?? null,
        };
        state.pending = { kind: 'epilogue', jobId: null, failures: 0, attempt: 1 };
        return state;
    },
    'epilogue.narrated'(state, data) {
        state.epilogue = { text: String(data.text ?? ''), source: data.source ?? 'template', epitaph: data.epitaph ?? '' };
        if (Array.isArray(data.lines)) state.epilogue.lines = clone(data.lines);
        if (typeof data.notice?.reason === 'string') {
            const { step, reason, detail } = data.notice;
            state.epilogue.notice = { step: String(step ?? 'ending').slice(0, 32), reason: reason.slice(0, 48), ...(typeof detail === 'string' && detail ? { detail: detail.slice(0, 240) } : {}) };
        }
        state.pending = null;
        return state;
    },
    'campaign.sealed'(state, data) {
        state.status = 'archived';
        state.phase = 'sealed';
        state.sealedAt = data.sealedAt ?? null;
        state.parked = false;
        state.pending = null;
        return state;
    },
    'campaign.continued'(state, data) {
        const name = state.sheet?.name || 'The cat';
        state.status = 'ending';
        state.phase = 'ending';
        state.parked = false;
        state.closure = 'continued-from-save';
        state.continuedTo = data.toId ?? null;
        state.ending = {
            class: 'continued',
            id: 'continued-from-save',
            title: 'Continued from save',
            cause: 'Loaded the one-time save into a new run.',
            turn: state.turn,
            at: data.at ?? null,
        };
        state.epilogue = {
            text: `${name}'s path branched when the one-time save was loaded.`,
            source: 'template',
            epitaph: `${name}, turn ${state.turn} (continued from save).`,
        };
        state.pending = null;
        return state;
    },
    'campaign.parked'(state, data) {
        state.parked = true;
        state.parkedAt = data.at ?? null;
        return state;
    },
    'campaign.activated'(state) {
        state.parked = false;
        state.parkedAt = null;
        return state;
    },
    'cast.priority-changed'(state, data) {
        const guestId = typeof data.guestId === 'string' && data.guestId.trim() ? data.guestId.trim() : null;
        state.castPriority = guestId ? { guestId, setAtTurn: state.turn, setAt: data.at ?? null } : null;
        return state;
    },
    'batch.end'(state) {
        return state;
    },
    // Campaign Register entries arrive checked; a state saved before the Register
    // existed gains an empty one on its first entry.
    ...Object.fromEntries(REGISTER_EVENT_TYPES.map(type => [type, (state, data) => {
        state.register ??= emptyCampaignRegister();
        applyRegisterEvent(state.register, type, data);
        return state;
    }])),
    ...ADVENTURE_HANDLERS,
    ...TRADE_HANDLERS,
    ...SHEET_HANDLERS,
    ...LEVEL_HANDLERS,
    ...KAMIGE_HANDLERS,
};

/**
 * Applies one logged record. Pure: the input state is never changed.
 */
function checkRecord(state, record) {
    if (!record || !isEventType(record.type) || !HANDLERS[record.type]) {
        throw new StoreError(500, 'unknown_event', `Unknown event type ${record?.type}.`);
    }
    if (record.type !== 'campaign.begun' && !state) {
        throw new StoreError(500, 'no_campaign', 'The log does not start with campaign.begun.');
    }
}

// Applies a record to a draft the caller owns; the draft may be changed in place.
function applyRecord(draft, record) {
    const count = record.type === 'campaign.begun' ? 0 : draft.eventCount ?? 0;
    const next = HANDLERS[record.type](record.type === 'campaign.begun' ? null : draft, record.data ?? {});
    noteDiscoveries(next);
    next.schema = STATE_SCHEMA;
    next.seq = record.seq;
    next.headHash = record.hash;
    next.eventCount = count + 1;
    return next;
}

/**
 * Applies one logged record. Pure: the input state is never changed.
 */
export function reduce(state, record) {
    checkRecord(state, record);
    const draft = record.type === 'campaign.begun' ? null : ensureShape(clone(state));
    return applyRecord(draft, record);
}

/**
 * Applies records in order. Pure for the caller: the initial state is copied once,
 * then the copy is updated in place, so a long replay costs one copy, not one per record.
 */
export function reduceAll(records, initial = null) {
    let state = initial ? ensureShape(clone(initial)) : null;
    for (const record of records) {
        checkRecord(state, record);
        state = applyRecord(state ? ensureShape(state) : state, record);
    }
    return state;
}

export const HANDLED_EVENT_TYPES = Object.freeze(Object.keys(HANDLERS));
