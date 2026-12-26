import { CHOICE_TEXT_MAX, RATING_CAP } from './constants.js';
import { OUTCOMES } from './outcome.js';
import { harmAmount } from './stakes.js';
import { ROLES } from './tables/battle-v1.js';
import { SKILLS, TIERS } from './tables/v1.js';

/**
 * The Game Master's own character in the story (03 §3.8). The avatar is an
 * ordinary person in the world: it has Health, can be hurt and can die for
 * good. It helps only through an `assist` choice the player picks, which
 * spends one of a few Assist tokens for +10 on that check. Tokens never
 * refill, and nothing it does can rescue the player or cancel a failure.
 */
export const GM_AVATAR_ID = 'npc-gm-avatar';
export const GM_AVATAR_ALIAS = 'gm-avatar';
// A GM without a battle role (an imported card) takes the Support base.
export const AVATAR_DEFAULT_ROLE = 'support';
const HOUSE_ROLES = Object.freeze({ beau: 'vanguard', bella: 'controller', 'mecha-kris': 'support' });
export const ASSIST_BONUS = 10;
export const AVATAR_SKILLS = Object.freeze(['notice', 'persuade', 'melee']);
const DEFAULT_SKILLS = Object.freeze({ notice: 45, persuade: 40, melee: 25 });
const NAME_MAX = 40;

function clampSkill(value, fallback) {
    const number = Number.isInteger(value) ? value : fallback;
    return Math.max(0, Math.min(RATING_CAP, number));
}

/**
 * How each genre scales the avatar's skills (03 §3.8: 'scaled by genre').
 * A sword-and-saddle world makes the avatar handier in a fight; a drawing
 * room makes it sharper with people and clues. Missing entries stay at 1.
 */
export const GENRE_AVATAR_SCALE = Object.freeze({
    'high-fantasy': Object.freeze({ melee: 1.2 }),
    'dark-fantasy': Object.freeze({ melee: 1.2, persuade: 0.9 }),
    'cosmic-horror': Object.freeze({ notice: 1.1, melee: 0.8 }),
    'gothic-horror': Object.freeze({ notice: 1.1, melee: 0.9 }),
    cyberpunk: Object.freeze({ notice: 1.1 }),
    'space-opera': Object.freeze({ persuade: 1.1 }),
    'post-apocalypse': Object.freeze({ melee: 1.2, persuade: 0.9 }),
    'noir-detective': Object.freeze({ notice: 1.2, melee: 0.8 }),
    'weird-west': Object.freeze({ melee: 1.2 }),
    'pirate-seas': Object.freeze({ melee: 1.2 }),
    steampunk: Object.freeze({ notice: 1.1 }),
    'urban-fantasy': Object.freeze({ persuade: 1.1 }),
    wuxia: Object.freeze({ melee: 1.3, persuade: 0.9 }),
    'survival-wilderness': Object.freeze({ notice: 1.2, persuade: 0.9 }),
    'heist-caper': Object.freeze({ notice: 1.1, persuade: 1.1, melee: 0.8 }),
    'cosy-mystery': Object.freeze({ notice: 1.2, persuade: 1.2, melee: 0.5 }),
});

export function avatarSkillsFor(source, genreId = null) {
    const scale = GENRE_AVATAR_SCALE[genreId] ?? {};
    const skills = {};
    for (const skill of AVATAR_SKILLS) {
        const base = clampSkill(source?.[skill], DEFAULT_SKILLS[skill]);
        skills[skill] = clampSkill(Math.round(base * (scale[skill] ?? 1)), base);
    }
    return skills;
}

function avatarName(gm) {
    const name = String(gm?.displayName ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
    return name || 'The House';
}

/** The battle role whose base Health the avatar carries everywhere. */
export function avatarRoleFor(gm) {
    const role = gm?.avatarNpc?.role;
    if (ROLES[role]) return role;
    return HOUSE_ROLES[gm?.id] ?? AVATAR_DEFAULT_ROLE;
}

/** One Health pool: the same base the GM's battle role gets (Bella 14, Beau 22). */
export function avatarHealthFor(gm) {
    return ROLES[avatarRoleFor(gm)].hp;
}

/**
 * Builds the avatar record frozen at Begin from the GM snapshot.
 * @param {{id?: string, displayName?: string, avatarNpc?: {skills?: object}}} gm
 * @param {{tierId: string, genreId?: string|null}} options
 */
export function createAvatar(gm, { tierId, genreId = null }) {
    const tokens = TIERS[tierId]?.assistTokens ?? 0;
    const skills = avatarSkillsFor(gm?.avatarNpc?.skills ?? {}, genreId);
    const health = avatarHealthFor(gm);
    return {
        id: GM_AVATAR_ID,
        isGmAvatar: true,
        gmId: String(gm?.id ?? 'house-gm'),
        name: avatarName(gm),
        role: 'companion',
        health: { now: health, max: health },
        skills,
        assist: { left: tokens, max: tokens },
        alive: true,
        diedOnTurn: null,
        knows: [],
    };
}

export function avatarAlive(state) {
    return Boolean(state?.avatar?.alive);
}

/** The avatar can help when alive, outside battle and with a token left. */
export function assistAvailable(state) {
    const avatar = state?.avatar;
    return Boolean(avatar?.alive) && avatar.assist.left > 0 && state.mode !== 'battle';
}

/** Turns an ordinary proposal into the assist version of the same action. */
export function assistProposal(base, avatar) {
    const tail = `, with ${avatar.name} helping`;
    const room = CHOICE_TEXT_MAX - tail.length;
    const text = String(base.text).trim().replace(/[.!]+$/, '');
    const shortened = text.length > room ? text.slice(0, room).replace(/\s+\S*$/, '') : text;
    return { ...base, kind: 'assist', npc: avatar.id, text: `${shortened}${tail}` };
}

/**
 * Events that follow an assisted check. The token is spent whatever the
 * result. On a failure the avatar shares the danger and takes harm from the
 * same table as the player; it never takes the player's harm instead.
 */
export function avatarEvents(state, choice, { outcome, tierId, turn }) {
    const avatar = state.avatar;
    if (!avatar?.alive || choice?.kind !== 'assist' || choice.npc !== avatar.id) return [];
    const events = [{ type: 'avatar.assisted', turn, data: { turn, choiceId: choice.id, left: Math.max(0, avatar.assist.left - 1) } }];
    const critical = outcome === OUTCOMES.CRITICAL_FAILURE;
    if (critical || outcome === OUTCOMES.FAILURE) {
        const full = harmAmount(choice.risk, critical, tierId);
        const amount = critical ? full : Math.ceil(full / 2);
        const now = Math.max(0, avatar.health.now - amount);
        events.push({ type: 'avatar.harmed', turn, data: { turn, amount, now, alive: now > 0 } });
    }
    return events;
}

const SKILL_WORDS = Object.values(SKILLS).map(skill => skill.label.toLowerCase()).join('|');
const META_PATTERNS = [
    /\d+\s*%|\bper\s?cent\b/i,
    new RegExp(`\\b(?:${SKILL_WORDS})\\s+(?:check|roll|skill|score|rating|test|bonus)s?\\b`, 'i'),
    /\b(?:skill checks?|dice|d100|target numbers?|the odds|assist tokens?|health points|hit points|hp)\b/i,
];

/** True when an avatar line talks about the game's numbers or skills. */
export function avatarMetaTalk(text) {
    const value = String(text ?? '');
    return META_PATTERNS.some(pattern => pattern.test(value));
}

const RESCUE_VERBS = /\b(?:saves?|saved|rescues?|rescued|pulls? you|pulled you|catch(?:es)? you|caught you|drags? you|dragged you|shields? you|shielded you|takes? the (?:hit|blow)|took the (?:hit|blow)|steps? in front of you|stepped in front of you|turns? it around|turned it around|undoes|undid)\b/i;

/**
 * True when the narration credits the avatar with a rescue. Used only when
 * the ruling is a failure, where no rescue exists.
 */
export function avatarRescues(text, name) {
    const value = String(text ?? '');
    if (!name) return false;
    const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`\\b${escaped}\\b([^.!?]{0,60})`, 'gi');
    for (const match of value.matchAll(pattern)) {
        if (RESCUE_VERBS.test(match[1])) return true;
    }
    return false;
}

/** Facts the avatar may speak about: only those revealed while it lived. */
export function avatarKnows(state, world) {
    const known = new Set(state?.avatar?.knows ?? []);
    return (world?.sealed?.facts ?? []).filter(fact => known.has(fact.id));
}

/** The Game Master a kamige needs at the table, when it is not this one. */
export function hostMissing(world, gmId) {
    const wanted = world?.sealed?.kamige?.gm;
    return wanted && wanted.id !== gmId ? wanted.name : null;
}
