// Soft-state diffs (plan 5.7, schema bk.soft/1): the descriptive layer a model
// may propose after a turn. Every field is bounded by code; anything outside a
// bound is dropped so the previous value stays. A soft diff never touches
// health, Doom, items, flags, clues, rerolls or endings: it can only become a
// scene patch and one journal line.

import { EXPRESSIONS } from './prompts/narration-format.js';
import { promptLikeScore, sanitiseText } from './prompts/sanitise.js';

export const SOFT_SCHEMA = 'bk.soft/1';
export const SOFT_LIMITS = Object.freeze({ sceneTitle: 60, drive: 160, journal: 160, npcsPresent: 3, npcExpressions: 3 });
export const TIME_ADVANCES = Object.freeze(['none', 'minutes', 'hours', 'day']);
export const ART_MOODS = Object.freeze(['calm', 'tense', 'grim', 'wonder', 'action', 'sorrow']);
export const TIMES_OF_DAY = Object.freeze(['dawn', 'day', 'dusk', 'night']);
export const SOFT_KEYS = Object.freeze(['sceneTitle', 'location', 'timeAdvance', 'npcsPresent', 'npcExpressions', 'drive', 'journal', 'mood', 'timeOfDay']);

const KEY_ALIASES = Object.freeze({
    scenetitle: 'sceneTitle',
    title: 'sceneTitle',
    scene: 'sceneTitle',
    location: 'location',
    place: 'location',
    where: 'location',
    timeadvance: 'timeAdvance',
    time: 'timeAdvance',
    timepassed: 'timeAdvance',
    npcspresent: 'npcsPresent',
    present: 'npcsPresent',
    npcs: 'npcsPresent',
    whoispresent: 'npcsPresent',
    npcexpressions: 'npcExpressions',
    expressions: 'npcExpressions',
    expression: 'npcExpressions',
    drive: 'drive',
    journal: 'journal',
    mood: 'mood',
    artcuemood: 'mood',
    artmood: 'mood',
    timeofday: 'timeOfDay',
    artcuetimeofday: 'timeOfDay',
    daytime: 'timeOfDay',
    artcue: 'artCue',
});

const VALUE_ALIASES = Object.freeze({
    timeAdvance: {
        none: 'none', no: 'none', nothing: 'none', '0': 'none', moments: 'minutes',
        minute: 'minutes', minutes: 'minutes', afewminutes: 'minutes',
        hour: 'hours', hours: 'hours', anhour: 'hours', afewhours: 'hours',
        day: 'day', aday: 'day', days: 'day', overnight: 'day', nextday: 'day',
    },
    mood: {
        calm: 'calm', peaceful: 'calm', quiet: 'calm',
        tense: 'tense', suspense: 'tense', uneasy: 'tense', tension: 'tense',
        grim: 'grim', dark: 'grim', bleak: 'grim',
        wonder: 'wonder', awe: 'wonder', magical: 'wonder',
        action: 'action', frantic: 'action', exciting: 'action',
        sorrow: 'sorrow', sad: 'sorrow', melancholy: 'sorrow', grief: 'sorrow',
    },
    timeOfDay: {
        dawn: 'dawn', morning: 'dawn', sunrise: 'dawn',
        day: 'day', daytime: 'day', midday: 'day', noon: 'day', afternoon: 'day',
        dusk: 'dusk', evening: 'dusk', sunset: 'dusk', twilight: 'dusk',
        night: 'night', midnight: 'night', nighttime: 'night',
    },
});

const NOBODY = new Set(['none', 'nobody', 'noone', 'empty', '']);
const TAG = /<[^>\n]*>/;
const LINK = /\b(?:https?:\/\/|www\.)\S+/i;
const MACRO = /\{\{|\}\}/;
const LINE_PREFIX = /^\s*(?:[-*\u2022+>]|\d+[.)])\s*/;
const KEY_LINE = /^([A-Za-z][A-Za-z _.-]{0,30}?)\s*[:=]\s*(.*)$/;

function squash(value) {
    return String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Drops markdown emphasis, code ticks and wrapping quotes around a value. */
export function unmark(value) {
    return String(value ?? '')
        .replace(/\*\*|__|`/g, '')
        .replace(/^\s*["'\u201C\u2018]+|["'\u201D\u2019]+\s*$/g, '')
        .trim();
}

/**
 * One short line of model text, made safe: tags, links and lines that read
 * like instructions are rejected outright. Over the limit the text is dropped
 * ('drop') or cut at a sentence ('cap').
 * @returns {string} '' when rejected
 */
export function modelText(value, { max, overflow = 'drop' } = {}) {
    if (typeof value !== 'string') return '';
    const raw = unmark(value);
    if (!raw || TAG.test(raw) || LINK.test(raw) || MACRO.test(raw) || promptLikeScore(raw) > 0) return '';
    const text = sanitiseText(raw, { max: 4000 }).replace(/\s+/g, ' ').trim();
    if (!text) return '';
    if (text.length <= max) return text;
    if (overflow !== 'cap') return '';
    const cut = sanitiseText(text, { max });
    return cut.length <= max ? cut : '';
}

/**
 * The first JSON value of one kind in a reply, with any chatter or code fence
 * around it ignored. Null when there is none or it does not parse.
 * @param {string} text
 * @param {'{'|'['} open
 */
export function firstJson(text, open) {
    const source = String(text ?? '');
    const close = open === '[' ? ']' : '}';
    const start = source.indexOf(open);
    const end = source.lastIndexOf(close);
    if (start < 0 || end <= start) return null;
    try {
        const value = JSON.parse(source.slice(start, end + 1));
        const wanted = open === '[' ? Array.isArray(value) : value && typeof value === 'object' && !Array.isArray(value);
        return wanted ? value : null;
    } catch {
        return null;
    }
}

function canonicalKey(raw) {
    return KEY_ALIASES[squash(raw)] ?? null;
}

function enumValue(kind, raw) {
    return VALUE_ALIASES[kind][squash(raw)] ?? null;
}

function listOf(value) {
    if (Array.isArray(value)) return value.map(item => (typeof item === 'string' ? unmark(item) : item));
    const text = unmark(value);
    if (NOBODY.has(squash(text))) return [];
    return text.split(/\s*[,;]\s*|\s+and\s+/).map(unmark).filter(Boolean);
}

function expressionsOf(value) {
    if (Array.isArray(value)) {
        return value
            .filter(item => item && typeof item === 'object')
            .map(item => ({ npc: String(item.npc ?? item.id ?? ''), expression: String(item.expression ?? '') }));
    }
    if (value && typeof value === 'object') {
        return Object.entries(value).map(([npc, expression]) => ({ npc, expression: String(expression ?? '') }));
    }
    return listOf(value).map(entry => {
        const match = String(entry).match(/^([A-Za-z0-9_-]+)\s*(?:\(\s*([A-Za-z]+)\s*\)|[=:]\s*([A-Za-z]+)|\s+([A-Za-z]+))$/);
        return match ? { npc: match[1], expression: match[2] ?? match[3] ?? match[4] } : null;
    }).filter(Boolean);
}

function artCueOf(value, raw) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (value.mood !== undefined) raw.mood = value.mood;
        if (value.timeOfDay !== undefined) raw.timeOfDay = value.timeOfDay;
        return;
    }
    for (const token of listOf(String(value ?? '').replace(/\b(?:mood|time\s*of\s*day)\s*[=:]\s*/gi, ''))) {
        if (enumValue('mood', token) && raw.mood === undefined) raw.mood = token;
        else if (enumValue('timeOfDay', token) && raw.timeOfDay === undefined) raw.timeOfDay = token;
    }
}

function assign(raw, key, value, unknown) {
    const canonical = canonicalKey(key);
    if (!canonical) {
        unknown.push(String(key).trim().slice(0, 40));
        return;
    }
    if (canonical === 'artCue') {
        artCueOf(value, raw);
        return;
    }
    if (raw[canonical] === undefined) raw[canonical] = value;
}

/**
 * Reads `key: value` lines with closed keys; a JSON object as the fallback.
 * Unknown keys are listed in `unknown` and never reach the diff.
 * @returns {{raw: object, unknown: string[], found: number}}
 */
export function parseSoftLines(text) {
    const raw = {};
    const unknown = [];
    const source = String(text ?? '');
    for (const line of source.split('\n')) {
        const body = unmark(line.replace(LINE_PREFIX, ''));
        const match = body.match(KEY_LINE);
        if (!match || /^https?$/i.test(match[1].trim())) continue;
        assign(raw, match[1], match[2], unknown);
    }
    let found = Object.keys(raw).length;
    if (!found) {
        const object = firstJson(source, '{');
        for (const [key, value] of Object.entries(object ?? {})) {
            if (key === 'schema') continue;
            assign(raw, key, value, unknown);
        }
        found = Object.keys(raw).length;
    }
    return { raw, unknown, found };
}

const EXACT_KEYS = new Set([...SOFT_KEYS, 'artCue'].map(squash));

/** A line written as one of the closed keys by its exact name, such as `mood: tense`. */
export function isSoftKeyLine(line) {
    const match = unmark(String(line ?? '').replace(LINE_PREFIX, '')).match(KEY_LINE);
    return Boolean(match) && EXACT_KEYS.has(squash(match[1]));
}

function locationsOf(world) {
    return world?.sealed?.locations ?? [];
}

function castOf(world) {
    return world?.sealed?.cast ?? [];
}

function byIdOrName(list, value) {
    const wanted = squash(value);
    if (!wanted) return null;
    return list.find(entry => squash(entry.id) === wanted) ?? list.find(entry => squash(entry.name) === wanted) ?? null;
}

/** The current location, its sealed exits, and a worse exit a critical failure already forced this turn. */
export function allowedLocations(state, world) {
    const here = state?.scene?.location ?? null;
    const allowed = new Set(here ? [here] : []);
    const place = locationsOf(world).find(entry => entry.id === here);
    for (const id of [...(place?.links ?? []), ...(place?.exits ?? [])]) allowed.add(typeof id === 'string' ? id : id?.id);
    for (const effect of state?.current?.effects ?? []) {
        if (effect?.type === 'scene.move' && effect.location) allowed.add(effect.location);
    }
    allowed.delete(undefined);
    return allowed;
}

/** NPC ids travelling with the player: active or reserve party members drawn from the cast. */
export function travellingNpcs(state) {
    const party = state?.party ?? {};
    const ids = [...(party.active ?? []), ...(party.reserve ?? [])];
    return new Set(ids.map(id => party.members?.[id]?.npcId).filter(Boolean));
}

function homeOf(member) {
    return [member.location, ...(Array.isArray(member.locations) ? member.locations : [])].filter(Boolean);
}

/** Living roster NPCs who may be in the scene at a location. */
export function eligibleNpcs(state, world, location) {
    const travelling = travellingNpcs(state);
    return new Set(castOf(world)
        .filter(member => state?.npcs?.[member.id]?.alive !== false)
        .filter(member => homeOf(member).includes(location) || travelling.has(member.id))
        .map(member => member.id));
}

/**
 * Checks a raw soft diff against the campaign. Returns only the fields that
 * pass, in bk.soft/1 shape, plus the keys that were dropped.
 * @param {object} raw from parseSoftLines
 * @param {{state: object, world: object}} bounds full world, including sealed parts
 * @returns {{value: object, dropped: string[], fields: number}}
 */
export function validateSoftDiff(raw, { state, world }) {
    const value = { schema: SOFT_SCHEMA };
    const dropped = [];
    const input = raw && typeof raw === 'object' ? { ...raw } : {};
    // In a kamige the scene chart alone decides the place and who is there.
    if (state?.kamige) for (const key of ['location', 'npcsPresent']) delete input[key];
    const text = (key, max) => {
        if (input[key] === undefined) return;
        const clean = modelText(String(input[key] ?? ''), { max });
        if (clean) value[key] = clean;
        else dropped.push(key);
    };
    text('sceneTitle', SOFT_LIMITS.sceneTitle);
    text('drive', SOFT_LIMITS.drive);
    text('journal', SOFT_LIMITS.journal);

    let location = state?.scene?.location ?? null;
    if (input.location !== undefined) {
        const allowed = allowedLocations(state, world);
        const place = byIdOrName(locationsOf(world), unmark(input.location));
        if (place && allowed.has(place.id)) {
            value.location = place.id;
            location = place.id;
        } else {
            dropped.push('location');
        }
    }

    if (input.timeAdvance !== undefined) {
        const time = enumValue('timeAdvance', unmark(input.timeAdvance));
        if (time) value.timeAdvance = time;
        else dropped.push('timeAdvance');
    }

    const eligible = eligibleNpcs(state, world, location);
    if (input.npcsPresent !== undefined) {
        const ids = [];
        let bad = false;
        for (const entry of listOf(input.npcsPresent)) {
            const member = byIdOrName(castOf(world), typeof entry === 'string' ? entry : '');
            if (!member || !eligible.has(member.id)) bad = true;
            else if (!ids.includes(member.id)) ids.push(member.id);
        }
        if (ids.length > SOFT_LIMITS.npcsPresent) dropped.push('npcsPresent');
        else {
            if (bad) dropped.push('npcsPresent:entry');
            if (ids.length || !bad) value.npcsPresent = ids;
        }
    }

    if (input.npcExpressions !== undefined) {
        // Without a cast list, a move brings the roster of the new place, as the scene patch does.
        const fallbackCast = location === state?.scene?.location ? state?.scene?.npcsPresent ?? [] : [...eligible].slice(0, SOFT_LIMITS.npcsPresent);
        const present = new Set(value.npcsPresent ?? fallbackCast);
        const kept = [];
        for (const entry of expressionsOf(input.npcExpressions)) {
            const member = byIdOrName(castOf(world), entry.npc);
            const expression = squash(entry.expression);
            if (member && present.has(member.id) && EXPRESSIONS.includes(expression) && !kept.some(item => item.npc === member.id)) {
                kept.push({ npc: member.id, expression });
            } else {
                dropped.push('npcExpressions:entry');
            }
        }
        if (kept.length && kept.length <= SOFT_LIMITS.npcExpressions) value.npcExpressions = kept;
        else if (kept.length) dropped.push('npcExpressions');
    }

    const artCue = {};
    for (const key of ['mood', 'timeOfDay']) {
        if (input[key] === undefined) continue;
        const picked = enumValue(key, unmark(input[key]));
        if (picked) artCue[key] = picked;
        else dropped.push(`artCue.${key}`);
    }
    if (Object.keys(artCue).length) value.artCue = artCue;

    return { value, dropped, fields: Object.keys(value).length - 1 };
}

/**
 * The scene patch a validated diff makes: only scene fields, merged onto the
 * previous scene by the reducer. A move without a cast list takes the roster.
 * @returns {object|null} null when nothing changes
 */
export function softScenePatch(soft, state, world) {
    if (!soft || typeof soft !== 'object') return null;
    const scene = state?.scene ?? {};
    const patch = {};
    if (soft.sceneTitle) patch.title = soft.sceneTitle;
    const charted = Boolean(state?.kamige);
    if (!charted && soft.location && soft.location !== scene.location) {
        patch.location = soft.location;
        if (!Array.isArray(soft.npcsPresent)) patch.npcsPresent = [...eligibleNpcs(state, world, soft.location)].slice(0, SOFT_LIMITS.npcsPresent);
    }
    if (!charted && Array.isArray(soft.npcsPresent)) patch.npcsPresent = [...soft.npcsPresent];
    if (Array.isArray(soft.npcExpressions) && soft.npcExpressions.length) {
        const present = new Set(patch.npcsPresent ?? scene.npcsPresent ?? []);
        const map = Object.fromEntries(Object.entries(scene.npcExpressions ?? {}).filter(([id]) => present.has(id)));
        for (const entry of soft.npcExpressions) if (present.has(entry.npc)) map[entry.npc] = entry.expression;
        patch.npcExpressions = map;
    }
    if (soft.drive) patch.drive = soft.drive;
    if (soft.timeAdvance) patch.timeAdvance = soft.timeAdvance;
    if (soft.artCue && (soft.artCue.mood || soft.artCue.timeOfDay)) patch.artCue = { ...(scene.artCue ?? {}), ...soft.artCue };
    return Object.keys(patch).length ? patch : null;
}

/** The soft fields a code-made scene move keeps: the move decides place, title and cast. */
export function mergeSoftIntoScene(codeScene, soft, state) {
    if (!soft) return codeScene;
    const merged = { ...codeScene };
    const present = new Set(codeScene.npcsPresent ?? []);
    if (soft.artCue && (soft.artCue.mood || soft.artCue.timeOfDay)) merged.artCue = { ...(codeScene.artCue ?? state?.scene?.artCue ?? {}), ...soft.artCue };
    if (soft.timeAdvance) merged.timeAdvance = soft.timeAdvance;
    if (soft.drive) merged.drive = soft.drive;
    const faces = (soft.npcExpressions ?? []).filter(entry => present.has(entry.npc));
    if (faces.length) merged.npcExpressions = Object.fromEntries(faces.map(entry => [entry.npc, entry.expression]));
    return merged;
}

/** The task lines that ask for the soft diff, shared by scene-plan and scene-extract. */
export function softFormatLines() {
    return [
        'sceneTitle: a short title for where the scene now stands (at most 60 characters)',
        'location: the location id; only the current place or one of its exits listed under Exits',
        `timeAdvance: one of ${TIME_ADVANCES.join(', ')}`,
        'npcsPresent: up to 3 speaker ids of people still here, comma separated, or none',
        `npcExpressions: speaker id=expression, from ${EXPRESSIONS.join(', ')}`,
        'drive: one plain sentence on what presses on the hero next (at most 160 characters)',
        'journal: one plain sentence for the hero\'s journal about this turn (at most 160 characters)',
        `mood: one of ${ART_MOODS.join(', ')}`,
        `timeOfDay: one of ${TIMES_OF_DAY.join(', ')}`,
    ];
}

/** A plain list of exits the model may move to, for the task text. */
export function exitsLine(state, world) {
    const names = new Map(locationsOf(world).map(entry => [entry.id, entry.name ?? entry.id]));
    const here = state?.scene?.location;
    const exits = [...allowedLocations(state, world)].filter(id => id !== here);
    const describe = id => `${id} (${names.get(id) ?? id})`;
    return [`Current location: ${here ? describe(here) : 'unknown'}`, `Exits: ${exits.length ? exits.map(describe).join('; ') : 'none'}`].join('\n');
}
