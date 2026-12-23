// Milestone levelling (plan 9.2 to 9.5). Code decides every level from events
// already in the campaign's log; the model never decides a level, a grant or
// a perk's effect. This module holds the reducers' state changes and the pure
// grant rules; levels-flow.js reads a batch of events and writes the levelling
// events that follow from it. Nothing here is random: a perk's effect is drawn
// from the campaign's seeded dice by the caller.

import { clone } from './canonical.js';
import { maxHealthFor, maxResolveFor } from './character.js';
import { TRAINING_CAP } from './constants.js';
import { effectiveLengthId } from './arc.js';
import { entryAllowed } from './persona-sheet.js';
import { FATE_SKILL, SKILLS } from './tables/v1.js';
import {
    ATTRIBUTE_LEVELS,
    ATTRIBUTE_LIMIT,
    DEFAULT_PACE,
    LEVEL_CAPS,
    MID_ACT_GRANTS,
    MILESTONES,
    PACES,
    PERK_EARN_EFFECTS,
    PERK_EARN_ORDER,
    PERK_GROUP_USES,
    PERK_LIMIT,
    PERK_SLOT_LEVELS,
    PERK_STOCK_TEXT,
    POWER_UPGRADE_LEVELS,
    SPECIALITY_LEVELS,
    SPECIALITY_RANK,
    START_LEVEL_HEADROOM,
    START_LEVEL_MAX,
} from './tables/levels-v1.js';

const SKILL_ORDER = Object.keys(SKILLS).filter(skill => skill !== FATE_SKILL);
const LIMIT_KEYS = { encounter: 'encounters', puzzle: 'puzzles', character: 'saved' };

/** Marks a level needs at this pace. */
export function marksNeeded(pace) {
    return PACES[pace] ?? PACES[DEFAULT_PACE];
}

/**
 * The level cap for the campaign's current length. A shortened campaign
 * keeps every level it has, so the cap never falls below the level held.
 */
export function levelCap(state) {
    const cap = LEVEL_CAPS[effectiveLengthId(state)] ?? LEVEL_CAPS.standard;
    return Math.max(cap, state?.levels?.level ?? 1);
}

/** Starting levels a build may pick for a length (plan 9.8): 1 up to the cap less 2, never above 3. */
export function startLevelChoices(lengthId) {
    const top = Math.max(1, Math.min(START_LEVEL_MAX, (LEVEL_CAPS[lengthId] ?? LEVEL_CAPS.standard) - START_LEVEL_HEADROOM));
    return Array.from({ length: top }, (_, index) => index + 1);
}

/** Checked levelling choices: { enabled, pace, startLevel }. Anything unknown takes the default. */
export function normaliseLevelChoices(input, lengthId = 'standard') {
    const raw = input && typeof input === 'object' ? input : {};
    const starts = startLevelChoices(lengthId);
    return {
        enabled: raw.enabled !== false,
        pace: Object.prototype.hasOwnProperty.call(PACES, raw.pace) ? raw.pace : DEFAULT_PACE,
        startLevel: starts.includes(raw.startLevel) ? raw.startLevel : 1,
    };
}

function emptyEarn() {
    return { groups: {}, showdown: false, mystery: false, devoted: false };
}

/** Applies levels.enabled to a state the caller owns (the reducer's handler). Runs once. */
export function applyLevelsEnabled(state, data) {
    if (state.levels || !state.sheet) return state;
    const pace = Object.prototype.hasOwnProperty.call(PACES, data.pace) ? data.pace : DEFAULT_PACE;
    state.levels = {
        version: String(data.version ?? ''),
        hash: String(data.hash ?? ''),
        source: data.source === 'opt-in' ? 'opt-in' : 'begin',
        pace,
        level: 1,
        marks: 0,
        cap: 1,
        enabledTurn: state.turn,
        sinceLevel: {},
        used: {},
        specialityUses: {},
        heldPerkSlots: 0,
        pendingPowerUpgrades: 0,
        reasons: [],
        seen: { acts: [], encounters: [], puzzles: [], saved: [], actLimits: [] },
        earn: emptyEarn(),
        history: [],
    };
    state.levels.cap = levelCap(state);
    state.sheet.level = 1;
    return state;
}

/** Keeps the cap in step with a changed length. */
export function refreshLevelCap(state) {
    if (state.levels) state.levels.cap = levelCap(state);
    return state;
}

/**
 * Counts one resolved check towards levelling: the skill since the last level
 * and in the whole campaign, its group for an earned perk, and any speciality
 * the check named.
 */
export function noteLevelUse(state, data) {
    const levels = state.levels;
    if (!levels || !data?.skill || !SKILLS[data.skill] || data.skill === FATE_SKILL) return state;
    levels.sinceLevel[data.skill] = (levels.sinceLevel[data.skill] ?? 0) + 1;
    levels.used[data.skill] = (levels.used[data.skill] ?? 0) + 1;
    const group = SKILLS[data.skill].group;
    levels.earn.groups[group] = (levels.earn.groups[group] ?? 0) + 1;
    for (const modifier of Array.isArray(data.check?.modifiers) ? data.check.modifiers : []) {
        const source = typeof modifier?.source === 'string' ? modifier.source : '';
        if (source.startsWith('speciality:')) {
            const id = source.slice('speciality:'.length);
            levels.specialityUses[id] = (levels.specialityUses[id] ?? 0) + 1;
        }
    }
    return state;
}

/** The key a milestone's limit is recorded under, or null when it has none. */
export function milestoneLimitKey(kind, ref, act) {
    const limit = MILESTONES[kind]?.limit;
    if (limit === 'act') return `${kind}:${act}`;
    return LIMIT_KEYS[limit] ? `${kind}:${ref}` : null;
}

/** True when a milestone of this kind and reference has already counted. */
export function milestoneCounted(state, kind, ref) {
    const key = milestoneLimitKey(kind, ref, state.act);
    if (!key || !state.levels) return true;
    return MILESTONES[kind].limit === 'act' ? state.levels.seen.actLimits.includes(key) : state.levels.seen[LIMIT_KEYS[MILESTONES[kind].limit]].includes(key);
}

export function applyMilestone(state, data) {
    const levels = state.levels;
    const entry = MILESTONES[data.kind];
    if (!levels || !entry) return state;
    const key = milestoneLimitKey(data.kind, data.ref, state.act);
    if (!key || milestoneCounted(state, data.kind, data.ref)) return state;
    if (entry.limit === 'act') levels.seen.actLimits.push(key);
    else levels.seen[LIMIT_KEYS[entry.limit]].push(key);
    levels.marks += Number.isInteger(data.marks) && data.marks > 0 ? data.marks : 0;
    // The milestones since the last level are the reasons the next one gives.
    (levels.reasons ??= []).push({ kind: data.kind, ref: data.ref ?? null });
    if (data.kind === 'foe-defeated') levels.earn.showdown = true;
    if (data.kind === 'mystery-solved') levels.earn.mystery = true;
    if (data.kind === 'someone-saved') levels.earn.devoted = true;
    return state;
}

function trainingOf(sheet, skill) {
    return Number.isInteger(sheet?.skills?.[skill]) ? sheet.skills[skill] : 0;
}

/**
 * Skills from most to least used: since the last level, then in the whole
 * campaign, then by training, ties by the fixed skill order.
 */
export function rankedSkills(state, { since = true, skills = SKILL_ORDER } = {}) {
    const levels = state.levels ?? {};
    return [...skills].sort((a, b) => (since ? (levels.sinceLevel?.[b] ?? 0) - (levels.sinceLevel?.[a] ?? 0) : 0)
        || (levels.used?.[b] ?? 0) - (levels.used?.[a] ?? 0)
        || trainingOf(state.sheet, b) - trainingOf(state.sheet, a)
        || SKILL_ORDER.indexOf(a) - SKILL_ORDER.indexOf(b));
}

// Hands out training amounts down a ranked list. What does not fit under the
// per-skill limit of 40 goes to the next skill on the list.
function shareTraining(sheet, ranked, amounts) {
    const out = [];
    const now = Object.fromEntries(ranked.map(skill => [skill, trainingOf(sheet, skill)]));
    let index = 0;
    for (const amount of amounts) {
        let left = amount;
        while (left > 0 && index < ranked.length) {
            const skill = ranked[index];
            const take = Math.min(left, TRAINING_CAP - now[skill]);
            if (take > 0) {
                now[skill] += take;
                left -= take;
                const given = out.find(entry => entry.skill === skill);
                if (given) {
                    given.amount += take;
                    given.now = now[skill];
                } else {
                    out.push({ skill, amount: take, now: now[skill] });
                }
            }
            index += 1;
        }
    }
    return out;
}

function attributeBehind(sheet, skill) {
    const attribute = SKILLS[skill]?.attribute;
    if (!Array.isArray(attribute)) return attribute;
    return attribute.reduce((best, name) => ((sheet.attributes?.[name] ?? 0) > (sheet.attributes?.[best] ?? 0) ? name : best), attribute[0]);
}

function attributeGrant(state) {
    for (const skill of rankedSkills(state, { since: false })) {
        const name = attributeBehind(state.sheet, skill);
        const value = state.sheet.attributes?.[name];
        if (Number.isInteger(value) && value < ATTRIBUTE_LIMIT) return { name, now: value + 1 };
    }
    return null;
}

function specialityGrant(state) {
    const list = (state.sheet?.specialities ?? []).filter(entry => entry.rank === 1);
    if (!list.length) return null;
    const uses = state.levels?.specialityUses ?? {};
    const used = state.levels?.used ?? {};
    const pick = [...list].sort((a, b) => (uses[b.id] ?? 0) - (uses[a.id] ?? 0)
        || (used[b.parent] ?? 0) - (used[a.parent] ?? 0)
        || list.indexOf(a) - list.indexOf(b))[0];
    return { id: pick.id, rank: SPECIALITY_RANK };
}

/**
 * The data of the next level.gained (plan 9.4). Mid-act: training in the two
 * skills used most since the last level and the tier's Health. At an act end:
 * the level alone, since the act break keeps today's pick of three advances.
 * A starting level (reason 'start') trains the highest-trained skills and
 * restores nothing. Levels 5 and 9 raise an attribute, 4 and 8 a speciality.
 */
export function levelGrant(state, { tierId, reasons = [], atActEnd = false }) {
    const levels = state.levels;
    const level = levels.level + 1;
    const start = reasons.some(reason => reason.kind === 'start');
    const grants = MID_ACT_GRANTS[tierId] ?? MID_ACT_GRANTS['alley-cat'];
    const ranked = start
        ? [...SKILL_ORDER].sort((a, b) => trainingOf(state.sheet, b) - trainingOf(state.sheet, a) || SKILL_ORDER.indexOf(a) - SKILL_ORDER.indexOf(b))
        : rankedSkills(state);
    const training = atActEnd ? [] : shareTraining(state.sheet, ranked, [grants.most, grants.second]);
    const marksSpent = atActEnd || start ? 0 : marksNeeded(levels.pace);
    return {
        level,
        reasons: clone(reasons),
        training,
        attribute: ATTRIBUTE_LEVELS.includes(level) ? attributeGrant(state) : null,
        speciality: SPECIALITY_LEVELS.includes(level) ? specialityGrant(state) : null,
        heal: atActEnd || start ? 0 : grants.heal,
        atActEnd: Boolean(atActEnd),
        marksSpent,
    };
}

/** Applies level.gained to a state the caller owns (the reducer's handler). */
export function applyLevelGained(state, data) {
    const levels = state.levels;
    if (!levels || !Number.isInteger(data.level) || data.level !== levels.level + 1) return state;
    const sheet = state.sheet;
    const start = (data.reasons ?? []).some(reason => reason?.kind === 'start');
    levels.level = data.level;
    sheet.level = data.level;
    levels.marks = Math.max(0, levels.marks - (Number.isInteger(data.marksSpent) ? data.marksSpent : 0));
    if (data.marksSpent > 0) levels.reasons = [];
    for (const entry of data.training ?? []) {
        if (Number.isInteger(entry?.amount) && entry.amount > 0 && Number.isInteger(sheet.skills?.[entry.skill])) {
            sheet.skills[entry.skill] = Math.min(TRAINING_CAP, sheet.skills[entry.skill] + entry.amount);
        }
    }
    const attribute = data.attribute;
    if (attribute && Number.isInteger(sheet.attributes?.[attribute.name]) && Number.isInteger(attribute.now)) {
        const before = sheet.attributes[attribute.name];
        const now = Math.min(ATTRIBUTE_LIMIT, attribute.now);
        sheet.attributes[attribute.name] = now;
        if (attribute.name === 'endurance') {
            const delta = maxHealthFor(now) - maxHealthFor(before);
            sheet.health.max += delta;
            sheet.health.now = Math.min(sheet.health.max, sheet.health.now + delta);
        }
        if (attribute.name === 'presence') {
            const delta = maxResolveFor(now) - maxResolveFor(before);
            sheet.resolve.max += delta;
            sheet.resolve.now = Math.min(sheet.resolve.max, sheet.resolve.now + delta);
        }
    }
    const speciality = (sheet.specialities ?? []).find(entry => entry.id === data.speciality?.id);
    if (speciality && data.speciality.rank > speciality.rank) speciality.rank = Math.min(SPECIALITY_RANK, data.speciality.rank);
    if (Number.isInteger(data.heal) && data.heal > 0) {
        sheet.health.now = Math.min(sheet.health.max, sheet.health.now + data.heal);
    }
    // Skipped levels at a starting level open no perk slot and no power upgrade.
    if (!start && PERK_SLOT_LEVELS.includes(data.level)) levels.heldPerkSlots += 1;
    if (!start && POWER_UPGRADE_LEVELS.includes(data.level) && state.powers?.cards?.length) levels.pendingPowerUpgrades += 1;
    for (const reason of data.reasons ?? []) {
        if (reason?.kind === 'act-complete' && Number.isInteger(reason.ref) && !levels.seen.acts.includes(reason.ref)) levels.seen.acts.push(reason.ref);
    }
    levels.sinceLevel = {};
    levels.history.push({
        level: data.level,
        turn: state.turn,
        act: state.act,
        atActEnd: Boolean(data.atActEnd),
        reasons: clone(data.reasons ?? []),
        training: (data.training ?? []).filter(entry => SKILLS[entry?.skill] && Number.isInteger(entry.amount)).map(entry => ({ skill: entry.skill, amount: entry.amount })),
        attribute: attribute?.name ?? null,
        speciality: speciality ? speciality.id : null,
    });
    return state;
}

function owned(sheet, effectId, param) {
    const same = (id, value) => id === effectId && (value ?? null) === (param ?? null);
    return (sheet.perks ?? []).some(entry => same(entry.effectId, entry.param))
        || (sheet.traits ?? []).some(entry => same(entry.edgeId, entry.edgeParam));
}

function topSkillOf(state, group) {
    const skills = group ? SKILL_ORDER.filter(skill => SKILLS[skill].group === group) : SKILL_ORDER;
    return rankedSkills(state, { since: false, skills })[0];
}

/** The earn condition the log holds since the last perk, in the fixed order, or null. */
export function perkEarnReason(state) {
    const earn = state.levels?.earn;
    if (!earn) return null;
    for (const reason of PERK_EARN_ORDER) {
        if (reason === 'group-uses' && Object.values(earn.groups).some(count => count >= PERK_GROUP_USES)) return reason;
        if (reason === 'showdown-won' && earn.showdown) return reason;
        if (reason === 'mystery-solved' && earn.mystery) return reason;
        if (reason === 'devoted' && earn.devoted) return reason;
    }
    return null;
}

/**
 * The catalogue entries an earned perk may take for a reason: not already
 * owned, allowed on the tier, in the table's draw order.
 */
export function perkOptions(state, reason, { tierId }) {
    const table = PERK_EARN_EFFECTS[reason];
    if (!table) return [];
    const groups = state.levels.earn.groups;
    const group = reason === 'group-uses'
        ? ['combat', 'utility', 'social'].sort((a, b) => (groups[b] ?? 0) - (groups[a] ?? 0))[0]
        : null;
    const out = [];
    for (const effectId of table.effects) {
        const kind = effectId.split('-')[0];
        const param = kind === 'group' ? group : kind === 'skill' ? topSkillOf(state, table.group) : null;
        if (!entryAllowed(effectId, param, { side: 'edge', tierId })) continue;
        if (owned(state.sheet, effectId, param)) continue;
        out.push({ effectId, param });
    }
    return out;
}

/**
 * The perk.earned data for a held slot, or null when nothing may be earned
 * yet (no sheet pack, no held slot, the perk limit reached, no earn
 * condition in the log, or every matching entry already owned). `roll` is a
 * seeded 1 to 100 die that picks among the options.
 */
export function perkGrant(state, { tierId, roll }) {
    const levels = state.levels;
    if (!levels || !state.sheetPack || levels.heldPerkSlots < 1) return null;
    if ((state.sheet.perks ?? []).length >= PERK_LIMIT) return null;
    const reason = perkEarnReason(state);
    if (!reason) return null;
    const options = perkOptions(state, reason, { tierId });
    if (!options.length) return null;
    const pick = options[(Math.max(1, roll) - 1) % options.length];
    return {
        level: levels.level,
        effectId: pick.effectId,
        param: pick.param,
        ...PERK_STOCK_TEXT[reason],
        earnedBy: reason,
        stock: true,
    };
}

/** Applies perk.earned to a state the caller owns (the reducer's handler). */
export function applyPerkEarned(state, data) {
    const levels = state.levels;
    if (!levels || !state.sheetPack || levels.heldPerkSlots < 1) return state;
    const perks = state.sheet.perks ??= [];
    if (perks.length >= PERK_LIMIT) return state;
    const earned = perks.filter(entry => Number.isInteger(entry.earnedAt)).length;
    perks.push({
        id: `e${earned + 1}`,
        name: String(data.name ?? ''),
        sentence: String(data.sentence ?? ''),
        effectId: String(data.effectId ?? ''),
        param: data.param ?? null,
        groundedIn: '',
        earnedAt: Number.isInteger(data.level) ? data.level : levels.level,
        earnedBy: String(data.earnedBy ?? ''),
        earnedTurn: state.turn,
        stock: data.stock === true,
    });
    levels.heldPerkSlots -= 1;
    levels.earn = emptyEarn();
    return state;
}

/** Applies perk.named: a model's words for an earned perk that still has its stock words. */
export function applyPerkNamed(state, data) {
    const perk = (state.sheet?.perks ?? []).find(entry => entry.id === data.id && entry.stock === true);
    if (!perk || typeof data.name !== 'string' || !data.name || typeof data.sentence !== 'string') return state;
    perk.name = data.name;
    perk.sentence = data.sentence;
    perk.stock = false;
    return state;
}
