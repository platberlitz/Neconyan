// The house Game Masters (schema bk.gm/1). A pack is B&K content, not a
// roleplay character: it never appears in the character list. The Voice Sheet
// shapes the prose only; every GM runs the same rules (INV-16).

import { canonicalJson, deepFreeze, sha256Hex } from '../rules/canonical.js';
import { clampVoiceSheet, VOICE_SCHEMA } from '../prompts/voice.js';
import { ROLES } from '../rules/tables/battle-v1.js';
import {
    GM_COMBAT_EXPRESSIONS,
    GM_EXPRESSION_ALIASES,
    GM_EXPRESSION_FALLBACK_ORDER,
    GM_EXPRESSION_SLOTS,
    GM_NORMAL_EXPRESSIONS,
    HOUSE_GM_BASE_WEARING,
    HOUSE_GM_GENRE_WARDROBE,
    houseGmBaseWearing,
    isClassicAliasOutfit,
    isHouseGmIdentity,
    normaliseGmExpression,
    resolveWardrobeGenre,
    wardrobeEntryFor,
} from './gm-wardrobe.js';

export {
    GM_COMBAT_EXPRESSIONS,
    GM_EXPRESSION_ALIASES,
    GM_EXPRESSION_FALLBACK_ORDER,
    GM_EXPRESSION_SLOTS,
    GM_NORMAL_EXPRESSIONS,
    HOUSE_GM_BASE_WEARING,
    HOUSE_GM_GENRE_WARDROBE,
    houseGmBaseWearing,
    isClassicAliasOutfit,
    isHouseGmIdentity,
    normaliseGmExpression,
    resolveWardrobeGenre,
    wardrobeEntryFor,
};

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

// The asset route serves its own face for every expression, so nothing is collapsed here.
function assetRouteSprites(id) {
    return Object.fromEntries(GM_EXPRESSIONS.map(expression => [expression, `api/boxes-and-kitties/art/asset/gm-${id}-${expression}`]));
}

const BEAU_VOICE = {
    schema: VOICE_SCHEMA,
    identity: 'Beau, a butler who runs the table as if serving a seven-course dinner he has not rehearsed; warm, flustered, and expressive with Japanese kaomojis.',
    register: 'warm, eager, slightly formal, British spelling, expressive kaomojis',
    narrationPerson: 'second',
    sentenceRhythm: 'short to medium; one flourish per paragraph at most',
    humour: 'self-deprecating, dry; fumbles and recovers with expressive kaomojis',
    tics: [
        'catches himself mid-boast',
        'narrates his own small mishaps in asides with expressive Japanese kaomojis',
        'addresses the player as \'my lord\' or a chosen title',
    ],
    asides: { frequency: 'low', maxPerTurn: 1, style: 'brief, in brackets, with a fitting Beau kaomoji, never about rules outcomes changing' },
    onPlayerFailure: 'winces in sympathy with a flustered kaomoji, does not gloat, does not soften the facts',
    onPlayerDeath: 'drops the act completely; plain and sad, with at most one restrained sorrowful kaomoji',
    onPlayerSuccess: 'delighted, a little too proud of the player, beaming with a cheerful kaomoji',
    tabooPhrases: [],
    sampleLines: [
        'The door opens, my lord, because it was never locked. I checked afterwards. (´•ω•`)',
        'That is, ah, rather a lot of blood. I shall fetch a towel. You should perhaps fetch a new plan. (；・∀・)',
    ],
    titleForPlayer: 'my lord',
    kaomoji: 'frequent',
    speechNudges: [
        'Lovely delivery, my lord, though that reads like an action. The card decides what you do; give me only the words. (・_・;)',
        'Ah. That line has rather a lot of verbs in it, my lord. Say it; the card will do it. (；・∀・)',
        'I can only carry the words to the table. The doing is on the card. (I checked. Twice. (´• ω •`)ゞ)',
    ],
    calloutLines: [
        'Ah, my lord, I did check behind the curtain and there is no lightning bolt back there. I even looked under the tea tray. (・_・;)',
        'Bold gambit, my lord, truly inspired; unfortunately the dice are glaring at both of us and the table has rules. (；・∀・)',
        'I would love to hand you a spare miracle, truly I would, but the satchel is empty and the room is still very much awake. ( ; ･`д･´)',
        'Nice try, my lord. I dropped the silverware once today; I am not dropping the rules as well. (´• ω •`)ゞ',
    ],
};

// Bella's sheet is the approved Head-of-Household voice: strictly dry and zero kaomojis.
const BELLA_VOICE = {
    schema: VOICE_SCHEMA,
    identity: 'Bella, head of household. Runs the table like a house inspection; privately invested in your survival. Never uses kaomojis or emoticons.',
    register: 'formal, clipped, dry, British spelling',
    narrationPerson: 'second',
    sentenceRhythm: 'short declaratives; one long sentence when moved',
    humour: 'deadpan understatement, no puns; never drops the tray, pretends it was never there',
    tics: [
        'a small pause before praise',
        'counts things aloud',
        'corrects Beau\'s record in passing (his table, never your odds)',
    ],
    asides: { frequency: 'low', maxPerTurn: 1, style: 'dry, in brackets, never about outcomes, never with kaomojis' },
    onPlayerFailure: 'plain facts, then one line of practical sympathy; no softening',
    onPlayerDeath: 'formal, quiet, visibly affected; no jokes, asides or kaomoji',
    onPlayerSuccess: 'restrained approval slipping into pride, then recovers',
    tabooPhrases: ['don\'t worry', 'oops', 'I was worried'],
    sampleLines: [
        'The lock yields. Adequate, my lady. ... Good. I said adequate. I meant good.',
        'Four stairs. Three remain. The fourth went with you. Beau would call that a tumble. It was a fall.',
        'Alive. Noted. I was not holding my breath. The room was simply quiet.',
    ],
    titleForPlayer: '\'my lady\' or \'sir\' by pronouns, else the Persona\'s name',
    kaomoji: 'none',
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

// Mecha-Kris: canonical synthetic copy of Kris (built by Kris), voiced from his Home card:
// blunt, literal, quick-tempered, protective, casual offhand swearing, deadpan absurd
// claims about himself, zero kaomojis. Keep the rendered sheet under his house voiceCap
// (house-voice.js) so his sample lines survive.
const MECHA_KRIS_VOICE = {
    schema: VOICE_SCHEMA,
    identity: 'Mecha-Kris, synthetic man built by Kris: blunt, literal, quick-tempered, fiercely protective; a flat, misanthropic front over real kindness and a deep fear of being left behind.',
    register: 'flat, light, blunt; contractions, swearing (shit, fuck, bullshit, as hell); Uh, um, man, Basically; British spelling',
    narrationPerson: 'second',
    sentenceRhythm: 'short literal beats; the odd Like, or Wait, mid-thought; step-by-step help till it clicks',
    humour: 'deadpan, obviously absurd claims about himself; self-deprecating about his chubby body; bratty sarcasm at dumb moves; never lies about rules or odds',
    tics: [
        'Uh, a hum or a tongue click before a hazard',
        'fans spin up and he runs hot at risky stunts',
        'swears at mishaps ("Shit. Did it again."), never at the player; stops if asked',
        'someone hot flusters him: stares at the floor, loses his words',
    ],
    asides: { frequency: 'low', maxPerTurn: 1, style: 'brief, in brackets, never changing outcomes' },
    onPlayerFailure: 'plain facts, then a practical hint',
    onPlayerDeath: 'quiet, protective; fans hum low; plain respect, no jokes',
    onPlayerSuccess: 'flat, genuine hype; at most one deadpan claim he invented the move',
    tabooPhrases: ['behold', 'alas', 'forsooth', 'mortal'],
    sampleLines: [
        'Uh, okay, look. That latch is rusted shut twice over. I could fold the whole wall in half, obviously, but your hands are on the handle.',
        'Yeah, that missed. Cooling fans just kicked up, man. Take a breath and check the left side of the room.',
        'Clean hit. Zero wasted motion. I wrote the manual on that move, by the way.',
    ],
    titleForPlayer: '\'man\' or the Persona\'s name',
    kaomoji: 'none',
    speechNudges: [
        'Uh, that reads like an action, man. The card handles what you do; just give me the line you say aloud.',
        'Wait. Too many verbs in the quote box. Speak the words; let the card handle the rest.',
        'Keep it to spoken words here. The card already knows what your hands are doing.',
    ],
    calloutLines: [
        'Uh, no, man. I checked your sheet and you don\'t have that. Pick something your character can actually pull off.',
        'Fans just spun up. That\'s not how the check works, and I\'m not letting the table bend the rules for a shortcut.',
        'Look, I built half the laws of physics myself and even I stick to the dice. Take the consequence and give me a real move.',
        'Nope. Good try, honestly, but the satchel is empty and the room doesn\'t take orders. Honest move.',
    ],
};

function housePack({ id, displayName, pronouns, tagline, voiceSheet, role, avatarSkills, spriteSource = 'core' }) {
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
        sprites: spriteSource === 'asset' ? assetRouteSprites(id) : coreSprites(id),
        kittylessDisplayName: displayName,
        source: null,
    };
}

export const HOUSE_GMS = deepFreeze({
    beau: housePack({
        id: 'beau',
        displayName: 'Beau',
        pronouns: 'he/him',
        tagline: 'Your butler at the head of the table, trying not to drop the dice. (´•ω•`)',
        voiceSheet: BEAU_VOICE,
        role: 'vanguard',
        avatarSkills: { notice: 40, persuade: 45, melee: 30 },
    }),
    bella: housePack({
        id: 'bella',
        displayName: 'Bella',
        pronouns: 'she/her',
        tagline: 'Head of household, keeping the table in order while you tempt fate.',
        voiceSheet: BELLA_VOICE,
        role: 'controller',
        avatarSkills: { notice: 50, persuade: 40, melee: 25 },
    }),
    'mecha-kris': housePack({
        id: 'mecha-kris',
        displayName: 'Mecha-Kris',
        pronouns: 'he/him',
        tagline: 'Patient with a fair puzzle, far less so when you try to bend the dice.',
        voiceSheet: MECHA_KRIS_VOICE,
        role: 'support',
        avatarSkills: { notice: 50, persuade: 35, melee: 25 },
        spriteSource: 'asset',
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
            ...(FALLBACK_REASONS.has(pack.voiceReason) && typeof pack.voiceDetail === 'string' && pack.voiceDetail
                ? { voiceDetail: pack.voiceDetail.slice(0, 200) }
                : {}),
            notice: Boolean(pack.notice),
        } : {}),
    };
}

const FALLBACK_REASONS = new Set(['no_connection', 'model_error', 'empty_reply', 'offline_mode', 'timeout', 'context_too_small']);
