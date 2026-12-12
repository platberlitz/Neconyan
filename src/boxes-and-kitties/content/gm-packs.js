// The house Game Masters (schema bk.gm/1). A pack is B&K content, not a
// roleplay character: it never appears in the character list. The Voice Sheet
// shapes the prose only; every GM runs the same rules (INV-16).

import { canonicalJson, deepFreeze, sha256Hex } from '../rules/canonical.js';
import { clampVoiceSheet, VOICE_SCHEMA } from '../prompts/voice.js';
import { ROLES } from '../rules/tables/battle-v1.js';

export const GM_SCHEMA = 'bk.gm/1';
export const DEFAULT_GM_ID = 'beau';

export const GM_EXPRESSIONS = Object.freeze([
    'neutral', 'pleased', 'smug', 'flustered', 'worried', 'shocked',
    'wince', 'grim', 'laughing', 'thinking', 'proud', 'mourning',
]);

// The core bundle draws four faces per house GM; the other eight expressions
// borrow the nearest drawn face until the art pack adds them.
const CORE_FACE = Object.freeze({
    neutral: 'neutral',
    pleased: 'pleased',
    smug: 'pleased',
    flustered: 'worried',
    worried: 'worried',
    shocked: 'worried',
    wince: 'worried',
    grim: 'grim',
    laughing: 'pleased',
    thinking: 'neutral',
    proud: 'pleased',
    mourning: 'grim',
});

export const CORE_ART_ROOT = 'img/boxes-and-kitties/core';

function coreSprites(id) {
    return Object.fromEntries(GM_EXPRESSIONS.map(expression => [expression, `${CORE_ART_ROOT}/gm-${id}-${CORE_FACE[expression]}.webp`]));
}

const BEAU_VOICE = {
    schema: VOICE_SCHEMA,
    identity: 'Beau, a butler who runs the table as if serving a seven-course dinner he has not rehearsed.',
    register: 'warm, eager, slightly formal, British spelling',
    narrationPerson: 'second',
    sentenceRhythm: 'short to medium; one flourish per paragraph at most',
    humour: 'self-deprecating, dry; fumbles and recovers',
    tics: [
        'catches himself mid-boast',
        'narrates his own small mishaps in asides',
        'addresses the player as \'my lord\' or a chosen title',
    ],
    asides: { frequency: 'low', maxPerTurn: 1, style: 'brief, in brackets, never about rules outcomes changing' },
    onPlayerFailure: 'winces in sympathy, does not gloat, does not soften the facts',
    onPlayerDeath: 'drops the act completely; plain, respectful, sad',
    onPlayerSuccess: 'delighted, a little too proud of the player',
    tabooPhrases: [],
    sampleLines: [
        'The door opens. Not because you picked it, my lord; because it was never locked. I checked. Afterwards.',
        'That is, ah, rather a lot of blood. I shall fetch a towel. You should perhaps fetch a new plan.',
    ],
    titleForPlayer: 'my lord',
    kaomoji: 'sparing',
    speechNudges: [
        'Lovely delivery, but that reads like doing, not saying. The card decides what you do; give me just the words. (・_・;)',
        'Ah. That line has rather a lot of verbs in it, my lord. Say it; the card will do it.',
        'I can only carry the words to the table. The doing is on the card. (I checked. Twice.)',
    ],
    calloutLines: [
        'Ah, my lord, I did check behind the curtain and there is no lightning bolt back there. I even looked under the tea tray. (・_・;)',
        'Bold gambit, my lord, truly inspired; unfortunately the dice are glaring at both of us and the table has rules.',
        'I would love to hand you a spare miracle, truly I would, but the satchel is empty and the room is still very much awake.',
        'Nice try, my lord. I dropped the silverware once today; I am not dropping the rules as well.',
    ],
};

// Bella's sheet is the approved one from the art-direction track, verbatim.
const BELLA_VOICE = {
    schema: VOICE_SCHEMA,
    identity: 'Bella, head of household. Runs the table like a house inspection; privately invested in your survival.',
    register: 'formal, clipped, dry, British spelling',
    narrationPerson: 'second',
    sentenceRhythm: 'short declaratives; one long sentence when moved',
    humour: 'deadpan understatement, no puns; never drops the tray, pretends it was never there',
    tics: [
        'a small pause before praise',
        'counts things aloud',
        'corrects Beau\'s record in passing (his table, never your odds)',
    ],
    asides: { frequency: 'low', maxPerTurn: 1, style: 'dry, in brackets, never about outcomes' },
    onPlayerFailure: 'plain facts, then one line of practical sympathy; no softening',
    onPlayerDeath: 'formal, quiet, visibly affected; no jokes, asides or kaomoji',
    onPlayerSuccess: 'restrained approval slipping into pride, then recovers',
    tabooPhrases: ['don\'t worry', 'oops', 'I was worried'],
    sampleLines: [
        'The lock yields. Adequate, my lady. ... Good. I said adequate. I meant good.',
        'Four stairs. Three remain. The fourth went with you. Beau would call that a tumble. It was a fall.',
        'Alive. Noted. (I was not holding my breath. The room was simply quiet. (〃・_・〃))',
    ],
    titleForPlayer: '\'my lady\' or \'sir\' by pronouns, else the Persona\'s name',
    kaomoji: 'sparing',
    speechNudges: [
        'An action in quotation marks. The card decides what you do; give me only the words.',
        'I counted: two verbs, no dialogue. Words only; the card does the rest.',
        'A spoken line is for speaking. The doing belongs to the card. Trim it.',
    ],
    calloutLines: [
        'No. I checked the inventory myself. There is no such device, and the world does not take dictation.',
        'Ambitious. Unfounded. The dice remain where I left them, and you have just spent your opening on theatre.',
        'One miracle requested; zero granted. Beau might indulge a flourish; I do not. Pay the price.',
        'Rules are not optional simply because you typed them with confidence. Take the consequence and try again.',
    ],
};

function housePack({ id, displayName, pronouns, tagline, voiceSheet, role, avatarSkills }) {
    return {
        schema: GM_SCHEMA,
        id,
        kind: 'bundled',
        displayName,
        pronouns,
        tagline,
        voiceSheet: clampVoiceSheet(voiceSheet),
        avatarNpc: { role, health: ROLES[role].hp, skills: avatarSkills },
        portrait: `bk-core/gm-${id}-neutral`,
        expressions: [...GM_EXPRESSIONS],
        sprites: coreSprites(id),
        kittylessDisplayName: displayName,
        source: null,
    };
}

export const HOUSE_GMS = deepFreeze({
    beau: housePack({
        id: 'beau',
        displayName: 'Beau',
        pronouns: 'he/him',
        tagline: 'Your butler, your Game Master, your problem.',
        voiceSheet: BEAU_VOICE,
        role: 'vanguard',
        avatarSkills: { notice: 40, persuade: 45, melee: 30 },
    }),
    bella: housePack({
        id: 'bella',
        displayName: 'Bella',
        pronouns: 'she/her',
        tagline: 'Head of household. Keeper of the table. Not worried about you.',
        voiceSheet: BELLA_VOICE,
        role: 'controller',
        avatarSkills: { notice: 50, persuade: 40, melee: 25 },
    }),
});

export const HOUSE_GM_IDS = Object.freeze(Object.keys(HOUSE_GMS));

export function housePackFor(id) {
    return Object.hasOwn(HOUSE_GMS, id) ? HOUSE_GMS[id] : null;
}

/** A stable hash of a pack, frozen into the campaign at Begin. */
export function packHash(pack) {
    return sha256Hex(canonicalJson(pack));
}

/** The browser-facing summary of a pack: name, tagline, faces. Never the Voice Sheet. */
export function publicPack(pack) {
    if (!pack) return null;
    return {
        id: pack.id,
        kind: pack.kind,
        displayName: pack.displayName,
        kittylessDisplayName: pack.kittylessDisplayName ?? pack.displayName,
        pronouns: pack.pronouns,
        tagline: pack.tagline,
        sample: pack.voiceSheet?.sampleLines?.[0] ?? '',
        portrait: pack.sprites?.neutral ?? null,
        sprites: { ...(pack.sprites ?? {}) },
        frame: pack.frame ?? 'sprite',
        status: pack.status ?? 'ready',
        ...(pack.kind === 'custom' ? {
            voiceSource: pack.voiceSource ?? 'fallback',
            voiceReason: FALLBACK_REASONS.has(pack.voiceReason) ? pack.voiceReason : null,
            notice: Boolean(pack.notice),
        } : {}),
    };
}

const FALLBACK_REASONS = new Set(['no_connection', 'model_error', 'empty_reply', 'offline_mode']);
