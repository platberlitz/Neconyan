import { activeEdge, primedModifiers } from './adventure.js';
import { attributeValue, skillRating } from './character.js';
import { EDGE_KEEP } from './tables/adventure-v1.js';
import { canonicalJson, clone, sha256Hex } from './canonical.js';
import { pickIndex } from './dice.js';
import { frameFor, playerPool, resourceFor } from './frames.js';
import { buildBattleCalloutPlan } from './free-action-callout.js';
import { battleItemFits } from './free-action-adjudicator.js';
import { battleStats, desertsAfterBreak, injuryFor, leftBehindDies, memberAtZero, standingMembers, startMorale } from './party.js';
import { inRange, pickMove, positionModifier, powerPositionModifier, powerUsable } from './battle-ai.js';
import {
    FRAME_SKILLS,
    addBattleStatus,
    areaTargets,
    battleRoll,
    battleSituation,
    byId,
    clamp,
    defenceBand,
    enemyHarm,
    enemyOutcome,
    enemyTarget,
    escalationLevel,
    applyHarm,
    hasBattleStatus,
    healActor,
    hpShare,
    memberTarget,
    partyHarm,
    partyOutcome,
    partyTier,
    pcTarget,
    ratio,
    removeBattleStatus,
    speedOrder,
    standing,
    tickStatuses,
    weaknessFactor,
} from './battle-math.js';
import {
    ACT_HP_FACTOR,
    MAX_INJURIES,
    STANCES,
    BATTLE_STATUSES,
    BATTLE_TIERS,
    COORDINATE_BONUS,
    COORDINATE_LOYAL_BONUS,
    DEFEND_GUARD,
    DEFEND_GUARD_CRIT,
    ENEMY_HARM,
    ENEMY_TEMPLATES,
    FRAMES,
    FUMBLES,
    MAX_ROUNDS,
    MORALE_MAX,
    PARTY_HARM,
    ROLES,
    SETUPS,
    THREAT_BUDGET,
} from './tables/battle-v1.js';
import { CONSUMABLES } from './tables/v1.js';
import { isSignatureImplemented, signatureFor } from './signature.js';
import { SCAR_MAX_HEALTH_COST } from './constants.js';
import { memberTrait } from './persona-sheet.js';
import { buildCheckRecord } from './check-record.js';

// The battle resolver (spec 14.2 to 14.8). A battle is a plain object on
// the campaign state. resolveRound takes the sealed card the player chose
// and returns the next battle object plus everything the turn machine needs
// to turn into events. Every number comes from code and seeded dice; the
// spoken line never reaches this file (INV-19).

export const BATTLE_SCHEMA = 'bk.battle/1';
export const PC_ID = 'pc';

const SETUP_STATUSES = new Set(Object.keys(SETUPS));
const DOWNGRADE = { boss: 'boss', elite: 'brute', brute: 'skirmisher', caster: 'minion', skirmisher: 'minion', minion: 'minion' };
const LEADERS = new Set(['elite', 'boss']);

export function battleTurns(rounds) {
    return Math.max(1, Math.ceil(rounds / 3));
}

function slug(text, max = 16) {
    const out = String(text || 'foe').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
    return out || 'foe';
}

function allActors(battle) {
    return Object.values(battle.actors).sort(byId);
}

function sideActors(battle, side) {
    return allActors(battle).filter(actor => actor.side === side);
}

function standingSide(battle, side) {
    return sideActors(battle, side).filter(standing);
}

// ---------------------------------------------------------------- encounters

export function encountersOf(world) {
    return world?.sealed?.encounters || [];
}

/**
 * What solved lead steps did to an encounter (plan 5.9): 'remove' when one
 * took it off the table, 'soften' when one has its foes start off balance.
 */
export function encounterTie(state, encounterId) {
    let tie = null;
    for (const entry of Object.values(state?.adventure?.puzzles ?? {})) {
        for (const step of entry?.def?.steps ?? []) {
            const named = step?.encounter;
            if (!named || named.id !== encounterId || !entry.steps?.[step.id]) continue;
            if (named.effect === 'remove') return 'remove';
            if (named.effect === 'soften') tie = 'soften';
        }
    }
    return tie;
}

/** The unfought encounter that fits the current act and location, if any. */
export function encounterFor(world, state) {
    const fought = new Set((state.battles || []).map(entry => entry.encounterId));
    return encountersOf(world).find(entry => entry.act === state.act
        && (!entry.location || entry.location === state.scene?.location)
        && encounterTie(state, entry.id) !== 'remove'
        && !(entry.once !== false && fought.has(entry.id))) || null;
}

export function encounterById(world, id) {
    return encountersOf(world).find(entry => entry.id === id) || null;
}

export function threatBudget({ tierId, act, members }) {
    return THREAT_BUDGET.base + THREAT_BUDGET.perAct * (act - 1) + THREAT_BUDGET.perMember * members + BATTLE_TIERS[tierId].threatMod;
}

/**
 * The enemies that fit the threat budget (spec 14.6): minions go first,
 * from the back, then the strongest non-boss steps down a template. The
 * first enemy always stays.
 */
export function rosterFor(encounter, { tierId, act, members }) {
    const units = [];
    for (const entry of encounter.enemies || []) {
        const count = Math.max(1, entry.count ?? 1);
        for (let i = 0; i < count; i++) units.push({ ...entry, count: 1, index: i, of: count });
    }
    const budget = threatBudget({ tierId, act, members });
    const total = () => units.reduce((sum, unit) => sum + ENEMY_TEMPLATES[unit.template].threat, 0);
    while (total() > budget && units.length > 1) {
        const minion = units.map((unit, index) => ({ unit, index })).filter(({ unit, index }) => index > 0 && unit.template === 'minion').pop();
        if (minion) {
            units.splice(minion.index, 1);
            continue;
        }
        const candidates = units
            .map((unit, index) => ({ unit, index }))
            .filter(({ unit }) => unit.template !== 'boss' && unit.template !== 'minion')
            .sort((a, b) => ENEMY_TEMPLATES[b.unit.template].threat - ENEMY_TEMPLATES[a.unit.template].threat || b.index - a.index);
        if (candidates.length) {
            const pick = candidates[0];
            units[pick.index] = { ...pick.unit, template: DOWNGRADE[pick.unit.template] };
            continue;
        }
        const last = units.length - 1;
        if (last > 0) units.splice(last, 1);
        else break;
    }
    const kept = {};
    for (const unit of units) kept[unit.name] = (kept[unit.name] ?? 0) + 1;
    const seen = {};
    return units.map(unit => {
        const index = seen[unit.name] ?? 0;
        seen[unit.name] = index + 1;
        return { ...unit, index, of: kept[unit.name] };
    });
}

// ---------------------------------------------------------------- actors

function pcPosition(sheet, frame) {
    if (frame !== 'fight') return 'mid';
    return skillRating(sheet, 'melee') >= skillRating(sheet, 'ranged') ? 'close' : 'mid';
}

/**
 * Resolve and Stamina are smaller pools than Health, so harm landing on
 * them is scaled down by the same ratio the exploration tables use.
 */
function poolScaleFor(sheet, frame, pool) {
    if (frame === 'fight') return 1;
    const health = sheet.health?.max ?? pool.max;
    return health > 0 ? Math.min(1, pool.max / health) : 1;
}

export function pcActor({ sheet, frame, genreId, powers = [] }) {
    const pool = playerPool(sheet, frame);
    const defend = FRAME_SKILLS[frame].defend;
    const guardMax = 4 + attributeValue(sheet, defend) + Math.floor(skillRating(sheet, defend) / 10);
    const resource = resourceFor(genreId);
    const resourceMax = 4 + Math.ceil((sheet.attributes?.[resource.attribute] ?? 4) / 2);
    return {
        id: PC_ID, side: 'party', kind: 'pc', name: sheet.name, role: null, template: null,
        hp: pool.now, hpMax: pool.max, guard: guardMax, guardMax,
        poolScale: poolScaleFor(sheet, frame, pool),
        resource: { label: resource.label, cur: resourceMax, max: resourceMax },
        speed: (sheet.attributes?.agility ?? 4) * 2 + (sheet.attributes?.perception ?? 4),
        position: pcPosition(sheet, frame), statuses: [], cooldowns: {}, locked: {}, weak: [], resist: [],
        powers: clone(powers), stance: null, morale: null, loyalty: null, rating: null, skill: null,
        secondWinds: frame === 'chase' ? 0 : (sheet.secondWinds ?? 0), secondWindsSpent: 0,
        downed: false, out: false,
    };
}

export function memberActor(member, { act, frame }) {
    const stats = battleStats(member, ACT_HP_FACTOR[act] ?? 1);
    const role = ROLES[member.role];
    return {
        id: member.id, side: 'party', kind: 'member', name: member.name, role: member.role, template: null,
        hp: stats.hpMax, hpMax: stats.hpMax, guard: stats.guardMax, guardMax: stats.guardMax,
        resource: { label: member.resource.label, cur: stats.resourceMax, max: stats.resourceMax },
        speed: stats.speed, position: frame === 'fight' ? role.position : 'mid',
        statuses: [], cooldowns: {}, locked: {}, weak: [], resist: [],
        powers: clone(member.powers || []), stance: member.stance, morale: startMorale(member), loyalty: member.loyalty,
        rating: stats.rating, skill: role.skill, injuries: (member.injuries || []).length, downsThisAct: member.downsThisAct ?? 0,
        downed: false, out: false,
    };
}

export function enemyActor(unit, { id, tierId, act, frame, leader }) {
    const template = ENEMY_TEMPLATES[unit.template];
    // A boss is the same size on every tier: harder tiers make it hit harder
    // and more often, not outlast the round limit.
    const tierHp = template.defence === 'boss' ? 1 : BATTLE_TIERS[tierId].enemyHp;
    const hpMax = Math.max(1, Math.round(template.hp * (ACT_HP_FACTOR[act] ?? 1) * tierHp));
    const name = unit.of > 1 ? `${unit.name} ${unit.index + 1}` : unit.name;
    return {
        id, side: 'foe', kind: 'enemy', name, role: unit.template, template: unit.template,
        hp: hpMax, hpMax, guard: template.guard, guardMax: template.guard,
        resource: { label: '', cur: 0, max: 0 }, speed: template.speed,
        position: frame === 'fight' ? template.position : 'mid',
        statuses: [], cooldowns: {}, locked: {}, weak: [...(unit.weak || [])], resist: [...(unit.resist || [])],
        tags: [...(unit.tags || [])], powers: [], stance: null, morale: template.morale, loyalty: null,
        accuracy: template.accuracy, defence: template.defence, pattern: clone(template.pattern), leader,
        deadlyUsed: false, lastIntentKind: null, downed: false, out: false,
    };
}

function addEnemy(battle, unit, ctx) {
    const base = `e-${slug(unit.name)}`;
    let n = 1;
    while (battle.actors[`${base}-${n}`]) n++;
    const id = `${base}-${n}`;
    const leader = LEADERS.has(unit.template) && !foesOf(battle).some(foe => foe.leader);
    battle.actors[id] = enemyActor(unit, { id, tierId: ctx.tierId, act: battle.act, frame: battle.frame, leader });
    return battle.actors[id];
}

function foesOf(battle) {
    return sideActors(battle, 'foe');
}

/**
 * Starts a battle for an encounter: the player, the standing members of the
 * active party and the enemies that fit the threat budget, plus the first
 * round's telegraphed intents.
 */
export function createBattle({ encounter, state, tierId, genreId, ctx }) {
    const frame = frameFor(encounter.frame || 'fight', genreId);
    const party = state.party || { active: [], members: {} };
    const avatar = state.avatar ?? null;
    const memberIds = standingMembers(party)
        .filter(id => !(avatar && avatar.alive === false && party.members[id]?.gm === avatar.gmId));
    const battle = {
        schema: BATTLE_SCHEMA,
        encounterId: encounter.id,
        name: encounter.title || encounter.id,
        frame,
        round: 1,
        maxRounds: MAX_ROUNDS,
        escalationFrom: BATTLE_TIERS[tierId].escalationFrom,
        tierId,
        act: state.act,
        actors: {},
        intents: {},
        setups: [],
        deck: { set: 0, situationalBurned: [] },
        revealed: {},
        escape: encounter.escape === undefined ? 'standard' : encounter.escape,
        onYield: encounter.onYield || null,
        captureBranch: encounter.captureBranch || null,
        rewards: clone(encounter.rewards || {}),
        arena: clone(encounter.arena || { tags: [], hazard: null, affordances: [] }),
        reserve: encounter.reserve ? { ...clone(encounter.reserve), left: encounter.reserve.max ?? 0 } : null,
        objective: encounter.objective ? { ...clone(encounter.objective), progress: 0, done: false } : null,
        yieldOffered: false,
        log: [],
        downs: {},
        saved: {},
        leftBehind: [],
        result: null,
    };
    battle.actors[PC_ID] = pcActor({ sheet: state.sheet, frame, genreId, powers: state.powers?.cards || [] });
    for (const id of memberIds) {
        const actor = memberActor(party.members[id], { act: state.act, frame });
        // With persona sheets on, each party member fights with a light sheet's one trait (plan 8.6).
        const trait = state.sheetPack ? memberTrait(actor.role) : null;
        if (trait) actor.trait = trait;
        if (avatar?.alive && party.members[id].gm === avatar.gmId && Number.isFinite(avatar.health?.now)) {
            actor.hp = Math.max(1, Math.min(actor.hpMax, avatar.health.now));
        }
        battle.actors[id] = actor;
    }
    for (const unit of rosterFor(encounter, { tierId, act: state.act, members: memberIds.length })) addEnemy(battle, unit, { tierId });
    // A lead solved beforehand leaves the foes off balance: they start with Lost tempo.
    if (encounterTie(state, encounter.id) === 'soften') {
        for (const foe of sideActors(battle, 'foe')) addBattleStatus(foe, 'lost-tempo', battle.round);
    }
    battle.startHp = { party: hpShare(sideActors(battle, 'party')), foe: 1 };
    declareIntents(battle, { ...ctx, tierId });
    return battle;
}

// ---------------------------------------------------------------- intents

function whenHolds(battle, enemy, when) {
    if (!when) return true;
    if (when === 'whenBelowHalf') return ratio(enemy) < 0.5;
    if (when === 'afterHeavy') return enemy.lastIntentKind === 'heavy';
    if (when === 'ifAlone') return standingSide(battle, 'foe').length === 1;
    return false;
}

function frontOrder(battle, candidates) {
    return [...candidates].sort((a, b) => {
        if (battle.frame === 'fight') {
            const close = (b.position === 'close') - (a.position === 'close');
            if (close) return close;
        }
        return (b.guard - a.guard) || byId(a, b);
    });
}

function pickTarget(battle, enemy, rule, ctx, round) {
    const party = standingSide(battle, 'party');
    const visible = party.filter(actor => !hasBattleStatus(actor, 'hidden'));
    if (!visible.length) return null;
    switch (rule) {
        case 'weakest':
            return [...visible].sort((a, b) => ratio(a) - ratio(b) || byId(a, b))[0];
        case 'caster':
            return [...visible].sort((a, b) => (b.resource?.max ?? 0) - (a.resource?.max ?? 0) || byId(a, b))[0];
        case 'marked':
            return visible.find(actor => hasBattleStatus(actor, 'marked')) || frontOrder(battle, visible)[0];
        case 'random': {
            const roll = battleRoll(ctx, round, 'intent', `${enemy.id}-t`);
            return visible[pickIndex(roll, visible.length)];
        }
        default:
            return frontOrder(battle, visible)[0];
    }
}

function deadlyAllowed(tierId, enemy) {
    switch (BATTLE_TIERS[tierId].deadlyIntents) {
        case 'any': return true;
        case 'boss': return enemy.defence === 'boss';
        case 'elite': return enemy.defence === 'elite' || enemy.defence === 'boss';
        case 'once': return (enemy.defence === 'elite' || enemy.defence === 'boss') && !enemy.deadlyUsed;
        default: return false;
    }
}

function intentLabel(enemy, intent, target) {
    const who = target ? (target.kind === 'pc' ? 'you' : target.name) : 'the party';
    switch (intent.kind) {
        case 'heavy': return `${enemy.name} readies a ${intent.band === 'deadly' ? 'deadly' : 'heavy'} blow at ${who}.`;
        case 'area': return `${enemy.name} winds up to hit everyone nearby.`;
        case 'guard': return `${enemy.name} braces behind its guard.`;
        case 'buff': return `${enemy.name} steels itself.`;
        case 'debuff': return `${enemy.name} means to leave ${who} ${BATTLE_STATUSES[intent.status]?.label?.toLowerCase() ?? 'worse off'}.`;
        case 'summon': return `${enemy.name} calls for help.`;
        case 'special': return `${enemy.name} lines up something nasty for ${who}.`;
        default: return `${enemy.name} goes for ${who}.`;
    }
}

/** Declares every standing enemy's intent for battle.round (telegraphed). */
export function declareIntents(battle, ctx) {
    const round = battle.round;
    battle.intents = {};
    for (const enemy of standingSide(battle, 'foe')) {
        const options = enemy.pattern.filter(entry => whenHolds(battle, enemy, entry.when));
        const pool = options.length ? options : enemy.pattern.slice(0, 1);
        const total = pool.reduce((sum, entry) => sum + entry.weight, 0);
        let pickAt = pickIndex(battleRoll(ctx, round, 'intent', enemy.id), total);
        let entry = pool[0];
        for (const option of pool) {
            if (pickAt < option.weight) {
                entry = option;
                break;
            }
            pickAt -= option.weight;
        }
        let kind = entry.kind;
        let band = entry.band;
        if (kind === 'summon' && !(battle.reserve && battle.reserve.left > 0)) {
            kind = 'attack';
            band = 'light';
        }
        const intent = { enemyId: enemy.id, kind, band, status: entry.status || null, targetId: null, area: false, label: '' };
        if (kind === 'heavy' && deadlyAllowed(ctx.tierId, enemy)) {
            intent.band = 'deadly';
            enemy.deadlyUsed = true;
        }
        // A summon with no one left to call becomes a plain attack at the front.
        const aim = kind === entry.kind ? entry.target : 'front';
        let target = null;
        if (kind === 'guard' || kind === 'buff' || kind === 'summon') {
            intent.targetId = enemy.id;
        } else if (aim === 'all' || kind === 'area') {
            intent.area = true;
            target = pickTarget(battle, enemy, 'front', ctx, round);
            intent.targetId = target?.id ?? null;
            intent.band = band === 'light' || band === 'solid' ? band : 'solid';
        } else {
            target = pickTarget(battle, enemy, aim, ctx, round);
            if (!target) {
                intent.kind = 'guard';
                intent.targetId = enemy.id;
            } else {
                intent.targetId = target.id;
            }
        }
        intent.label = intentLabel(enemy, intent, target);
        battle.intents[enemy.id] = intent;
    }
    return battle.intents;
}

// ---------------------------------------------------------------- round helpers

function newRoundLog() {
    return { actions: [], mustShow: [], downed: [], died: [], broke: [], doom: 0, escalation: 0, sheetEffects: [], fumbles: 0 };
}

function action(log, actor, verb, fields = {}) {
    const entry = { n: log.actions.length + 1, actorId: actor.id, name: actor.name, verb, ...fields };
    log.actions.push(entry);
    return entry;
}

function setup(battle, by, foe, status) {
    if (!SETUP_STATUSES.has(status) || by.side !== 'party' || by.kind === 'pc') return;
    battle.setups = battle.setups.filter(entry => !(entry.on === foe.id && entry.status === status));
    battle.setups.push({ status, by: by.id, on: foe.id, round: battle.round });
}

function applyRider(battle, by, target, rider, { critical = false } = {}) {
    if (!rider?.status || !standing(target)) return null;
    const rounds = (rider.rounds ?? BATTLE_STATUSES[rider.status]?.rounds ?? 1) * (critical ? 2 : 1);
    addBattleStatus(target, rider.status, battle.round, rounds);
    if (target.side === 'foe') setup(battle, by, target, rider.status);
    if (rider.status === 'inspired' && target.kind === 'member') target.morale = clamp(target.morale + 2, 0, MORALE_MAX);
    return rider.status;
}

function moraleShift(battle, side, delta, except = null) {
    for (const actor of standingSide(battle, side)) {
        if (actor.id === except || actor.morale === null || actor.morale === undefined) continue;
        actor.morale = clamp(actor.morale + delta, 0, MORALE_MAX);
    }
}

/** Max Health one Second Wind scar costs under the campaign's signature rule. */
export function scarCost(signatureId) {
    return isSignatureImplemented(signatureId) ? signatureFor(signatureId).scarMaxHealthCost : SCAR_MAX_HEALTH_COST;
}

/** An actor reached 0: Second Wind, downing, death or rout. */
function zeroed(battle, actor, log, { by = null, band = 'solid', critical = false, area = false, ctx }) {
    const tierId = ctx.tierId;
    if (actor.kind === 'pc') {
        if (actor.secondWinds > 0) {
            actor.secondWinds -= 1;
            actor.secondWindsSpent += 1;
            if (battle.frame === 'fight') actor.hpMax = Math.max(1, actor.hpMax - scarCost(ctx.signatureId));
            actor.hp = 1;
            log.mustShow.push(`${actor.name} spends a Second Wind and stays up.`);
            return;
        }
        actor.downed = { round: battle.round, dying: 0 };
        actor.out = 'defeated';
        log.downed.push({ actorId: actor.id, by, round: battle.round });
        log.mustShow.push(`${actor.name} goes down.`);
        return;
    }
    if (actor.kind === 'member') {
        battle.downs[actor.id] = (battle.downs[actor.id] ?? 0) + 1;
        log.downed.push({ actorId: actor.id, by, round: battle.round });
        moraleShift(battle, 'party', -2, actor.id);
        if (battle.frame !== 'fight') {
            actor.downed = { round: battle.round, dying: 0 };
            log.mustShow.push(`${actor.name} is out of this one.`);
            return;
        }
        const fate = memberAtZero(tierId, { injuries: new Array(actor.injuries).fill(0), downsThisAct: actor.downsThisAct }, { band, critical, area });
        actor.downsThisAct += 1;
        if (fate.fate === 'dead') {
            actor.downed = { round: battle.round, dying: 0 };
            actor.out = 'dead';
            log.died.push({ memberId: actor.id, cause: fate.cause });
            log.mustShow.push(`${actor.name} is dead: ${fate.cause}.`);
            return;
        }
        actor.downed = { round: battle.round, dying: fate.fate === 'dying' ? fate.rounds : 0 };
        log.mustShow.push(fate.fate === 'dying' ? `${actor.name} is down and dying.` : `${actor.name} is down.`);
        return;
    }
    actor.downed = { round: battle.round, dying: 0 };
    actor.out = battle.frame === 'fight' ? 'beaten' : 'outdone';
    log.downed.push({ actorId: actor.id, by, round: battle.round });
    log.mustShow.push(`${actor.name} is beaten.`);
    moraleShift(battle, 'foe', actor.leader ? -3 : -1);
    moraleShift(battle, 'party', 1);
}

function landPartyHarm(battle, by, target, amount, log, { tierId, ignoreGuard = false, band, critical = false }) {
    const result = applyHarm(target, amount, { ignoreGuard });
    if (result.zeroed) zeroed(battle, target, log, { by: by.id, band, critical, ctx: { tierId } });
    return result;
}

function harmText(result, target) {
    const parts = [];
    if (result.absorbed) parts.push(`${result.absorbed} absorbed`);
    if (result.guardLost) parts.push(`${result.guardLost} into ${target.side === 'party' ? 'Guard' : 'Guard'}`);
    parts.push(`${result.taken} harm`);
    if (result.guardBroke) parts.push('Guard broken');
    return parts.join(', ');
}

function fumble(battle, actor, log, ctx, { style = null } = {}) {
    const allowed = FUMBLES.filter(id => id !== 'collateral' || BATTLE_TIERS[ctx.tierId].collateral);
    const kind = allowed[pickIndex(battleRoll(ctx, battle.round, 'fumble', actor.id), allowed.length)];
    if (actor.kind === 'pc') {
        log.fumbles += 1;
        moraleShift(battle, 'party', -1, PC_ID);
    }
    switch (kind) {
        case 'recoil': {
            const result = applyHarm(actor, PARTY_HARM.light, { pastGuard: true });
            if (result.zeroed) zeroed(battle, actor, log, { by: actor.id, band: 'light', ctx });
            return `Fumble: recoil, ${result.taken} harm to ${actor.name}.`;
        }
        case 'exposed-guard':
            actor.guard = 0;
            addBattleStatus(actor, 'exposed', battle.round);
            return `Fumble: ${actor.name} is left Exposed.`;
        case 'jam':
            actor.locked[`strike:${style || 'any'}`] = 3;
            return `Fumble: ${actor.name}'s ${style || 'attack'} is jammed for 3 rounds.`;
        case 'lost-tempo':
            addBattleStatus(actor, 'lost-tempo', battle.round);
            return `Fumble: ${actor.name} loses the tempo.`;
        case 'collateral': {
            const near = standingSide(battle, 'party').find(other => other.id !== actor.id && other.kind === 'member');
            if (near) {
                const result = applyHarm(near, PARTY_HARM.light, { pastGuard: true });
                if (result.zeroed) zeroed(battle, near, log, { by: actor.id, band: 'light', ctx });
                return `Fumble: collateral, ${result.taken} harm to ${near.name}.`;
            }
            log.doom += 1;
            return 'Fumble: collateral, Doom +1.';
        }
        default:
            return 'Fumble.';
    }
}

function drawback(battle, actor, power, log, ctx) {
    const kind = power.drawback?.kind || 'recoil';
    switch (kind) {
        case 'drain':
            actor.resource.cur = Math.max(0, actor.resource.cur - 2);
            return `Drawback: ${power.name} drains ${actor.name}.`;
        case 'exposed':
            addBattleStatus(actor, 'exposed', battle.round);
            return `Drawback: ${actor.name} is left Exposed.`;
        case 'overheat':
            actor.cooldowns[power.id] = (actor.cooldowns[power.id] ?? 0) + 2;
            return `Drawback: ${power.name} overheats.`;
        case 'backlash': {
            const result = applyHarm(actor, PARTY_HARM.light, { pastGuard: true });
            addBattleStatus(actor, 'staggered', battle.round);
            if (result.zeroed) zeroed(battle, actor, log, { by: actor.id, band: 'light', ctx });
            return `Drawback: backlash, ${result.taken} harm and Staggered.`;
        }
        case 'attention':
            addBattleStatus(actor, 'marked', battle.round);
            return `Drawback: ${actor.name} draws every eye and is Marked.`;
        case 'misfire':
            addBattleStatus(actor, 'weakened', battle.round);
            return `Drawback: ${power.name} misfires and ${actor.name} is Weakened.`;
        default: {
            const result = applyHarm(actor, PARTY_HARM.light, { pastGuard: true });
            if (result.zeroed) zeroed(battle, actor, log, { by: actor.id, band: 'light', ctx });
            return `Drawback: recoil, ${result.taken} harm to ${actor.name}.`;
        }
    }
}

function againstFoe(foe) {
    const out = [];
    if (foe?.side !== 'foe') return out;
    if (hasBattleStatus(foe, 'marked')) out.push({ source: 'against:marked', value: 10 });
    if (hasBattleStatus(foe, 'lost-tempo')) out.push({ source: 'against:lost-tempo', value: 10 });
    return out;
}

/** One party check: the player's sheet rule or a member's rating rule. */
function partyCheck(battle, actor, { skill, band, extra = [], targetActor = null, sheet, ctx, slotId = actor.id }) {
    const mods = [...extra, ...againstFoe(targetActor)];
    if (actor.coordinated) mods.push({ source: 'coordinate', value: actor.coordinated });
    // Primed items and an Edge carry into the player's first check of the round.
    const primed = actor.kind === 'pc' && ctx.adventure && !ctx.primedUsed ? { adventure: ctx.adventure } : null;
    if (primed) mods.push(...primedModifiers(primed, skill));
    const edge = primed ? activeEdge(primed) : null;
    if (primed) ctx.primedUsed = true;
    const finalBand = band ?? (targetActor?.side === 'foe' ? defenceBand(targetActor, battle.frame) : 'standard');
    const { target, modifiers, rating } = actor.kind === 'pc'
        ? pcTarget({ sheet, actor, skill, band: finalBand, tierId: ctx.tierId, extra: mods, situation: battleSituation(battle, actor, targetActor) })
        : memberTarget({ actor, band: finalBand, tierId: ctx.tierId, extra: mods, frame: battle.frame });
    let roll = battleRoll(ctx, battle.round, actor.kind === 'pc' ? 'check' : 'ally', slotId);
    const dice = edge ? [roll, battleRoll(ctx, battle.round, 'check', `${slotId}:b`)] : null;
    if (dice) roll = EDGE_KEEP[edge] === 'lower' ? Math.min(...dice) : Math.max(...dice);
    const { outcome, key } = partyOutcome(roll, target, ctx.tierId);
    removeBattleStatus(actor, 'advantage');
    const record = actor.kind === 'pc'
        ? buildCheckRecord({ rating, skill, target, modifiers, roll, tier: partyTier(ctx.tierId), ...(dice ? { dice, edge } : {}) })
        : null;
    return { roll, target, outcome, key, modifiers, band: finalBand, record };
}

/** The log fields of a party check; only the player's own check carries its dice record. */
function rolled(check) {
    return { roll: check.roll, target: check.target, outcome: check.outcome, ...(check.record ? { check: check.record } : {}) };
}

function success(key) {
    return key === 'success' || key === 'criticalSuccess';
}

function landed(key) {
    return key === 'success' || key === 'criticalSuccess' || key === 'partial';
}

// ---------------------------------------------------------------- party moves

function strike(battle, actor, { targetId, style, harmBand = 'solid', extra = [], ignoreGuard = false, consumes = null, verb }, log, input) {
    const foe = battle.actors[targetId];
    if (!standing(foe)) {
        const next = standingSide(battle, 'foe').find(entry => !hasBattleStatus(entry, 'hidden'));
        if (!next) return null;
        return strike(battle, actor, { targetId: next.id, style, harmBand, extra, ignoreGuard, consumes, verb }, log, input);
    }
    const mods = [...extra];
    const position = positionModifier(actor, style, battle.frame);
    if (position) mods.push(position);
    const skill = actor.kind === 'pc' ? (style && battle.frame === 'fight' ? style : input.skill) : actor.skill;
    const check = partyCheck(battle, actor, { skill, extra: mods, targetActor: foe, sheet: input.sheet, ctx: input.ctx });
    removeBattleStatus(actor, 'hidden');
    const entry = action(log, actor, verb || 'Strike', { targetId: foe.id, targetName: foe.name, ...rolled(check) });
    if (consumes) removeBattleStatus(foe, consumes);
    if (landed(check.key)) {
        const tags = [style || skill];
        const weakness = weaknessFactor(foe, tags);
        const amount = Math.ceil(partyHarm(harmBand, check.key) * weakness.factor);
        if (weakness.weak) {
            foe.morale = clamp((foe.morale ?? 0) - 1, 0, MORALE_MAX);
            battle.revealed[foe.id] = [...new Set([...(battle.revealed[foe.id] || []), ...tags.filter(tag => foe.weak.includes(tag))])];
        }
        const result = landPartyHarm(battle, actor, foe, amount, log, { tierId: input.ctx.tierId, ignoreGuard, band: harmBand, critical: check.key === 'criticalSuccess' });
        entry.harm = result.taken;
        entry.detail = harmText(result, foe);
        if (check.key === 'criticalSuccess') actor.resource.cur = Math.min(actor.resource.max, actor.resource.cur + 1);
    } else if (check.key === 'criticalFailure') {
        entry.detail = fumble(battle, actor, log, input.ctx, { style });
    }
    return entry;
}

function foePowerEffect(battle, actor, target, power, key, rider, log, input) {
    if (power.kind === 'attack') {
        removeBattleStatus(actor, 'hidden');
        const weakness = weaknessFactor(target, [power.tags?.domain, power.kind]);
        const amount = Math.ceil(partyHarm(power.band, key) * weakness.factor);
        const result = landPartyHarm(battle, actor, target, amount, log, { tierId: input.ctx.tierId, band: power.band, critical: key === 'criticalSuccess' });
        const status = applyRider(battle, actor, target, rider, { critical: key === 'criticalSuccess' });
        return { harm: result.taken, detail: `${harmText(result, target)}${status ? `. ${target.name} is ${BATTLE_STATUSES[status].label}` : ''}` };
    }
    const status = applyRider(battle, actor, target, rider, { critical: key === 'criticalSuccess' });
    let detail = status ? `${target.name} is ${BATTLE_STATUSES[status].label}` : 'no effect';
    if (power.kind === 'utility' && success(key) && target.weak?.length) {
        battle.revealed[target.id] = [...new Set([...(battle.revealed[target.id] || []), ...target.weak])];
        detail += `; weak to ${target.weak.join(', ')}`;
    }
    return { detail };
}

function usePower(battle, actor, power, targetId, log, input, extra = []) {
    actor.resource.cur = Math.max(0, actor.resource.cur - power.cost);
    actor.cooldowns[power.id] = (power.cooldown ?? 0) + 1;
    let target = battle.actors[targetId];
    const foeKind = power.kind === 'attack' || power.kind === 'control' || power.kind === 'utility';
    if (foeKind && !standing(target)) target = standingSide(battle, 'foe').find(entry => !hasBattleStatus(entry, 'hidden')) || null;
    if (!foeKind && !standing(target)) target = actor;
    if (!target) return null;
    const mods = [...(extra || [])];
    const position = foeKind ? powerPositionModifier(actor, power, battle.frame) : null;
    if (position) mods.push(position);
    const check = partyCheck(battle, actor, {
        skill: power.skill,
        band: foeKind ? undefined : 'standard',
        extra: mods,
        targetActor: foeKind ? target : null,
        sheet: input.sheet,
        ctx: input.ctx,
    });
    const entry = action(log, actor, power.name, { targetId: target.id, targetName: target.name, ...rolled(check), powerId: power.id });
    const critical = check.key === 'criticalSuccess';
    if (check.key === 'criticalFailure') {
        entry.detail = drawback(battle, actor, power, log, input.ctx);
        return entry;
    }
    if (!landed(check.key)) return entry;
    const rider = check.key === 'partial' ? null : power.rider;
    if (foeKind) {
        // An area power lands one check on every foe it can reach, the chosen one first.
        const hit = power.target === 'area' ? areaTargets(battle, target) : [target];
        const results = hit.map(foe => foePowerEffect(battle, actor, foe, power, check.key, rider, log, input));
        entry.detail = results.map((result, index) => (hit.length > 1 ? `${hit[index].name}: ${result.detail}` : result.detail)).join('; ');
        if (power.kind === 'attack') entry.harm = results.reduce((sum, result) => sum + result.harm, 0);
        return entry;
    }
    switch (power.kind) {
        case 'guard': {
            const amount = Math.ceil(PARTY_HARM[power.band] * (critical ? 1.5 : check.key === 'partial' ? 0.5 : 1));
            target.guard += amount;
            addBattleStatus(target, 'braced', battle.round);
            entry.detail = `${target.name} gains ${amount} Guard and is Braced`;
            if (actor.kind === 'pc' && target.kind === 'member') battle.saved[target.id] = true;
            break;
        }
        case 'heal': {
            const amount = Math.ceil(PARTY_HARM[power.band] * (critical ? 1.5 : check.key === 'partial' ? 0.5 : 1));
            const healed = healActor(target, amount);
            entry.detail = `${target.name} recovers ${healed}`;
            if (actor.kind === 'pc' && target.kind === 'member') battle.saved[target.id] = true;
            break;
        }
        case 'mobility': {
            if (battle.frame === 'fight') actor.position = actor.position === 'close' ? 'mid' : 'close';
            const status = applyRider(battle, actor, actor, rider, { critical });
            entry.detail = `${actor.name} moves to ${actor.position}${status ? ` and is ${BATTLE_STATUSES[status].label}` : ''}`;
            break;
        }
        default: {
            const status = applyRider(battle, actor, target, rider, { critical });
            entry.detail = status ? `${target.name} is ${BATTLE_STATUSES[status].label}` : 'no effect';
        }
    }
    return entry;
}

function stabilise(battle, actor, targetId, skill, log, input) {
    const target = battle.actors[targetId];
    if (!target?.downed || !(target.downed.dying > 0) || target.out) return null;
    const check = partyCheck(battle, actor, { skill, band: 'standard', sheet: input.sheet, ctx: input.ctx, slotId: `${actor.id}-s` });
    const entry = action(log, actor, 'Stabilise', { targetId, targetName: target.name, ...rolled(check) });
    if (landed(check.key)) {
        target.downed.dying = 0;
        entry.detail = `${target.name} is stable`;
        log.mustShow.push(`${target.name} is stabilised.`);
    }
    return entry;
}

function memberMove(battle, actor, move, log, input) {
    switch (move.type) {
        case 'strike':
            return strike(battle, actor, { targetId: move.targetId, style: move.style, verb: FRAMES[battle.frame].verbs.strike }, log, input);
        case 'power': {
            const power = actor.powers.find(entry => entry.id === move.powerId);
            if (!power || !powerUsable(actor, power, battle.frame)) return null;
            return usePower(battle, actor, power, move.targetId, log, input);
        }
        case 'stabilise':
            return stabilise(battle, actor, move.targetId, 'survival', log, input);
        case 'study': {
            const foe = battle.actors[move.targetId];
            if (!standing(foe)) return null;
            const check = partyCheck(battle, actor, { skill: 'notice', band: 'standard', sheet: input.sheet, ctx: input.ctx });
            const entry = action(log, actor, 'Study', { targetId: foe.id, targetName: foe.name, ...rolled(check) });
            if (success(check.key) && foe.weak?.length) {
                battle.revealed[foe.id] = [...new Set([...(battle.revealed[foe.id] || []), ...foe.weak])];
                entry.detail = `weak to ${foe.weak.join(', ')}`;
            }
            return entry;
        }
        default:
            return null;
    }
}

// Guard-type moves land before the speed order.
function guardPhase(battle, plans, card, log, input) {
    const pc = battle.actors[PC_ID];
    if (card.type === 'defend' && standing(pc)) {
        const check = partyCheck(battle, pc, { skill: card.skill, band: 'standard', extra: card.extra || [], sheet: input.sheet, ctx: input.ctx });
        const gain = check.key === 'criticalSuccess' ? DEFEND_GUARD_CRIT : check.key === 'success' ? DEFEND_GUARD : check.key === 'partial' ? Math.ceil(DEFEND_GUARD / 2) : 0;
        pc.guard += gain;
        addBattleStatus(pc, 'braced', battle.round);
        const entry = action(log, pc, FRAMES[battle.frame].verbs.defend, { ...rolled(check), detail: `+${gain} ${FRAMES[battle.frame].guardLabel}, Braced` });
        if (check.key === 'criticalFailure') entry.detail += `. ${fumble(battle, pc, log, input.ctx)}`;
    }
    if (card.type === 'coordinate' && standing(pc)) {
        const member = battle.actors[card.memberId];
        const check = partyCheck(battle, pc, { skill: card.skill, band: 'standard', extra: card.extra || [], sheet: input.sheet, ctx: input.ctx });
        const entry = action(log, pc, 'Coordinate', { targetId: card.memberId, targetName: member?.name, ...rolled(check) });
        if (member && standing(member) && landed(check.key)) {
            const bonus = (member.loyalty ?? 0) >= 8 ? COORDINATE_LOYAL_BONUS : COORDINATE_BONUS;
            member.coordinated = check.key === 'partial' ? Math.ceil(bonus / 2) : bonus;
            entry.detail = `${member.name} +${member.coordinated} this round`;
        } else if (check.key === 'criticalFailure') {
            entry.detail = fumble(battle, pc, log, input.ctx);
        }
    }
    for (const [id, plan] of plans) {
        const actor = battle.actors[id];
        if (!standing(actor)) continue;
        if (plan.type === 'guard') {
            actor.guard += DEFEND_GUARD;
            addBattleStatus(actor, 'braced', battle.round);
            action(log, actor, 'Guard', { detail: `+${DEFEND_GUARD} Guard, Braced` });
            plan.done = true;
        } else if (plan.type === 'intercept') {
            const ally = battle.actors[plan.targetId];
            if (standing(ally)) {
                actor.intercepting = ally.id;
                action(log, actor, 'Intercept', { targetId: ally.id, targetName: ally.name, detail: `stands in front of ${ally.kind === 'pc' ? 'you' : ally.name}` });
            }
            plan.done = true;
        } else if (plan.type === 'power') {
            const power = actor.powers.find(entry => entry.id === plan.powerId);
            if (power?.kind === 'guard' && powerUsable(actor, power, battle.frame)) {
                usePower(battle, actor, power, plan.targetId, log, input);
                plan.done = true;
            }
        }
    }
    for (const enemy of standingSide(battle, 'foe')) {
        const intent = battle.intents[enemy.id];
        if (intent?.kind === 'guard') {
            enemy.guard += 4;
            action(log, enemy, 'Guard', { detail: '+4 Guard' });
            intent.done = true;
        }
    }
}

// ---------------------------------------------------------------- enemy moves

function interceptorFor(battle, defender) {
    return standingSide(battle, 'party').find(actor => actor.intercepting === defender.id && actor.id !== defender.id) || null;
}

function enemyAttack(battle, enemy, defender, intent, log, input, { area = false, slotId }) {
    const target = enemyTarget({ battle, enemy, defender, tierId: input.ctx.tierId });
    const roll = battleRoll(input.ctx, battle.round, 'enemy', slotId);
    const { outcome, key } = enemyOutcome(roll, target.target);
    const entry = action(log, enemy, intentVerb(intent), { targetId: defender.id, targetName: defender.name, roll, target: target.target, outcome });
    if (key === 'criticalFailure') {
        const statuses = ENEMY_HARM[intent.band]?.fumble || ['exposed'];
        for (const status of statuses) addBattleStatus(enemy, status, battle.round);
        entry.detail = `${enemy.name} overreaches and is ${statuses.map(id => BATTLE_STATUSES[id].label).join(' and ')}`;
        return entry;
    }
    if (intent.kind === 'debuff') {
        if (landed(key) && intent.status) {
            addBattleStatus(defender, intent.status, battle.round);
            entry.detail = `${defender.name} is ${BATTLE_STATUSES[intent.status].label}`;
        }
        return entry;
    }
    const amount = enemyHarm(intent.band, key, input.ctx.tierId);
    const harmTaken = defender.stance === 'aggressive' ? 0.1 : 0;
    const result = applyHarm(defender, amount, { harmTaken });
    entry.harm = result.taken;
    entry.detail = harmText(result, defender);
    if (intent.kind === 'special' && success(key) && intent.status && standing(defender)) {
        addBattleStatus(defender, intent.status, battle.round);
        entry.detail += `. ${defender.name} is ${BATTLE_STATUSES[intent.status].label}`;
    }
    if (result.zeroed) zeroed(battle, defender, log, { by: enemy.id, band: intent.band, critical: key === 'criticalSuccess', area, ctx: input.ctx });
    return entry;
}

function intentVerb(intent) {
    switch (intent.kind) {
        case 'heavy': return intent.band === 'deadly' ? 'Deadly blow' : 'Heavy blow';
        case 'area': return 'Sweeping attack';
        case 'debuff': return 'Harry';
        case 'special': return 'Special attack';
        default: return 'Attack';
    }
}

function enemyMove(battle, enemy, log, input) {
    const intent = battle.intents[enemy.id];
    if (!intent || intent.done) return;
    enemy.lastIntentKind = intent.kind;
    if (intent.kind === 'heavy' && hasBattleStatus(enemy, 'staggered')) {
        action(log, enemy, 'Heavy blow', { detail: 'Staggered, the blow never lands' });
        log.mustShow.push(`${enemy.name}'s heavy blow is cancelled.`);
        return;
    }
    if (intent.kind === 'buff') {
        addBattleStatus(enemy, intent.status || 'inspired', battle.round);
        action(log, enemy, 'Rally', { detail: `${enemy.name} is ${BATTLE_STATUSES[intent.status || 'inspired'].label}` });
        return;
    }
    if (intent.kind === 'summon') {
        if (battle.reserve && battle.reserve.left > 0) {
            battle.reserve.left -= 1;
            const added = addEnemy(battle, { template: battle.reserve.template, name: battle.reserve.name || 'Reinforcement', count: 1, index: 0, of: 1, weak: battle.reserve.weak, resist: battle.reserve.resist }, { tierId: input.ctx.tierId });
            action(log, enemy, 'Summon', { detail: `${added.name} joins the fight` });
            log.mustShow.push(`${added.name} arrives.`);
        }
        return;
    }
    if (intent.area) {
        const anchor = battle.actors[intent.targetId];
        const band = anchor?.position;
        const targets = standingSide(battle, 'party').filter(actor => battle.frame !== 'fight' || !band || actor.position === band);
        targets.forEach((defender, index) => {
            if (standing(defender)) enemyAttack(battle, enemy, defender, intent, log, input, { area: true, slotId: `${enemy.id}-a${index}` });
        });
        return;
    }
    let defender = battle.actors[intent.targetId];
    if (!standing(defender) || defender.side === enemy.side || hasBattleStatus(defender, 'hidden')) {
        defender = frontOrder(battle, standingSide(battle, 'party').filter(actor => !hasBattleStatus(actor, 'hidden')))[0];
    }
    if (!defender) return;
    const guard = interceptorFor(battle, defender);
    if (guard) defender = guard;
    enemyAttack(battle, enemy, defender, intent, log, input, { slotId: enemy.id });
}

// ---------------------------------------------------------------- player card

function pcItem(battle, pc, card, log, input) {
    const item = (input.sheet.inventory || []).find(entry => entry.key === card.itemKey);
    if (!item) return action(log, pc, 'Use item', { detail: 'nothing to use' });
    if (!battleItemFits(item.consumable, battle.frame)) return action(log, pc, 'Use item', { detail: `${item.name} is no use here` });
    const consumable = CONSUMABLES[item.consumable];
    log.sheetEffects.push({ type: 'item.use', key: item.key, source: 'battle' });
    let detail = `uses ${item.name}`;
    for (const effect of consumable?.effects || []) {
        if (effect.type === 'health' && battle.frame === 'fight') detail += `, recovers ${healActor(pc, effect.value)}`;
        if (effect.type === 'resolve' && battle.frame === 'showdown') detail += `, recovers ${healActor(pc, effect.value)}`;
        if (effect.type === 'status.remove') {
            for (const id of [effect.id, BATTLE_STATUSES[effect.id] ? effect.id : null].filter(Boolean)) {
                if (removeBattleStatus(pc, id)) detail += `, no longer ${BATTLE_STATUSES[id].label}`;
            }
            log.sheetEffects.push({ type: 'status.remove', id: effect.id, source: 'battle' });
        }
    }
    return action(log, pc, 'Use item', { detail });
}

function pcSituational(battle, pc, card, log, input) {
    const affordance = (battle.arena?.affordances || []).find(entry => entry.id === card.situationalId);
    const check = partyCheck(battle, pc, { skill: card.skill, band: card.band ?? 'standard', sheet: input.sheet, ctx: input.ctx });
    const entry = action(log, pc, affordance?.label || 'Use the ground', { ...rolled(check) });
    if (check.key === 'criticalFailure') {
        entry.detail = fumble(battle, pc, log, input.ctx);
        return entry;
    }
    if (!landed(check.key) || !affordance) return entry;
    const critical = check.key === 'criticalSuccess';
    const effect = affordance.effect || {};
    const foes = effect.on === 'foes' ? standingSide(battle, 'foe') : effect.on === 'foe' ? [standingSide(battle, 'foe').sort((a, b) => ratio(a) - ratio(b) || byId(a, b))[0]].filter(Boolean) : [];
    const details = [];
    for (const foe of foes) {
        if (effect.harm) {
            const amount = partyHarm(effect.harm, check.key);
            const result = landPartyHarm(battle, pc, foe, amount, log, { tierId: input.ctx.tierId, band: effect.harm, critical });
            details.push(`${foe.name} ${result.taken} harm`);
        }
        if (effect.status && standing(foe) && check.key !== 'partial') {
            addBattleStatus(foe, effect.status, battle.round, (BATTLE_STATUSES[effect.status].rounds) * (critical ? 2 : 1));
            details.push(`${foe.name} is ${BATTLE_STATUSES[effect.status].label}`);
        }
    }
    if (effect.on === 'self' && effect.status) {
        addBattleStatus(pc, effect.status, battle.round);
        details.push(`you are ${BATTLE_STATUSES[effect.status].label}`);
    }
    if (effect.guard) {
        pc.guard += effect.guard;
        details.push(`+${effect.guard} ${FRAMES[battle.frame].guardLabel}`);
    }
    entry.detail = details.join('; ') || 'it works';
    return entry;
}

function pcImprovise(battle, pc, card, log, input) {
    const isSelf = card.targetSide === 'self';
    const foe = !isSelf
        ? ((card.targetId && battle.actors[card.targetId]?.side === 'foe' && standing(battle.actors[card.targetId]))
            ? battle.actors[card.targetId]
            : standingSide(battle, 'foe').sort((a, b) => ratio(a) - ratio(b) || byId(a, b))[0])
        : null;
    const extra = [...(card.extra || [])];
    if (foe && hasBattleStatus(foe, 'marked')) extra.push({ source: 'against:marked', value: 10 });
    if (foe && hasBattleStatus(foe, 'lost-tempo')) extra.push({ source: 'against:lost-tempo', value: 10 });
    const band = card.band ?? (foe ? defenceBand(foe, battle.frame) : 'standard');
    const check = partyCheck(battle, pc, { skill: card.skill, band, extra, sheet: input.sheet, ctx: input.ctx });
    const entry = action(log, pc, card.label || 'Improvise', {
        targetId: isSelf ? pc.id : foe?.id,
        targetName: isSelf ? undefined : foe?.name,
        ...rolled(check),
    });
    if (check.key === 'criticalFailure') {
        entry.detail = fumble(battle, pc, log, input.ctx);
        return entry;
    }
    if (!landed(check.key)) return entry;
    const critical = check.key === 'criticalSuccess';
    const details = [];
    if (isSelf) {
        if (card.status && BATTLE_STATUSES[card.status]) {
            addBattleStatus(pc, card.status, battle.round, 1);
            details.push(`you are ${BATTLE_STATUSES[card.status].label}`);
            if (card.status === 'braced') {
                pc.guard += 2;
                details.push(`+2 ${FRAMES[battle.frame].guardLabel}`);
            }
        }
    } else if (foe && standing(foe)) {
        const cappedBand = card.harmBand === 'solid' ? 'solid' : card.harmBand === 'light' ? 'light' : null;
        if (cappedBand) {
            const amount = partyHarm(cappedBand, check.key);
            const result = landPartyHarm(battle, pc, foe, amount, log, { tierId: input.ctx.tierId, band: cappedBand, critical });
            details.push(`${foe.name} ${result.taken} harm`);
        }
        if (card.status && BATTLE_STATUSES[card.status] && standing(foe) && check.key !== 'partial') {
            addBattleStatus(foe, card.status, battle.round, 1);
            details.push(`${foe.name} is ${BATTLE_STATUSES[card.status].label}`);
        }
    }
    entry.detail = details.join('; ') || 'it works';
    return entry;
}

function pcCallout(battle, pc, card, log, input) {
    const callout = card.callout || {};
    const plan = buildBattleCalloutPlan({
        level: callout.level ?? 1,
        tierId: input.ctx.tierId,
        signatureId: input.ctx.signatureId,
        frame: battle.frame,
    });
    const guardLabel = FRAMES[battle.frame].guardLabel;
    const details = [];
    if (plan.clearGuard && pc.guard > 0) {
        details.push(`${guardLabel} broken to 0`);
        pc.guard = 0;
    } else if (plan.guardLoss > 0) {
        const lost = Math.min(pc.guard, plan.guardLoss);
        pc.guard = Math.max(0, pc.guard - plan.guardLoss);
        if (lost > 0) details.push(`-${lost} ${guardLabel}`);
    }

    const standingFoesList = standingSide(battle, 'foe');
    const leader = standingFoesList.find(f => f.defence === 'boss' || f.defence === 'elite')
        || frontOrder(battle, standingFoesList)[0]
        || standingFoesList[0]
        || null;

    if (plan.counterBand && leader && standing(pc)) {
        const rawAmount = enemyHarm(plan.counterBand, 'success', input.ctx.tierId);
        if (plan.nonLethal && battle.frame === 'fight') {
            const resolveLoss = Math.max(1, Math.min(4, Math.round(rawAmount / 2)));
            log.sheetEffects.push({ type: 'resolve', value: -resolveLoss, source: 'callout' });
            details.push(`${leader.name} turns the blunder aside (Resolve -${resolveLoss})`);
        } else {
            const before = pc.hp;
            const result = applyHarm(pc, rawAmount, { pastGuard: plan.level >= 3 });
            if (plan.safetyFloor && pc.hp < 1) {
                pc.hp = 1;
                result.taken = Math.max(0, before - pc.hp);
                result.zeroed = false;
            }
            details.push(`${leader.name} punishes the opening for ${result.taken} ${FRAMES[battle.frame].pool}`);
            if (result.zeroed && plan.lethalAllowed) {
                zeroed(battle, pc, log, { by: leader.id, band: plan.counterBand, ctx: input.ctx });
            }
        }
    }

    if (standing(pc)) {
        for (const statusId of plan.statuses) {
            if (BATTLE_STATUSES[statusId]) {
                addBattleStatus(pc, statusId, battle.round, 1);
                details.push(`you are ${BATTLE_STATUSES[statusId].label}`);
            }
        }
    }

    if (plan.moraleDelta < 0) {
        moraleShift(battle, 'party', plan.moraleDelta, PC_ID);
        details.push(`party morale ${plan.moraleDelta}`);
    }

    const summary = details.join('; ') || 'opening wasted';
    const entry = action(log, pc, 'GM Call-out', { detail: summary });
    log.mustShow.push(`GM calls out the attempt (level ${plan.level}): ${summary}.`);
    return entry;
}

function pcCard(battle, pc, card, log, input) {
    switch (card.type) {
        case 'improvise':
            return pcImprovise(battle, pc, card, log, input);
        case 'strike':
            if (card.style && pc.locked[`strike:${card.style}`]) return action(log, pc, 'Strike', { detail: 'jammed' });
            return strike(battle, pc, { targetId: card.targetId, style: card.style, harmBand: card.harmBand, extra: card.extra || [], verb: FRAMES[battle.frame].verbs.strike }, log, { ...input, skill: card.skill });
        case 'combo': {
            const rule = SETUPS[card.setup] || {};
            const foe = battle.actors[card.targetId];
            if (!standing(foe) || !hasBattleStatus(foe, card.setup)) {
                return strike(battle, pc, { targetId: card.targetId, style: card.style, harmBand: 'solid', verb: 'Follow-up' }, log, { ...input, skill: card.skill });
            }
            const entry = strike(battle, pc, {
                targetId: card.targetId, style: card.style, harmBand: card.harmBand, extra: card.extra || [],
                ignoreGuard: Boolean(rule.ignoreGuard), consumes: card.setup, verb: 'Combo',
            }, log, { ...input, skill: card.skill });
            if (rule.cancelWindup && battle.intents[card.targetId]?.kind === 'heavy') battle.intents[card.targetId].done = true;
            battle.setups = battle.setups.filter(entry2 => !(entry2.on === card.targetId && entry2.status === card.setup));
            return entry;
        }
        case 'power': {
            const power = pc.powers.find(entry => entry.id === card.powerId);
            if (!power || !powerUsable(pc, power, battle.frame)) return action(log, pc, power?.name || 'Power', { detail: 'not ready' });
            return usePower(battle, pc, power, card.targetId, log, input, card.extra);
        }
        case 'item':
            return pcItem(battle, pc, card, log, input);
        case 'reposition': {
            const check = partyCheck(battle, pc, { skill: card.skill, band: 'standard', extra: card.extra || [], sheet: input.sheet, ctx: input.ctx });
            const entry = action(log, pc, FRAMES[battle.frame].verbs.reposition, { ...rolled(check) });
            if (landed(check.key) && !hasBattleStatus(pc, 'pinned')) {
                if (battle.frame === 'fight') pc.position = card.to;
                if (success(check.key)) addBattleStatus(pc, 'advantage', battle.round);
                const edge = hasBattleStatus(pc, 'advantage') ? 'Advantage' : '';
                entry.detail = [battle.frame === 'fight' ? `now at ${pc.position}` : '', edge].filter(Boolean).join(', ') || 'no edge gained';
            } else if (check.key === 'criticalFailure') {
                entry.detail = fumble(battle, pc, log, input.ctx);
            }
            return entry;
        }
        case 'stabilise':
            return stabilise(battle, pc, card.targetId, card.skill, log, input);
        case 'situational':
            return pcSituational(battle, pc, card, log, input);
        case 'objective': {
            const objective = battle.objective;
            const check = partyCheck(battle, pc, { skill: card.skill, band: card.band ?? 'standard', extra: card.extra || [], sheet: input.sheet, ctx: input.ctx });
            const entry = action(log, pc, objective?.label || 'Objective', { ...rolled(check) });
            if (objective && landed(check.key)) {
                objective.progress += check.key === 'criticalSuccess' ? 2 : 1;
                if (objective.progress >= (objective.need ?? 2)) objective.done = true;
                entry.detail = objective.done ? 'objective complete' : `objective ${objective.progress} of ${objective.need ?? 2}`;
                if (objective.done) log.mustShow.push('The objective is done.');
            } else if (check.key === 'criticalFailure') {
                entry.detail = fumble(battle, pc, log, input.ctx);
            }
            return entry;
        }
        default:
            return null;
    }
}

// Retreat, surrender and yield resolve before anything else.
function openingCard(battle, pc, card, log, input) {
    if (card.type === 'surrender' && battle.yieldOffered) {
        action(log, pc, 'Accept surrender', { detail: 'they lay down their arms' });
        return { result: 'yielded' };
    }
    if (card.type === 'yield') {
        action(log, pc, 'Yield', { detail: 'you let them take you' });
        return { result: 'captured' };
    }
    if (card.type !== 'retreat') return null;
    const check = partyCheck(battle, pc, { skill: card.skill, band: card.band ?? battle.escape ?? 'standard', extra: card.extra || [], sheet: input.sheet, ctx: input.ctx });
    const entry = action(log, pc, FRAMES[battle.frame].verbs.retreat, { ...rolled(check) });
    const downed = sideActors(battle, 'party').filter(actor => actor.kind === 'member' && actor.downed && actor.out !== 'dead');
    const protective = standingSide(battle, 'party').some(actor => actor.kind === 'member' && actor.stance === 'protective');
    switch (check.key) {
        case 'criticalSuccess':
            entry.detail = 'everyone gets away clean';
            return { result: 'escaped', noCost: true };
        case 'success':
            if (!protective) battle.leftBehind = downed.map(actor => actor.id);
            entry.detail = battle.leftBehind.length ? 'away, but the fallen are left behind' : 'away, at a cost';
            return { result: 'escaped' };
        case 'partial': {
            battle.leftBehind = downed.map(actor => actor.id);
            for (const actor of standingSide(battle, 'party')) {
                const result = applyHarm(actor, enemyHarm('light', 'success', input.ctx.tierId), { pastGuard: true });
                if (result.zeroed) zeroed(battle, actor, log, { by: null, band: 'light', ctx: input.ctx });
            }
            entry.detail = 'away, everyone takes a parting hit';
            if (!standing(pc)) return null;
            return { result: 'escaped' };
        }
        case 'criticalFailure':
            addBattleStatus(pc, 'cornered', battle.round);
            entry.detail = `cornered. ${fumble(battle, pc, log, input.ctx)}`;
            return null;
        default:
            addBattleStatus(pc, 'lost-tempo', battle.round);
            entry.detail = 'cut off, and the tempo is lost';
            return null;
    }
}

// ---------------------------------------------------------------- end of round

function endOfRound(battle, log, input) {
    const round = battle.round;
    for (const actor of allActors(battle)) {
        if (!standing(actor)) continue;
        for (const status of actor.statuses) {
            const tick = BATTLE_STATUSES[status.id]?.tick;
            if (!tick || status.since === round) continue;
            const result = applyHarm(actor, tick, { pastGuard: true });
            if (result.taken) action(log, actor, BATTLE_STATUSES[status.id].label, { detail: `${result.taken} harm` });
            if (result.zeroed) {
                zeroed(battle, actor, log, { by: null, band: 'light', ctx: input.ctx });
                break;
            }
        }
    }
    for (const actor of allActors(battle)) {
        if (actor.side === 'party' && actor.kind === 'member' && actor.downed && actor.downed.dying > 0 && !actor.out) {
            if (actor.downed.round === round) continue;
            actor.downed.dying -= 1;
            if (actor.downed.dying <= 0) {
                actor.out = 'dead';
                log.died.push({ memberId: actor.id, cause: 'not stabilised in time' });
                log.mustShow.push(`${actor.name} dies before anyone can reach them.`);
            }
        }
    }
    for (const actor of allActors(battle)) {
        removeBattleStatus(actor, 'braced');
        tickStatuses(actor, round);
        delete actor.intercepting;
        delete actor.coordinated;
        for (const key of Object.keys(actor.cooldowns)) {
            actor.cooldowns[key] = Math.max(0, actor.cooldowns[key] - 1);
            if (!actor.cooldowns[key]) delete actor.cooldowns[key];
        }
        for (const key of Object.keys(actor.locked)) {
            actor.locked[key] = Math.max(0, actor.locked[key] - 1);
            if (!actor.locked[key]) delete actor.locked[key];
        }
        if (standing(actor) && actor.resource.max > 0) actor.resource.cur = Math.min(actor.resource.max, actor.resource.cur + 1);
    }
    for (const member of standingSide(battle, 'party').filter(actor => actor.kind === 'member')) {
        if (ratio(member) < 0.25) member.morale = clamp(member.morale - 1, 0, MORALE_MAX);
        if (hasBattleStatus(member, 'frightened')) member.morale = clamp(member.morale - 1, 0, MORALE_MAX);
        if (member.morale <= 0) {
            member.out = 'broke';
            log.broke.push(member.id);
            log.mustShow.push(`${member.name}'s nerve breaks and they flee.`);
        }
    }
    for (const foe of standingSide(battle, 'foe')) {
        if ((foe.morale ?? 1) > 0) continue;
        if (foe.defence === 'elite' || foe.defence === 'boss') {
            if (battle.onYield && !battle.yieldOffered) {
                battle.yieldOffered = true;
                log.mustShow.push(`${foe.name} offers to yield.`);
            }
            continue;
        }
        foe.out = 'fled';
        log.mustShow.push(`${foe.name} flees.`);
    }
}

function roundResult(battle) {
    const pc = battle.actors[PC_ID];
    if (!standing(pc)) return { result: 'defeat' };
    if (!standingSide(battle, 'foe').length) return { result: 'victory' };
    if (battle.objective?.done) return { result: 'victory', objective: true };
    if (battle.round >= battle.maxRounds) {
        const party = hpShare(sideActors(battle, 'party'));
        const foe = hpShare(sideActors(battle, 'foe'));
        return { result: 'broken-off', holds: foe > party ? 'foe' : 'party' };
    }
    return null;
}

// ---------------------------------------------------------------- report

function standingLine(actor) {
    const state = actor.out === 'dead' ? 'dead' : actor.out === 'fled' ? 'fled' : actor.out === 'broke' ? 'fled' : actor.downed ? 'down' : `${actor.hp} of ${actor.hpMax}`;
    return `${actor.name} ${state}.`;
}

function actionLine(entry) {
    const parts = [`${entry.n} ${entry.name}: ${entry.verb}${entry.targetName ? ` on ${entry.targetName}` : ''}.`];
    if (entry.roll !== undefined) parts.push(`roll ${entry.roll} vs ${entry.target}, ${entry.outcome}.`);
    if (entry.detail) parts.push(`${entry.detail.charAt(0).toUpperCase()}${entry.detail.slice(1)}.`);
    return parts.join(' ').replace(/\.\./g, '.');
}

/** The deterministic <battle_round_outcome> block for one round (spec 14.13). */
export function roundReport(battle, log, round) {
    const order = [...new Set(log.actions.map(entry => entry.name))].join(', ');
    const lines = [
        `<battle_round_outcome round="${round}" of="${battle.maxRounds}" frame="${battle.frame}" trust="authoritative">`,
        `ORDER: ${order || 'nobody acted'}`,
        ...log.actions.map(actionLine),
    ];
    if (log.mustShow.length) lines.push(`MUST SHOW: ${log.mustShow.join(' ')}`);
    const sideRank = actor => (actor.kind === 'pc' ? 0 : actor.side === 'party' ? 1 : 2);
    const standingOrder = allActors(battle).sort((a, b) => sideRank(a) - sideRank(b) || byId(a, b));
    lines.push(`STANDING: ${standingOrder.map(standingLine).join(' ')}`);
    const next = Object.values(battle.intents || {}).sort((a, b) => (a.enemyId < b.enemyId ? -1 : 1)).map(intent => intent.label);
    if (!battle.result && next.length) lines.push(`NEXT: ${next.join(' ')}`);
    lines.push('</battle_round_outcome>');
    return lines.join('\n');
}

export function reportHash(block) {
    return sha256Hex(block);
}

/** Template narration for a round, used without a model. */
export function roundNarration(battle, log, round) {
    const sentences = log.actions.map(entry => {
        const detail = entry.detail ? `: ${entry.detail}` : '';
        return `${entry.name} ${entry.verb.toLowerCase()}${entry.targetName ? ` against ${entry.targetName}` : ''}${detail}.`;
    });
    return [`Round ${round} of ${battle.name}.`, ...sentences, ...log.mustShow].join(' ');
}

// ---------------------------------------------------------------- finish

function bestItemKey(sheet) {
    let best = null;
    for (const item of sheet.inventory || []) {
        const value = item.bonus?.value ?? 0;
        if (!best || value > best.value) best = { key: item.key, value };
    }
    return best?.key ?? null;
}

/**
 * Member fates and the exploration effects a finished battle leaves
 * behind (spec 14.2, 14.8, 14.11).
 */
export function finishBattle(battle, { result, noCost = false, holds = null, objective = false }, { sheet, tierId }) {
    const effects = [];
    const rewards = battle.rewards || {};
    const flags = [];
    switch (result) {
        case 'victory':
            effects.push({ type: 'objective', value: rewards.objective ?? 1, source: 'battle' });
            if (rewards.flag) flags.push(rewards.flag);
            if (rewards.fact) effects.push({ type: 'fact.reveal', id: rewards.fact, source: 'battle' });
            if (rewards.loot?.key) effects.push({ type: 'item.add', item: clone(rewards.loot), source: 'battle' });
            break;
        case 'yielded':
            effects.push({ type: 'objective', value: rewards.objective ?? 1, source: 'battle' });
            if (battle.onYield) flags.push(battle.onYield);
            break;
        case 'escaped':
            if (!noCost) effects.push({ type: 'doom', value: 1, source: 'battle' });
            break;
        case 'captured': {
            if (battle.captureBranch) flags.push(battle.captureBranch);
            const key = bestItemKey(sheet);
            if (key) effects.push({ type: 'item.lose', key, source: 'battle' });
            effects.push({ type: 'doom', value: 2, source: 'battle' });
            if (sheet.supplies > 0) effects.push({ type: 'supplies', value: -sheet.supplies, source: 'battle' });
            break;
        }
        case 'broken-off':
            if (holds === 'party') effects.push({ type: 'objective', value: 1, source: 'battle' });
            else effects.push({ type: 'doom', value: 1, source: 'battle' });
            break;
        case 'defeat':
            if (battle.frame === 'chase') {
                effects.push({ type: 'doom', value: 1, source: 'battle' });
                if (sheet.supplies > 0) effects.push({ type: 'supplies', value: -1, source: 'battle' });
            }
            break;
        default:
            break;
    }
    for (const id of flags) effects.push({ type: 'flag.set', id, source: 'battle' });

    const injured = [];
    const died = [];
    const deserted = [];
    const loyalty = {};
    const fight = battle.frame === 'fight';
    const leftBehind = new Set(battle.leftBehind || []);
    for (const actor of sideActors(battle, 'party').filter(entry => entry.kind === 'member')) {
        if (actor.out === 'dead') continue;
        if (actor.out === 'broke') {
            if (desertsAfterBreak(tierId, actor.loyalty)) deserted.push({ memberId: actor.id, reason: 'their nerve broke and they did not come back' });
            else loyalty[actor.id] = (loyalty[actor.id] ?? 0) - 2;
            continue;
        }
        if (!actor.downed) {
            if (battle.saved[actor.id]) loyalty[actor.id] = (loyalty[actor.id] ?? 0) + 1;
            continue;
        }
        if (fight && leftBehind.has(actor.id) && leftBehindDies(tierId)) {
            died.push({ memberId: actor.id, cause: 'left behind' });
            continue;
        }
        if (fight && result === 'defeat' && leftBehindDies(tierId)) {
            died.push({ memberId: actor.id, cause: 'the party fell' });
            continue;
        }
        if (fight && actor.downed.dying > 0 && result === 'captured' && leftBehindDies(tierId)) {
            died.push({ memberId: actor.id, cause: 'died in captivity' });
            continue;
        }
        if (leftBehind.has(actor.id)) loyalty[actor.id] = (loyalty[actor.id] ?? 0) - 2;
        if (fight && actor.injuries < MAX_INJURIES) injured.push({ memberId: actor.id, injury: injuryFor({ injuries: new Array(actor.injuries).fill(0) }) });
    }
    return { result, effects, injured, died, deserted, loyalty, holds, noCost, objective };
}

// ---------------------------------------------------------------- round

/**
 * Resolves one round. input: { card, sheet, tierId, ctx: { seed, campaignId, turn }, tactics? }.
 * tactics (J15, optional) maps a member id to decision scores for its top moves.
 * Returns { battle, log, report, reportHash, narration, end }.
 */
export function resolveRound(previous, input) {
    const battle = clone(previous);
    const ctx = { ...input.ctx, tierId: input.tierId, signatureId: input.signatureId ?? input.ctx?.signatureId ?? null };
    const run = { sheet: input.sheet, ctx };
    const log = newRoundLog();
    const round = battle.round;
    const pc = battle.actors[PC_ID];
    for (const [memberId, stance] of Object.entries(input.stances || {})) {
        const member = battle.actors[memberId];
        if (member?.kind === 'member' && STANCES.includes(stance)) member.stance = stance;
    }
    const card = input.card || { type: 'defend', skill: FRAME_SKILLS[battle.frame].defend };
    const level = escalationLevel(battle);
    if (level > 0) {
        log.escalation += 1;
        log.mustShow.push(`The fight escalates: Doom +1, enemies +${level * 5} to hit.`);
    }
    let end = openingCard(battle, pc, card, log, run);
    if (!end) {
        const plans = new Map();
        for (const member of standingSide(battle, 'party').filter(actor => actor.kind === 'member')) {
            plans.set(member.id, { ...pickMove(battle, member, ctx, input.tactics?.[member.id] ?? null).move });
        }
        guardPhase(battle, plans, card, log, run);
        if (card.type === 'callout' && standing(pc)) {
            pcCallout(battle, pc, card, log, run);
        }
        const pcActs = !['defend', 'coordinate', 'retreat', 'callout'].includes(card.type);
        for (const actor of speedOrder(allActors(battle).filter(standing))) {
            if (roundResult({ ...battle, round: 0 })) break;
            if (!standing(actor)) continue;
            if (actor.kind === 'pc') {
                if (pcActs) pcCard(battle, actor, card, log, run);
            } else if (actor.kind === 'member') {
                const plan = plans.get(actor.id);
                if (plan && !plan.done) memberMove(battle, actor, plan, log, run);
            } else {
                enemyMove(battle, actor, log, run);
            }
        }
        endOfRound(battle, log, run);
        end = roundResult(battle);
    }
    const pcAfter = battle.actors[PC_ID];
    if (end) {
        battle.result = end.result;
        battle.intents = {};
    } else {
        battle.round = round + 1;
        battle.setups = battle.setups.filter(entry => entry.round >= round);
        declareIntents(battle, ctx);
    }
    const report = roundReport(battle, log, round);
    const hash = reportHash(report);
    battle.log = [...(battle.log || []), { round, reportHash: hash }];
    battle.previousReport = battle.lastReport ?? null;
    battle.lastReport = report;
    const finish = end ? finishBattle(battle, end, { sheet: input.sheet, tierId: input.tierId }) : null;
    if (finish) battle.rounds = round;
    return {
        battle,
        log,
        report,
        reportHash: hash,
        narration: roundNarration(battle, log, round),
        pc: { hp: pcAfter.hp, hpMax: pcAfter.hpMax, secondWindsSpent: pcAfter.secondWindsSpent - (previous.actors[PC_ID].secondWindsSpent ?? 0), pool: FRAMES[battle.frame].pool },
        end: finish,
        round,
    };
}

export function battleDigest(battle) {
    return sha256Hex(canonicalJson(battle));
}

export { inRange };
