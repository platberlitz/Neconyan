import { clone, sha256Hex } from './canonical.js';
import { resourceFor } from './frames.js';
import { budgetFor, clampPowerSheet } from './powers.js';
import {
    BATTLE_TIERS,
    LOYALTY_MAX,
    MAX_ACTIVE_MEMBERS,
    MAX_INJURIES,
    MAX_RESERVE_MEMBERS,
    MORALE_MAX,
    ROLES,
    ROLE_ORDER,
    STANCES,
} from './tables/battle-v1.js';

// The party (spec 14.11): members, their loyalty and morale, injuries and
// the permanence of death and desertion. Every function here is pure.

export const MEMBER_SCHEMA = 'bk.member/1';
export const MEMBER_ID_MAX = 24;
export const MAX_STARTERS = 2;
export const MEMBER_ID_PATTERN = /^[a-z][a-z0-9-]{0,23}$/;
export const INJURY_HP_COST = 4;
export const INJURY_RATING_COST = 5;
export const INJURY_GROUPS = ['combat', 'utility', 'social'];

const RESERVED_IDS = new Set(['pc']);

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

export function isMemberId(id) {
    return typeof id === 'string' && MEMBER_ID_PATTERN.test(id) && !RESERVED_IDS.has(id) && !id.startsWith('e-');
}

/**
 * A valid member id from a name of any length. Short slugs stay as they are;
 * a slug too long for the id pattern is cut and given a short hash of the
 * whole slug, so two long names that share a start still differ.
 */
export function memberIdFor(text, fallback = 'ally') {
    const slug = String(text ?? '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    const base = /^[a-z]/.test(slug) ? slug : [fallback, slug].filter(Boolean).join('-');
    if (isMemberId(base)) return base;
    const tag = sha256Hex(base).slice(0, 4);
    const cut = `${base.slice(0, MEMBER_ID_MAX - tag.length - 1).replace(/-+$/, '')}-${tag}`;
    return isMemberId(cut) ? cut : `${fallback}-${tag}`;
}

export function startMorale(member) {
    return clamp(5 + Math.floor((member.loyalty ?? 5) / 2), 0, MORALE_MAX);
}

/**
 * A member sheet. hpMax is the act-one value before injuries; battleStats()
 * scales it for the act and takes injuries off.
 */
export function buildMember({ id, npcId = null, name, role, powers = [], loyalty = 5, stance = 'balanced', gm = null, genreId = 'cosmic-horror' }) {
    if (!isMemberId(id)) throw new TypeError(`Bad member id: ${id}`);
    const base = ROLES[role];
    if (!base) throw new TypeError(`Unknown role: ${role}`);
    const resource = resourceFor(genreId);
    const trust = clamp(Math.trunc(loyalty), 0, LOYALTY_MAX);
    return {
        schema: MEMBER_SCHEMA,
        id,
        npcId,
        name: String(name).slice(0, 40),
        role,
        gm,
        hpMax: base.hp,
        guardMax: base.guard,
        resource: { label: resource.label, max: base.resource },
        speed: base.speed,
        rating: base.rating,
        powers: clone(powers),
        loyalty: trust,
        morale: startMorale({ loyalty: trust }),
        stance: STANCES.includes(stance) ? stance : 'balanced',
        injuries: [],
        downsThisAct: 0,
        status: 'reserve',
    };
}

const GM_DRAFTS = {
    beau: {
        name: 'Beau',
        role: 'vanguard',
        draft: {
            mode: 'custom',
            cards: [
                { name: 'Silver Tray Parry', description: 'The tray comes up exactly where the blow was going to land.', domain: 'martial', kind: 'guard', skill: 'defence', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, drawback: 'exposed' },
                { name: 'Impeccable Timing', description: 'One quick step and a low sweep leave the foe off balance.', domain: 'martial', kind: 'attack', skill: 'melee', band: 'solid', target: 'single', range: 'close', cost: 2, cooldown: 1, rider: { status: 'staggered', rounds: 1 }, drawback: 'exposed' },
            ],
        },
    },
    bella: {
        name: 'Bella',
        role: 'controller',
        draft: {
            mode: 'custom',
            cards: [
                { name: 'Withering Appraisal', description: 'One look, head to toe, and every flaw is suddenly public.', domain: 'social', kind: 'control', skill: 'intimidate', band: 'light', target: 'single', range: 'mid', cost: 2, cooldown: 1, rider: { status: 'exposed', rounds: 2 }, drawback: 'attention' },
                { name: 'House Rules', description: 'Nobody leaves the table until she says so.', domain: 'social', kind: 'control', skill: 'persuade', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'pinned', rounds: 2 }, drawback: 'attention' },
            ],
        },
    },
    'mecha-kris': {
        name: 'Mecha-Kris',
        role: 'support',
        draft: {
            mode: 'custom',
            cards: [
                { name: 'Watch My Hands', description: 'He steps into the angle and calls the line before the blow lands.', domain: 'martial', kind: 'guard', skill: 'defence', band: 'light', target: 'ally', range: 'mid', cost: 1, cooldown: 2, drawback: 'exposed' },
                { name: 'One More Question', description: 'One literal follow-up question that stops a bluff in its tracks.', domain: 'social', kind: 'control', skill: 'persuade', band: 'light', target: 'single', range: 'mid', cost: 1, cooldown: 2, rider: { status: 'pinned', rounds: 2 }, drawback: 'attention' },
            ],
        },
    },
};

export const GM_MEMBER_IDS = Object.keys(GM_DRAFTS);

/** Beau (Vanguard), Bella (Controller), or Mecha-Kris (Support), when the GM also plays a character. */
export function gmMember(gmId, { tierId = 'alley-cat', genreId = 'cosmic-horror' } = {}) {
    const entry = GM_DRAFTS[gmId];
    if (!entry) throw new TypeError(`Unknown GM member: ${gmId}`);
    const sheet = clampPowerSheet(entry.draft, budgetFor(tierId, { member: true }), { genreId, allowedDomains: ['martial', 'social'] });
    return buildMember({ id: gmId, name: entry.name, role: entry.role, powers: sheet.cards, loyalty: 7, gm: gmId, genreId });
}

/** A scenario ally from world.sealed.allies, its powers clamped to the member budget. */
export function allyMember(entry, { tierId = 'alley-cat', genreId = 'cosmic-horror' } = {}) {
    const sheet = clampPowerSheet(entry.powers ?? null, budgetFor(tierId, { member: true }), { genreId });
    return buildMember({
        id: isMemberId(entry.id) ? entry.id : memberIdFor(entry.id ?? entry.name, 'ally'),
        npcId: entry.npcId ?? null,
        name: entry.name,
        role: entry.role,
        powers: sheet.cards.slice(0, 2),
        loyalty: entry.loyalty ?? 5,
        stance: entry.stance ?? 'balanced',
        genreId,
    });
}

export function emptyParty() {
    return { active: [], reserve: [], members: {}, fallen: [], parted: [] };
}

/** Adds a member to the active line if there is room, else to the reserve. */
export function joinParty(party, member) {
    const next = clone(party);
    if (next.members[member.id] || next.fallen.some(entry => entry.id === member.id)) return next;
    const slot = next.active.length < MAX_ACTIVE_MEMBERS ? 'active' : next.reserve.length < MAX_RESERVE_MEMBERS ? 'reserve' : null;
    if (!slot) return next;
    next.members[member.id] = { ...clone(member), status: slot };
    next[slot].push(member.id);
    return next;
}

/** Health and the rest for a battle in the given act. */
export function battleStats(member, actFactor = 1) {
    const injuries = member.injuries?.length ?? 0;
    return {
        hpMax: Math.max(1, Math.round(member.hpMax * actFactor) - injuries * INJURY_HP_COST),
        guardMax: member.guardMax,
        resourceMax: member.resource.max,
        speed: member.speed,
        rating: Math.max(5, member.rating - injuries * INJURY_RATING_COST),
    };
}

export function standingMembers(party) {
    return party.active.filter(id => party.members[id]?.status === 'active');
}

/**
 * What happens to a member brought to 0 (spec 14.8). Returns
 * { fate: 'downed' | 'dying' | 'dead', rounds, cause }.
 */
export function memberAtZero(tierId, member, { band = 'solid', critical = false, area = false } = {}) {
    const rule = BATTLE_TIERS[tierId].memberAtZero;
    const injuries = member.injuries?.length ?? 0;
    const downs = member.downsThisAct ?? 0;
    if (rule !== 'injure' && injuries >= MAX_INJURIES) return { fate: 'dead', rounds: 0, cause: 'one injury too many' };
    const heavy = band === 'heavy' || band === 'deadly';
    switch (rule) {
        case 'injure':
        case 'downed':
            return { fate: 'downed', rounds: 0, cause: null };
        case 'stabilise-2':
            if (critical) return { fate: 'dead', rounds: 0, cause: 'a critical blow' };
            if (heavy) return { fate: 'dead', rounds: 0, cause: 'a heavy blow' };
            if (area) return { fate: 'dead', rounds: 0, cause: 'a blow that caught everyone' };
            if (downs >= 1) return { fate: 'dead', rounds: 0, cause: 'downed twice in one act' };
            return { fate: 'dying', rounds: 2, cause: null };
        case 'stabilise-1':
            if (critical) return { fate: 'dead', rounds: 0, cause: 'a critical blow' };
            if (heavy) return { fate: 'dead', rounds: 0, cause: 'a heavy blow' };
            return { fate: 'dying', rounds: 1, cause: null };
        default:
            throw new TypeError(`Unknown member rule: ${rule}`);
    }
}

/** Whether a member left downed on the field dies (spec 14.8). */
export function leftBehindDies(tierId) {
    return BATTLE_TIERS[tierId].memberAtZero !== 'injure';
}

/** Whether a member whose morale broke leaves for good. */
export function desertsAfterBreak(tierId, loyalty) {
    return loyalty <= BATTLE_TIERS[tierId].desertLoyalty;
}

export function injuryFor(member) {
    const n = (member.injuries?.length ?? 0);
    return { group: INJURY_GROUPS[n % INJURY_GROUPS.length], hp: INJURY_HP_COST, rating: INJURY_RATING_COST, n: n + 1 };
}

export function adjustLoyalty(member, delta) {
    return clamp((member.loyalty ?? 5) + delta, 0, LOYALTY_MAX);
}

/**
 * Validates a party change (POST /campaigns/:id/party). Returns null when
 * fine, else { status, code, message }.
 */
export function partyChangeError(party, active) {
    if (!Array.isArray(active) || active.some(id => typeof id !== 'string')) {
        return { status: 400, code: 'bad_party', message: 'Name the members who should be active.' };
    }
    if (new Set(active).size !== active.length) return { status: 400, code: 'bad_party', message: 'A member is listed twice.' };
    if (active.length > MAX_ACTIVE_MEMBERS) return { status: 409, code: 'party_full', message: `At most ${MAX_ACTIVE_MEMBERS} members can be active.` };
    for (const id of active) {
        const member = party.members[id];
        if (!member || member.status === 'dead' || member.status === 'deserted') {
            return { status: 400, code: 'unknown_member', message: 'That member is not in your party.' };
        }
    }
    const known = [...party.active, ...party.reserve];
    if (known.length - active.length > MAX_RESERVE_MEMBERS) {
        return { status: 409, code: 'party_full', message: `At most ${MAX_RESERVE_MEMBERS} members can wait in reserve.` };
    }
    return null;
}

/** Applies a validated change: listed members go active, the rest wait in reserve. */
export function changeParty(party, active) {
    const next = clone(party);
    const known = [...next.active, ...next.reserve];
    next.active = [...active];
    next.reserve = known.filter(id => !active.includes(id));
    for (const id of next.active) next.members[id].status = 'active';
    for (const id of next.reserve) next.members[id].status = 'reserve';
    return next;
}

export function roleRank(role) {
    return ROLE_ORDER.indexOf(role);
}
