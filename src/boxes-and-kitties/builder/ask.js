// The Game Master's wording of a question round (plan 1.5, 3.13). Finds the
// Voice Sheet the way play does (gm-voice-source.js), lists the names a round
// must keep, checks every line the 'build-ask' step wrote, applies the house
// voice rules and falls back to plain words line by line. The plain wording
// stays the question's meaning: it is what later steps receive. Game Master
// cards, Voice Sheets and packs are only read here, never written.

import { HOUSE_GMS, housePackFor, packHash } from '../content/gm-packs.js';
import { gmVoiceSheet } from '../gm-voice-source.js';
import { CUSTOM_GM_PATTERN, readGmPack } from '../gms.js';
import { findBannedNameHits } from '../prompts/banned-names.js';
import { enforceHouseVoiceOnText, houseVoicePolicy, stripKaomoji } from '../prompts/house-voice.js';
import { QUESTION_MAX } from '../modules/build-shared.js';
import { cleanLine } from '../modules/json-reply.js';
import { clone } from '../rules/canonical.js';

export const GREETING_MAX = 400;

/**
 * Who asks a round: the build's Game Master as play would voice them, or
 * null when none is picked or the picked one is no longer there.
 * @returns {{gm: {id: string, kind: string, displayName: string, voiceSheet: object}, askedBy: object, adapting: boolean} | {unavailable: string} | null}
 */
export function resolveAsker(root, build) {
    const gmId = build?.setup?.gm ?? null;
    if (!gmId) return null;
    if (Object.hasOwn(HOUSE_GMS, gmId)) {
        const pack = housePackFor(gmId);
        return {
            gm: { id: pack.id, kind: pack.kind, displayName: pack.displayName, voiceSheet: gmVoiceSheet(pack) },
            askedBy: { gmId: pack.id, kind: 'house', displayName: pack.displayName, packHash: packHash(pack) },
            adapting: false,
        };
    }
    if (!CUSTOM_GM_PATTERN.test(gmId)) return { unavailable: 'unknown_gm' };
    let pack = null;
    try {
        pack = readGmPack(root, gmId);
    } catch {
        pack = null;
    }
    if (!pack) return { unavailable: 'unknown_gm' };
    // A custom Game Master speaks with their saved sheet; while it is still being
    // adapted, or when adapting failed, that is the fallback sheet, as in play.
    return {
        gm: { id: pack.id, kind: 'custom', displayName: pack.displayName, voiceSheet: gmVoiceSheet({ id: pack.id, kind: 'custom', voiceSheet: pack.voiceSheet }) },
        askedBy: { gmId: pack.id, kind: 'custom', displayName: pack.displayName, packHash: packHash(pack) },
        adapting: pack.status === 'adapting',
    };
}

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function mentions(text, name) {
    return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(name)}(?![\\p{L}\\p{N}])`, 'iu').test(String(text ?? ''));
}

/** Every name the build knows: invited characters, the persona, its people, ally, places and title. */
export function knownNames(build, material = null) {
    const parts = build?.parts ?? {};
    const names = [
        ...(material?.cards ?? []).map(card => card.name),
        material?.persona?.name,
        ...(parts.cast?.value ?? []).map(person => person?.name),
        parts.ally?.value?.name,
        ...(parts.core?.value?.places ?? []),
        parts.premise?.value?.title,
    ];
    return [...new Set(names.filter(name => typeof name === 'string' && name.trim().length >= 2).map(name => name.trim()))];
}

/** The names each question mentions; the voiced line must keep every one. */
export function namesIn(questions, names) {
    return Object.fromEntries(questions.map(question => [question.id, names.filter(name => mentions(question.plain, name))]));
}

function bannedNames(text, allowNames, prose) {
    return new Set(findBannedNameHits(text, { prose: prose ?? undefined, allowNames }).map(hit => hit.name.toLowerCase()));
}

/** The house voice rules, applied the way play applies them; a custom Game Master follows their own sheet. */
function inVoice(text, gm, { greeting = false } = {}) {
    if (houseVoicePolicy(gm)) return enforceHouseVoiceOnText(text, gm, { ensureKaomoji: greeting });
    return gm.voiceSheet?.kaomoji === 'none' ? stripKaomoji(text, { strict: true }) : text;
}

/**
 * Checks a 'build-ask' reply against the plain round. A line is kept only
 * when it answers one of the round's ids once, fits the length cap, keeps
 * every name its question names and brings in no banned name; otherwise that
 * question stays in plain words. Extra ids are dropped. No proofreader or
 * dialogue humaniser runs on these lines: the Game Master's wording is kept as
 * the model wrote it, apart from the house voice rules.
 * @returns {{greeting: string, voiced: Record<string, string|null>, fallbacks: {id: string, reason: string}[]}}
 */
export function checkVoicedRound(gm, questions, reply, { names = [], prose = null } = {}) {
    const wanted = new Map(questions.map(question => [question.id, question]));
    const byId = new Map();
    const duplicate = new Set();
    for (const line of reply?.lines ?? []) {
        if (!wanted.has(line.id)) continue;
        if (byId.has(line.id)) duplicate.add(line.id);
        else byId.set(line.id, line.text);
    }
    const perQuestion = namesIn(questions, names);
    const voiced = {};
    const fallbacks = [];
    for (const question of questions) {
        const fail = reason => {
            voiced[question.id] = null;
            fallbacks.push({ id: question.id, reason });
        };
        const raw = byId.get(question.id);
        if (raw === undefined) {
            fail('missing');
            continue;
        }
        if (duplicate.has(question.id)) {
            fail('duplicate');
            continue;
        }
        if (raw.length > QUESTION_MAX) {
            fail('too_long');
            continue;
        }
        const clean = cleanLine(raw, QUESTION_MAX);
        const text = clean ? inVoice(clean, gm) : '';
        if (!text) {
            fail('empty');
            continue;
        }
        if (text.length > QUESTION_MAX) {
            fail('too_long');
            continue;
        }
        if (perQuestion[question.id].some(name => !mentions(text, name))) {
            fail('name_dropped');
            continue;
        }
        const before = bannedNames(question.plain, names, prose);
        if ([...bannedNames(text, names, prose)].some(name => !before.has(name))) {
            fail('banned_name');
            continue;
        }
        voiced[question.id] = text;
    }
    let greeting = '';
    const rawGreeting = typeof reply?.greeting === 'string' ? reply.greeting : '';
    if (rawGreeting && rawGreeting.length <= GREETING_MAX) {
        const clean = cleanLine(rawGreeting, GREETING_MAX);
        const text = clean ? inVoice(clean, gm, { greeting: true }) : '';
        if (text && text.length <= GREETING_MAX && bannedNames(text, names, prose).size === 0) greeting = text;
    }
    return { greeting, voiced, fallbacks };
}

/**
 * The build with one round's wording laid over it. The plain wording, the
 * suggestions and the answers are left exactly as they were.
 * @param {{askedBy: object|null, greeting?: string, voiced?: Record<string, string|null>, voiceFailed?: string|null}} wording
 */
export function withRoundWording(build, roundId, { askedBy, greeting = '', voiced = {}, voiceFailed = null }) {
    const index = build.interview.rounds.findIndex(round => round.id === roundId);
    if (index < 0) return null;
    const next = clone(build);
    const round = next.interview.rounds[index];
    round.askedBy = askedBy ? { ...askedBy } : null;
    round.greeting = greeting;
    round.voiceFailed = voiceFailed;
    for (const question of round.questions) question.voiced = Object.hasOwn(voiced, question.id) ? voiced[question.id] : null;
    return next;
}
