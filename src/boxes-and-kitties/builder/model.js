// Campaign builds (plan 3.4): the words for a world plus the setup choices,
// kept as one record the player can revise and play any number of times.
// Pure: no files, no clock and no randomness; the store and the jobs pass in
// ids and times. Text is kept as typed (capped, control characters removed);
// compiling and importing run the stricter cleaning.

import { uiText } from '../../../public/scripts/ui-text.js';
import { canonicalJson, clone, sha256Hex } from '../rules/canonical.js';
import { DISPOSITIONS, LENGTHS, TIERS } from '../rules/tables/v1.js';
import { ID_PATTERN, StoreError, isCustomStyleId } from '../store/paths.js';
import { hasDoorsLayout } from '../worldgen/doors-at-six.js';
import { KAMIGE_PART_IDS, kamigeAction, kamigeEnding, kamigeFact, kamigePartValue, kamigeSettings, sanitiseKamigeBrief } from './kamige-parts.js';
import { kamigeReasons } from './kamige-reasons.js';
import { NAMED_OWNER } from './notes.js';
import { isPublicRound, isSealedKamige } from './sealed.js';

export const BUILD_SCHEMA = 'bk.build/2';
export const BUILD_SCHEMA_NAME = 'bk.build';
export const BUILD_SCHEMA_MAJOR = 2;
/** What a build makes: a campaign, or a kamige (a visual novel). Fixed when the build is made. */
export const BUILD_KINDS = Object.freeze(['campaign', 'kamige']);
export const BUILD_VERSION_SCHEMA = 'bk.build-version/1';

export const BUILD_LIMITS = Object.freeze({
    builds: 40,
    versions: 20,
    bytes: 2 * 1024 * 1024,
    brief: 8000,
});

export const NEWER_BUILD_NOTICE = 'Made by a newer version of Neconyan';
export const BUILD_CHANGED_MESSAGE = 'This build changed on another screen. Reload it and try again.';
/** A proposal 'before' hash that matches no value: something the suggestion was written from moved, not its part. */
export const STALE_BEFORE = '0'.repeat(64);
export const LOCKED_PART_MESSAGE = 'Unlock this part before accepting changes';

export const PART_IDS = Object.freeze([
    'premise', 'core', 'cast', 'places', 'loot', 'calamities', 'finale', 'endings',
    'facts', 'ally', 'encounters', 'bestiary', 'puzzles', 'bible', 'opening', 'keepsakes',
]);
// The parts a world cannot be compiled without. The player's own world has no starting ally.
export const REQUIRED_PARTS = Object.freeze([
    'premise', 'core', 'cast', 'places', 'loot', 'calamities', 'finale', 'endings',
    'facts', 'ally', 'encounters', 'bestiary',
]);
export const OPEN_TABLE_GENRE = 'open-table';
const KAMIGE_IDS = Object.freeze([...PART_IDS, ...KAMIGE_PART_IDS]);
/** The parts a build of this kind has. A campaign has only its own sixteen. */
export const partIdsOf = kind => (kind === 'kamige' ? KAMIGE_IDS : PART_IDS);

export const PART_STATUSES = Object.freeze(['empty', 'drafted', 'edited', 'stale']);
export const ORIGIN_KINDS = Object.freeze(['mine', 'surprise', 'scenario', 'campaign', 'import']);
// 'auto': the player's own world unless a style pack is ticked; 'own' and 'pack' force one.
export const BRIEF_MODES = Object.freeze(['auto', 'own', 'pack']);
export const WRITER_KINDS = Object.freeze(['player', 'model', 'import', 'scenario', 'campaign']);
export const BIBLE_KINDS = Object.freeze(['faction', 'history', 'custom', 'other']);
export const CHECK_TRAITS = Object.freeze(['name', 'looks', 'personality', 'history', 'relationships', 'speech', 'abilities']);
export const CHECK_DECISIONS = Object.freeze(['keep', 'allow']);
export const INTENSITIES = Object.freeze(['mild', 'dark', 'grim']);
export const WEB_SEARCH_MODES = Object.freeze(['off', 'auto', 'always']);
export const LEVEL_PACES = Object.freeze(['slow', 'standard', 'fast']);
// The nine built-in Chatroom styles (CHATROOM_BUILTIN_STYLES in the Agents extension).
export const CHATROOM_STYLES = Object.freeze([
    'mixed', 'in-world', 'discord/twitch', 'twitter/x', 'reddit', 'ao3/wattpad', 'newsroom', 'thread-board/4chan', 'infomercial',
]);

/** A built-in style, or the id of one of the account's own: the build never holds its words or its name. */
export function isChatroomStyle(style) {
    return CHATROOM_STYLES.includes(style) || isCustomStyleId(style);
}

export const LEVELS_DEFAULT = Object.freeze({ enabled: true, startLevel: 1, pace: 'standard' });
export const CHATROOM_DEFAULT = Object.freeze({ enabled: false, style: 'in-world', extraCards: Object.freeze([]) });

export const BUILD_COUNTS = Object.freeze({
    castMax: 8,
    actionsPerPlace: 8,
    lootMax: 24,
    calamitiesMax: 20,
    finale: 5,
    endingsMax: 8,
    factsMax: 12,
    encountersMax: 6,
    foesPerEncounter: 4,
    bestiaryMax: 12,
    puzzlesMax: 8,
    bibleEntries: 24,
    bibleText: 4000,
    keepsakesPerOwner: 4,
    keepsakesMax: 40,
    rounds: 24,
    questionsPerRound: 8,
    suggestions: 4,
    characterChecks: 32,
    proposals: 64,
    plays: 500,
    chatroomExtraCards: 12,
    noteIds: 64,
    loreBooks: 16,
});

// Characters a build file named that this library has not matched to a card yet.
export const INVITED_ROLES = Object.freeze(['main', 'guest', 'chatroom']);

// Caps follow the scenario editor and the worldgen validators the words go through.
const CAPS = Object.freeze({
    title: 80, pitch: 300, setting: 300, playerRole: 200, objective: 200, threat: 200, notes: 2000,
    digest: 1200, placeName: 48, actTitle: 60, actGoal: 200, beat: 160,
    personName: 48, personRole: 60, secret: 200, action: 140, about: 600,
    lootName: 40, cardTitle: 60, mustDepict: 200, finale: 140, endingTitle: 60, epilogue: 200,
    fact: 200, allyAbout: 200, encounterTitle: 60, encounterPrompt: 200, foe: 48, look: 160, tag: 24,
    puzzleText: 400, bibleTitle: 80, bibleKey: 48, direction: 2000, opening: 8000,
    keepsakeName: 60, keepsakeAbout: 200, coverage: 2000, question: 400, suggestion: 120, description: 2000, answer: 2000,
    greeting: 400, reason: 300, trait: 2000, displayName: 80, label: 120, castFit: 1200, error: 160,
});

const KAMIGE_FACTS_MAX = 40;
// Two for every route: five people's and the player's own.
const KAMIGE_ENDINGS_MAX = 16;

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g; // eslint-disable-line no-control-regex
const SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/;
const SMALL_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const HASH = /^[a-f0-9]{64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const CARD_KEY = /^[^/\\\0]{1,200}\.png$/i;
const CAST_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const INVITED_ID = /^c-[0-9a-f]{20}$/;
// Fields a keepsake may never carry: it is a story note, never a dice bonus.
const KEEPSAKE_MECHANICS = new Set(['bonus', 'value', 'effect', 'effects', 'uses', 'consumable', 'skill', 'tags']);

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

function context() {
    return { advisories: [], errors: [] };
}

function known(ctx, value, keys, where) {
    if (!isObject(value)) return;
    for (const key of Object.keys(value)) {
        if (!keys.includes(key)) ctx.advisories.push(`${where}.${key}:dropped`);
    }
}

function text(ctx, value, max, where) {
    if (typeof value !== 'string') return '';
    const clean = value.replace(/\r\n?/g, '\n').replace(CONTROL, '');
    if (clean.length > max) {
        ctx.advisories.push(`${where}:trimmed`);
        return clean.slice(0, max);
    }
    return clean;
}

function line(ctx, value, max, where) {
    return text(ctx, typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ') : value, max, where);
}

function list(ctx, value, max, where) {
    if (!Array.isArray(value)) return [];
    if (value.length > max) ctx.advisories.push(`${where}:trimmed`);
    return value.slice(0, max);
}

function oneOf(value, allowed, fallback) {
    return allowed.includes(value) ? value : fallback;
}

function slug(value) {
    return typeof value === 'string' && SLUG.test(value) ? value : null;
}

function hash(value) {
    return typeof value === 'string' && HASH.test(value) ? value : null;
}

function iso(value) {
    return typeof value === 'string' && ISO.test(value) ? value : null;
}

function int(value, min, max, fallback) {
    return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function smallId(value) {
    return typeof value === 'string' && SMALL_ID.test(value) ? value : null;
}

function writer(ctx, value, where) {
    if (!isObject(value)) return null;
    known(ctx, value, ['kind', 'label'], where);
    const kind = oneOf(value.kind, WRITER_KINDS, null);
    if (!kind) return null;
    return { kind, label: line(ctx, value.label, CAPS.label, `${where}.label`) };
}

/** Plain JSON only, bounded in depth: setup values the Begin path normalises later. */
function plainJson(value, depth = 0) {
    if (depth > 8) return null;
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') return value.replace(CONTROL, '').slice(0, 20000);
    if (Array.isArray(value)) return value.slice(0, 200).map(item => plainJson(item, depth + 1));
    if (!isObject(value)) return null;
    const out = {};
    for (const key of Object.keys(value).slice(0, 200)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        const item = plainJson(value[key], depth + 1);
        if (item !== undefined) out[key] = item;
    }
    return out;
}

// ---------------------------------------------------------------- parts

const PREMISE_KEYS = ['title', 'pitch', 'genre', 'secondaryGenre', 'length', 'recommendedTier', 'intensity', 'setting', 'playerRole', 'objective', 'threat', 'notes'];

const PART_SHAPES = {
    premise(ctx, value, where) {
        known(ctx, value, PREMISE_KEYS, where);
        const v = isObject(value) ? value : {};
        return {
            title: line(ctx, v.title, CAPS.title, `${where}.title`),
            pitch: text(ctx, v.pitch, CAPS.pitch, `${where}.pitch`),
            genre: slug(v.genre),
            secondaryGenre: slug(v.secondaryGenre),
            length: oneOf(v.length, Object.keys(LENGTHS), null),
            recommendedTier: oneOf(v.recommendedTier, Object.keys(TIERS), null),
            intensity: oneOf(v.intensity, INTENSITIES, null),
            setting: text(ctx, v.setting, CAPS.setting, `${where}.setting`),
            playerRole: text(ctx, v.playerRole, CAPS.playerRole, `${where}.playerRole`),
            objective: text(ctx, v.objective, CAPS.objective, `${where}.objective`),
            threat: text(ctx, v.threat, CAPS.threat, `${where}.threat`),
            notes: text(ctx, v.notes, CAPS.notes, `${where}.notes`),
        };
    },
    core(ctx, value, where) {
        known(ctx, value, ['digest', 'places', 'acts'], where);
        const v = isObject(value) ? value : {};
        return {
            digest: text(ctx, v.digest, CAPS.digest, `${where}.digest`),
            places: list(ctx, v.places, 6, `${where}.places`).map((name, i) => line(ctx, name, CAPS.placeName, `${where}.places.${i}`)),
            acts: list(ctx, v.acts, 3, `${where}.acts`).map((act, i) => {
                known(ctx, act, ['title', 'goal', 'beats'], `${where}.acts.${i}`);
                return {
                    title: line(ctx, act?.title, CAPS.actTitle, `${where}.acts.${i}.title`),
                    goal: text(ctx, act?.goal, CAPS.actGoal, `${where}.acts.${i}.goal`),
                    beats: list(ctx, act?.beats, 3, `${where}.acts.${i}.beats`).map((beat, at) => line(ctx, beat, CAPS.beat, `${where}.acts.${i}.beats.${at}`)),
                };
            }),
        };
    },
    cast(ctx, value, where) {
        return list(ctx, value, BUILD_COUNTS.castMax, where).map((person, i) => {
            known(ctx, person, ['name', 'role', 'secret', 'disposition'], `${where}.${i}`);
            return {
                name: line(ctx, person?.name, CAPS.personName, `${where}.${i}.name`),
                role: line(ctx, person?.role, CAPS.personRole, `${where}.${i}.role`),
                secret: text(ctx, person?.secret, CAPS.secret, `${where}.${i}.secret`),
                disposition: oneOf(person?.disposition, DISPOSITIONS, null),
            };
        });
    },
    places(ctx, value, where) {
        return list(ctx, value, 6, where).map((place, i) => {
            known(ctx, place, ['about', 'actions'], `${where}.${i}`);
            return {
                about: text(ctx, place?.about, CAPS.about, `${where}.${i}.about`),
                actions: list(ctx, place?.actions, BUILD_COUNTS.actionsPerPlace, `${where}.${i}.actions`).map((action, at) => line(ctx, action, CAPS.action, `${where}.${i}.actions.${at}`)),
            };
        });
    },
    loot(ctx, value, where) {
        return list(ctx, value, BUILD_COUNTS.lootMax, where).map((name, i) => line(ctx, name, CAPS.lootName, `${where}.${i}`));
    },
    calamities(ctx, value, where) {
        return list(ctx, value, BUILD_COUNTS.calamitiesMax, where).map((card, i) => {
            known(ctx, card, ['title', 'mustDepict'], `${where}.${i}`);
            return {
                title: line(ctx, card?.title, CAPS.cardTitle, `${where}.${i}.title`),
                mustDepict: text(ctx, card?.mustDepict, CAPS.mustDepict, `${where}.${i}.mustDepict`),
            };
        });
    },
    finale(ctx, value, where) {
        return list(ctx, value, BUILD_COUNTS.finale, where).map((action, i) => line(ctx, action, CAPS.finale, `${where}.${i}`));
    },
    endings(ctx, value, where) {
        return list(ctx, value, BUILD_COUNTS.endingsMax, where).map((ending, i) => {
            known(ctx, ending, ['title', 'epilogue'], `${where}.${i}`);
            return {
                title: line(ctx, ending?.title, CAPS.endingTitle, `${where}.${i}.title`),
                epilogue: text(ctx, ending?.epilogue, CAPS.epilogue, `${where}.${i}.epilogue`),
            };
        });
    },
    facts(ctx, value, where) {
        return list(ctx, value, BUILD_COUNTS.factsMax, where).map((fact, i) => text(ctx, fact, CAPS.fact, `${where}.${i}`));
    },
    ally(ctx, value, where) {
        known(ctx, value, ['name', 'about'], where);
        const v = isObject(value) ? value : {};
        return { name: line(ctx, v.name, CAPS.personName, `${where}.name`), about: text(ctx, v.about, CAPS.allyAbout, `${where}.about`) };
    },
    encounters(ctx, value, where) {
        return list(ctx, value, BUILD_COUNTS.encountersMax, where).map((encounter, i) => {
            known(ctx, encounter, ['title', 'prompt', 'foes'], `${where}.${i}`);
            return {
                title: line(ctx, encounter?.title, CAPS.encounterTitle, `${where}.${i}.title`),
                prompt: text(ctx, encounter?.prompt, CAPS.encounterPrompt, `${where}.${i}.prompt`),
                foes: list(ctx, encounter?.foes, BUILD_COUNTS.foesPerEncounter, `${where}.${i}.foes`).map((foe, at) => line(ctx, foe, CAPS.foe, `${where}.${i}.foes.${at}`)),
            };
        });
    },
    bestiary(ctx, value, where) {
        return list(ctx, value, BUILD_COUNTS.bestiaryMax, where).map((entry, i) => {
            known(ctx, entry, ['look', 'weak', 'resist'], `${where}.${i}`);
            const tags = key => list(ctx, entry?.[key], 2, `${where}.${i}.${key}`).map((tag, at) => line(ctx, tag, CAPS.tag, `${where}.${i}.${key}.${at}`)).filter(Boolean);
            return { look: text(ctx, entry?.look, CAPS.look, `${where}.${i}.look`), weak: tags('weak'), resist: tags('resist') };
        });
    },
    puzzles(ctx, value, where) {
        const lines = (raw, max, at) => list(ctx, raw, max, at).map((item, n) => line(ctx, item, CAPS.puzzleText, `${at}.${n}`));
        return list(ctx, value, BUILD_COUNTS.puzzlesMax, where).map((lead, i) => {
            const at = `${where}.${i}`;
            known(ctx, lead, ['pattern', 'act', 'holder', 'title', 'goal', 'items', 'objects', 'reveals', 'hints', 'skill', 'costly', 'flag'], at);
            const v = isObject(lead) ? lead : {};
            const out = {
                title: line(ctx, v.title, CAPS.puzzleText, `${at}.title`),
                goal: text(ctx, v.goal, CAPS.puzzleText, `${at}.goal`),
                items: lines(v.items, 8, `${at}.items`),
                reveals: lines(v.reveals, 8, `${at}.reveals`),
                hints: list(ctx, v.hints, 8, `${at}.hints`).map((pair, n) => lines(pair, 4, `${at}.hints.${n}`)),
                skill: line(ctx, v.skill, CAPS.puzzleText, `${at}.skill`),
                costly: line(ctx, v.costly, CAPS.puzzleText, `${at}.costly`),
            };
            // Left out, the pattern, act and holder are drawn by the puzzle rules.
            if (slug(v.pattern)) out.pattern = v.pattern;
            if (Number.isInteger(v.act) && v.act >= 1 && v.act <= 3) out.act = v.act;
            if (typeof v.holder === 'string') out.holder = line(ctx, v.holder, CAPS.personName, `${at}.holder`);
            if (v.objects !== undefined) out.objects = lines(v.objects, 8, `${at}.objects`);
            if (typeof v.flag === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(v.flag)) out.flag = v.flag;
            return out;
        });
    },
    bible(ctx, value, where) {
        return list(ctx, value, BUILD_COUNTS.bibleEntries, where).map((entry, i) => {
            known(ctx, entry, ['id', 'title', 'kind', 'keys', 'text'], `${where}.${i}`);
            return {
                id: smallId(entry?.id) ?? `entry-${i + 1}`,
                title: line(ctx, entry?.title, CAPS.bibleTitle, `${where}.${i}.title`),
                kind: oneOf(entry?.kind, BIBLE_KINDS, 'other'),
                keys: list(ctx, entry?.keys, 12, `${where}.${i}.keys`).map((key, at) => line(ctx, key, CAPS.bibleKey, `${where}.${i}.keys.${at}`)).filter(Boolean),
                text: text(ctx, entry?.text, BUILD_COUNTS.bibleText, `${where}.${i}.text`),
            };
        });
    },
    opening(ctx, value, where) {
        known(ctx, value, ['direction', 'pinned'], where);
        const v = isObject(value) ? value : {};
        let pinned = null;
        if (isObject(v.pinned) && typeof v.pinned.text === 'string' && v.pinned.text.trim()) {
            known(ctx, v.pinned, ['text', 'hash'], `${where}.pinned`);
            const body = text(ctx, v.pinned.text, CAPS.opening, `${where}.pinned.text`);
            pinned = { text: body, hash: sha256Hex(body) };
        }
        return { direction: text(ctx, v.direction, CAPS.direction, `${where}.direction`), pinned };
    },
    keepsakes(ctx, value, where, castIds = false) {
        const perOwner = new Map();
        const out = [];
        for (const [i, item] of list(ctx, value, BUILD_COUNTS.keepsakesMax, where).entries()) {
            const at = `${where}.${i}`;
            if (isObject(item)) {
                for (const key of Object.keys(item)) {
                    if (KEEPSAKE_MECHANICS.has(key)) ctx.errors.push(`${at}:${key}`);
                    else if (!['owner', 'name', 'about'].includes(key)) ctx.advisories.push(`${at}.${key}:dropped`);
                }
            }
            // An invited character is held by card key, or by name in a build imported from a file (plan 2.6).
            const owner = item?.owner === 'player' || item?.owner === 'ally' || (typeof item?.owner === 'string' && (CARD_KEY.test(item.owner) || (castIds && CAST_ID.test(item.owner)) || NAMED_OWNER.test(item.owner))) ? item.owner : 'player';
            const count = (perOwner.get(owner) ?? 0) + 1;
            perOwner.set(owner, count);
            if (count > BUILD_COUNTS.keepsakesPerOwner) {
                ctx.errors.push(`${where}:too_many`);
                continue;
            }
            out.push({ owner, name: line(ctx, item?.name, CAPS.keepsakeName, `${at}.name`), about: text(ctx, item?.about, CAPS.keepsakeAbout, `${at}.about`) });
        }
        return out;
    },
};

/** A list whose entries hold rules: too many are refused, never cut. */
function whole(ctx, value, max, where) {
    if (Array.isArray(value) && value.length > max) ctx.errors.push(`${where}:too-many`);
    return list(ctx, value, max, where);
}

// What a kamige keeps besides the words of a campaign: an action names its skill, a fact and an ending have a name.
const KAMIGE_VARIANTS = {
    // What a player reads before starting, with the story's content warnings. Older builds have none.
    premise(ctx, value, where) {
        const { description, ...rest } = isObject(value) ? value : {};
        const about = text(ctx, description, CAPS.description, `${where}.description`);
        return { ...PART_SHAPES.premise(ctx, rest, where), ...(about.trim() ? { description: about } : {}) };
    },
    places(ctx, value, where) {
        return whole(ctx, value, 6, where).map((place, i) => {
            known(ctx, place, ['about', 'actions'], `${where}.${i}`);
            return {
                about: text(ctx, place?.about, CAPS.about, `${where}.${i}.about`),
                actions: whole(ctx, place?.actions, BUILD_COUNTS.actionsPerPlace, `${where}.${i}.actions`).map((action, at) => kamigeAction(ctx, action ?? '', `${where}.${i}.actions.${at}`) ?? ''),
            };
        });
    },
    // The key says who somebody is when their name changes.
    cast(ctx, value, where) {
        const people = Array.isArray(value) ? value : [];
        const plain = people.map(person => (isObject(person) ? Object.fromEntries(Object.entries(person).filter(([name]) => name !== 'key')) : person));
        return PART_SHAPES.cast(ctx, Array.isArray(value) ? plain : value, where).map((person, i) => (/^[a-z0-9-]{1,40}$/.test(people[i]?.key ?? '') ? { key: people[i].key, ...person } : person));
    },
    // A kamige's people are also known by their id in the story.
    keepsakes: (ctx, value, where) => PART_SHAPES.keepsakes(ctx, value, where, true),
    finale: (ctx, value, where) => whole(ctx, value, BUILD_COUNTS.finale, where).map((action, i) => kamigeAction(ctx, action ?? '', `${where}.${i}`) ?? ''),
    endings(ctx, value, where) {
        return whole(ctx, value, KAMIGE_ENDINGS_MAX, where).map((ending, i) => {
            const { title, epilogue, ...rules } = isObject(ending) ? ending : {};
            return {
                title: line(ctx, title, CAPS.endingTitle, `${where}.${i}.title`),
                epilogue: text(ctx, epilogue, CAPS.epilogue, `${where}.${i}.epilogue`),
                ...kamigeEnding(ctx, rules, `${where}.${i}`),
            };
        });
    },
    facts: (ctx, value, where) => whole(ctx, value, KAMIGE_FACTS_MAX, where).map((fact, i) => (isObject(fact) ? kamigeFact(ctx, fact, `${where}.${i}`) : text(ctx, fact, CAPS.fact, `${where}.${i}`))),
};

function shapeOf(part, kind) {
    if (!partIdsOf(kind).includes(part)) throw new RangeError(`Unknown build part: ${part}`);
    if (KAMIGE_PART_IDS.includes(part)) return (ctx, value, where) => kamigePartValue(ctx, part, value, where);
    return (kind === 'kamige' && KAMIGE_VARIANTS[part]) || PART_SHAPES[part];
}

/** The value of a part nobody has written yet. */
export function emptyPartValue(part, kind = 'campaign') {
    return shapeOf(part, kind)(context(), undefined, part);
}

/** Cleans one part's value (as typed, capped, known fields only). */
export function sanitisePartValue(part, value, ctx = context(), where = part, kind = 'campaign') {
    return shapeOf(part, kind)(ctx, value, where);
}

const EMPTY_IGNORES = { premise: ['length', 'recommendedTier', 'intensity', 'secondaryGenre'], opening: [], cast: ['key'], places: ['key'] };

function blank(value, ignore = []) {
    if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') return true;
    if (typeof value === 'string') return value.trim() === '';
    if (Array.isArray(value)) return value.every(item => blank(item, ignore));
    return Object.keys(value).filter(key => !ignore.includes(key)).every(key => blank(value[key], ignore));
}

/** True when a part holds nothing the player or a model wrote. */
export function isEmptyPartValue(part, value) {
    return blank(value, EMPTY_IGNORES[part] ?? []);
}

/** The hash a suggestion's before-check and a part's basis compare against. */
export function valueHash(value) {
    return sha256Hex(canonicalJson(value ?? null));
}

function sanitisePart(ctx, part, raw, where, kind) {
    const byScene = kind === 'kamige' && part === 'script';
    known(ctx, raw, ['value', 'status', 'locked', 'by', 'at', 'basis', ...(byScene ? ['sceneBasis'] : [])], where);
    const r = isObject(raw) ? raw : {};
    const value = sanitisePartValue(part, r.value, ctx, kind === 'kamige' ? part : `${where}.value`, kind);
    let status = oneOf(r.status, PART_STATUSES, 'empty');
    if (isEmptyPartValue(part, value)) status = 'empty';
    else if (status === 'empty') status = 'edited';
    return {
        value,
        status,
        locked: r.locked === true,
        by: writer(ctx, r.by, `${where}.by`),
        at: iso(r.at),
        basis: hash(r.basis),
        // What each scene of a script was written against, so that one changed scene is one scene to look at.
        ...(byScene && isObject(r.sceneBasis) ? { sceneBasis: Object.fromEntries(Object.entries(r.sceneBasis).filter(([id, basis]) => Object.hasOwn(value.scenes, id) && hash(basis))) } : {}),
    };
}

// ---------------------------------------------------------------- the rest of the record

/**
 * Reads origin.layout: how a kept world was laid out (its worldgen seed, the
 * names its cast slots were seeded with, which are its people's ids, its
 * cover, and whether its battles kept their stock foes). Compiling uses it
 * unchanged, so the kept words land on the same places, people, cards and
 * battles as the world they came from.
 */
export function layoutOf(raw) {
    if (!isObject(raw) || typeof raw.seed !== 'string' || !/^[A-Za-z0-9|:_.-]{1,120}$/.test(raw.seed)) return null;
    const cast = Array.isArray(raw.cast) ? raw.cast.slice(0, 8).filter(name => typeof name === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) : [];
    const cover = typeof raw.cover === 'string' && /^[A-Za-z0-9/_.:-]{1,200}$/.test(raw.cover) ? raw.cover : null;
    // 'stock': its battles kept the stock foes laid out battle by battle (worldgen/authored.js stockFoes).
    return { seed: raw.seed, cast, cover, ...(raw.foes === 'stock' ? { foes: 'stock' } : {}) };
}

function sanitiseOrigin(ctx, raw) {
    known(ctx, raw, ['kind', 'scenarioId', 'campaignId', 'buildId', 'layout', 'kept'], 'origin');
    const r = isObject(raw) ? raw : {};
    const out = { kind: oneOf(r.kind, ORIGIN_KINDS, 'mine') };
    if (typeof r.scenarioId === 'string' && (ID_PATTERN.test(r.scenarioId) || SLUG.test(r.scenarioId))) out.scenarioId = r.scenarioId;
    if (typeof r.campaignId === 'string' && ID_PATTERN.test(r.campaignId)) out.campaignId = r.campaignId;
    if (typeof r.buildId === 'string' && ID_PATTERN.test(r.buildId)) out.buildId = r.buildId;
    // 'Keep this surprise' on a kamige: the next draw leaves it alone.
    if (r.kept === true) out.kept = true;
    const layout = layoutOf(r.layout);
    if (layout) out.layout = layout;
    else if (r.layout !== undefined) ctx.advisories.push('origin.layout:dropped');
    return out;
}

function sanitiseBrief(ctx, raw, kind) {
    known(ctx, raw, ['text', 'genres', 'mode', ...(kind === 'kamige' ? ['kamige'] : [])], 'brief');
    const r = isObject(raw) ? raw : {};
    const body = typeof r.text === 'string' ? r.text.replace(/\r\n?/g, '\n').replace(CONTROL, '') : '';
    // The brief is never trimmed: a longer one is refused so the player can shorten it.
    if (body.length > BUILD_LIMITS.brief) ctx.errors.push('brief:too_long');
    const kamige = kind === 'kamige' && r.kamige !== undefined ? sanitiseKamigeBrief(ctx, r.kamige) : null;
    return {
        text: body,
        genres: [...new Set(list(ctx, r.genres, 16, 'brief.genres').map(slug).filter(Boolean))],
        mode: oneOf(r.mode, BRIEF_MODES, 'auto'),
        ...(kamige ? { kamige } : {}),
    };
}

function sanitiseAskedBy(ctx, raw, where) {
    if (!isObject(raw)) return null;
    known(ctx, raw, ['gmId', 'kind', 'displayName', 'packHash'], where);
    const gmId = typeof raw.gmId === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(raw.gmId) ? raw.gmId : null;
    if (!gmId) return null;
    return {
        gmId,
        kind: oneOf(raw.kind, ['house', 'custom'], 'custom'),
        displayName: line(ctx, raw.displayName, CAPS.displayName, `${where}.displayName`),
        packHash: hash(raw.packHash),
    };
}

/** A sealed build's private old rounds have room of their own, so they never push out one the player can see. */
function sealedRounds(ctx, rounds) {
    const used = { open: 0, hidden: 0 };
    const kept = (Array.isArray(rounds) ? rounds : []).filter(round => (used[isPublicRound(round) ? 'open' : 'hidden'] += 1) <= BUILD_COUNTS.rounds);
    if (kept.length < (rounds?.length ?? 0)) ctx.advisories.push('interview.rounds:trimmed');
    return kept;
}

function sanitiseCheck(ctx, check, i, where, kamige) {
    known(ctx, check, ['id', 'subject', 'trait', 'asWritten', ...(kamige ? ['passages'] : []), 'proposed', 'decision'], where);
    const subject = isObject(check?.subject) ? check.subject : {};
    // The separate stretches a quote is made of, kept only when there is more than one.
    const passages = kamige && Array.isArray(check?.passages) ? check.passages.slice(0, CAPS.trait).map((item, n) => text(ctx, item, CAPS.trait, `${where}.passages.${n}`)).filter(Boolean) : [];
    known(ctx, check?.subject, ['kind', 'key', 'cardHash'], `${where}.subject`);
    return {
        id: smallId(check?.id) ?? `check-${i + 1}`,
        subject: {
            kind: oneOf(subject.kind, ['card', 'persona', 'gm'], 'card'),
            key: line(ctx, subject.key, 200, `${where}.subject.key`),
            cardHash: hash(subject.cardHash),
        },
        trait: oneOf(check?.trait, CHECK_TRAITS, 'personality'),
        asWritten: text(ctx, check?.asWritten, CAPS.trait, `${where}.asWritten`),
        ...(passages.length > 1 ? { passages } : {}),
        proposed: text(ctx, check?.proposed, CAPS.trait, `${where}.proposed`),
        decision: oneOf(check?.decision, CHECK_DECISIONS, null),
    };
}

function sanitiseInterview(ctx, raw, build) {
    const kamige = build.kind === 'kamige';
    const sealed = isSealedKamige(build);
    known(ctx, raw, ['rounds', 'characterChecks'], 'interview');
    const r = isObject(raw) ? raw : {};
    const kept = sealed ? sealedRounds(ctx, r.rounds) : r.rounds;
    const rounds = list(ctx, kept, BUILD_COUNTS.rounds * (sealed ? 2 : 1), 'interview.rounds').map((round, i) => {
        const where = `interview.rounds.${i}`;
        known(ctx, round, ['id', 'step', 'askedBy', 'greeting', 'voiceFailed', ...(kamige ? ['imported'] : []), 'questions'], where);
        return {
            id: smallId(round?.id) ?? `round-${i + 1}`,
            step: smallId(round?.step) ?? 'questions',
            askedBy: sanitiseAskedBy(ctx, round?.askedBy, `${where}.askedBy`),
            greeting: text(ctx, round?.greeting, CAPS.greeting, `${where}.greeting`),
            voiceFailed: typeof round?.voiceFailed === 'string' && round.voiceFailed ? line(ctx, round.voiceFailed, CAPS.reason, `${where}.voiceFailed`) : null,
            ...(kamige && round?.imported === true ? { imported: true } : {}),
            questions: list(ctx, round?.questions, BUILD_COUNTS.questionsPerRound, `${where}.questions`).map((question, at) => {
                const q = `${where}.questions.${at}`;
                known(ctx, question, ['id', 'plain', 'voiced', 'suggestions', 'answer', ...(kamige ? ['answerBy', 'open'] : []), 'skipped'], q);
                return {
                    id: smallId(question?.id) ?? `q-${at + 1}`,
                    plain: text(ctx, question?.plain, CAPS.question, `${q}.plain`),
                    voiced: typeof question?.voiced === 'string' && question.voiced ? text(ctx, question.voiced, CAPS.question, `${q}.voiced`) : null,
                    suggestions: list(ctx, question?.suggestions, BUILD_COUNTS.suggestions, `${q}.suggestions`).map((chip, n) => line(ctx, chip, CAPS.suggestion, `${q}.suggestions.${n}`)).filter(Boolean),
                    answer: text(ctx, question?.answer, CAPS.answer, `${q}.answer`),
                    ...(kamige && question?.answerBy === 'player' ? { answerBy: 'player' } : {}),
                    // Set by the server alone: this question was written from public inputs.
                    ...(sealed && question?.open === true && round.imported !== true ? { open: true } : {}),
                    skipped: question?.skipped === true,
                };
            }),
        };
    });
    const characterChecks = list(ctx, r.characterChecks, BUILD_COUNTS.characterChecks, 'interview.characterChecks').map((check, i) => sanitiseCheck(ctx, check, i, `interview.characterChecks.${i}`, kamige));
    return { rounds, characterChecks };
}

function sanitiseProposalOnly(ctx, raw, part, where) {
    if (raw == null) return null;
    if (!isObject(raw)) {
        ctx.advisories.push(`${where}:ignored`);
        return null;
    }
    if (part !== 'script') return null;
    known(ctx, raw, ['scenes', 'earlyEndings', 'hearts'], where);
    const pick = (items, max, label) => [...new Set(list(ctx, items, max, label)
        .map((entry, n) => line(ctx, entry, CAPS.id, `${label}.${n}`).trim()).filter(Boolean))];
    const scenes = pick(raw.scenes, 64, `${where}.scenes`);
    const earlyEndings = pick(raw.earlyEndings, 8, `${where}.earlyEndings`);
    const hearts = pick(raw.hearts, 72, `${where}.hearts`);
    return scenes.length || earlyEndings.length || hearts.length ? { scenes, earlyEndings, hearts } : null;
}

function sanitiseProposals(ctx, raw, kind) {
    return list(ctx, raw, BUILD_COUNTS.proposals, 'proposals').flatMap((item, i) => {
        const where = `proposals.${i}`;
        known(ctx, item, ['id', 'part', 'before', 'after', 'coverage', 'questions', 'by', 'at', 'jobId', 'stale', 'only', 'basis', 'sceneBasis'], where);
        if (!partIdsOf(kind).includes(item?.part) || !smallId(item?.id)) {
            ctx.advisories.push(`${where}:dropped`);
            return [];
        }
        const only = sanitiseProposalOnly(ctx, item.only, item.part, `${where}.only`);
        const basis = hash(item.basis);
        const sceneBasis = item.part === 'script' && isObject(item.sceneBasis)
            ? Object.fromEntries(Object.entries(item.sceneBasis).filter(([key, value]) => smallId(key) && hash(value)).slice(0, 80))
            : null;
        return [{
            id: item.id,
            part: item.part,
            before: hash(item.before),
            after: sanitisePartValue(item.part, item.after, ctx, `${where}.after`, kind),
            coverage: text(ctx, item.coverage, CAPS.coverage, `${where}.coverage`),
            questions: list(ctx, item.questions, BUILD_COUNTS.questionsPerRound, `${where}.questions`).map((q, n) => line(ctx, q, CAPS.question, `${where}.questions.${n}`)).filter(Boolean),
            by: writer(ctx, item.by, `${where}.by`),
            at: iso(item.at),
            jobId: typeof item.jobId === 'string' && /^[A-Za-z0-9:_-]{1,80}$/.test(item.jobId) ? item.jobId : null,
            stale: item.stale === true,
            ...(only ? { only } : {}),
            ...(basis ? { basis } : {}),
            ...(sceneBasis && Object.keys(sceneBasis).length ? { sceneBasis } : {}),
        }];
    });
}

function cardRef(ctx, raw, where) {
    if (!isObject(raw) || typeof raw.key !== 'string' || !CARD_KEY.test(raw.key) || raw.key.startsWith('.')) {
        ctx.advisories.push(`${where}:dropped`);
        return null;
    }
    known(ctx, raw, ['key', 'name', 'cardHash'], where);
    return { key: raw.key, name: line(ctx, raw.name, 100, `${where}.name`), cardHash: hash(raw.cardHash) };
}

const SETUP_KEYS = ['gm', 'gmInStory', 'persona', 'powers', 'castSelection', 'castFit', 'lore', 'tier', 'length', 'webSearch', 'prose', 'story', 'sheet', 'levels', 'chatroom', 'invited', 'source'];
const SOURCE_KEYS = ['card', 'name', 'fingerprint', 'opening', 'openingHash', 'role', 'embedded', 'books'];

/**
 * Reads setup.invited: characters an imported file named, as a name, a role
 * and a card fingerprint only, waiting for the player to pick a card of their
 * own or to play without them (plan 2.6). Never a card's text. A kamige also
 * keeps the id its story knows them by, which already stands in its parts.
 */
export function invitedOf(raw, ctx = context(), kind = null) {
    const seen = new Set();
    return list(ctx, raw, Infinity, 'setup.invited').flatMap((item, i) => {
        const where = `setup.invited.${i}`;
        if (!isObject(item)) {
            ctx.advisories.push(`${where}:dropped`);
            return [];
        }
        known(ctx, item, [...(kind === 'kamige' ? ['id'] : []), 'name', 'role', 'fingerprint', 'fit'], where);
        const id = kind === 'kamige' && INVITED_ID.test(item.id) ? item.id : null;
        const name = line(ctx, item.name, 100, `${where}.name`).trim();
        const role = oneOf(item.role, INVITED_ROLES, 'guest');
        const fingerprint = hash(item.fingerprint);
        const key = id ?? `${role}|${name.toLowerCase()}|${fingerprint ?? ''}`;
        if (!name || seen.has(key)) {
            ctx.advisories.push(`${where}:dropped`);
            return [];
        }
        seen.add(key);
        return [{ ...(id ? { id } : {}), name, role, fingerprint, fit: text(ctx, item.fit, CAPS.castFit, `${where}.fit`) }];
    });
}

/**
 * Reads setup.source: the character card a build was made from. It names the
 * card and what the player chose to take from it, never the card's own words;
 * the card is read again whenever something is written. In a build that came
 * from a file it is a name and a fingerprint only. Null when there is none.
 */
export function sourceOf(raw, ctx = context()) {
    if (raw === undefined || raw === null) return null;
    const name = isObject(raw) ? line(ctx, raw.name, 100, 'setup.source.name').trim() : '';
    if (!name) {
        ctx.advisories.push('setup.source:dropped');
        return null;
    }
    known(ctx, raw, SOURCE_KEYS, 'setup.source');
    const card = typeof raw.card === 'string' && CARD_KEY.test(raw.card) && !raw.card.startsWith('.') ? raw.card : null;
    return {
        card,
        name,
        fingerprint: hash(raw.fingerprint),
        ...(card ? {
            opening: typeof raw.opening === 'string' && /^(?:first|(?:alternate|group)-\d{1,4})$/.test(raw.opening) ? raw.opening : 'none',
            openingHash: raw.opening === 'none' ? null : hash(raw.openingHash),
            role: oneOf(raw.role, ['character', 'world'], 'character'),
            embedded: raw.embedded !== false,
            books: [...new Set(list(ctx, raw.books, BUILD_COUNTS.loreBooks, 'setup.source.books').filter(book => typeof book === 'string' && book && book.length <= 200))],
        } : {}),
    };
}

/** Reads setup.levels; a missing or broken value reads as the defaults. */
export function levelsOf(raw) {
    const r = isObject(raw) ? raw : {};
    return {
        enabled: typeof r.enabled === 'boolean' ? r.enabled : LEVELS_DEFAULT.enabled,
        startLevel: int(r.startLevel, 1, 3, LEVELS_DEFAULT.startLevel),
        pace: oneOf(r.pace, LEVEL_PACES, LEVELS_DEFAULT.pace),
    };
}

/** Reads setup.chatroom; a missing or broken value reads as the defaults. */
export function chatroomOf(raw, ctx = context()) {
    const r = isObject(raw) ? raw : {};
    const seen = new Set();
    const extraCards = [];
    for (const [i, item] of list(ctx, r.extraCards, BUILD_COUNTS.chatroomExtraCards, 'setup.chatroom.extraCards').entries()) {
        const ref = cardRef(ctx, item, `setup.chatroom.extraCards.${i}`);
        if (ref && !seen.has(ref.key)) {
            seen.add(ref.key);
            extraCards.push(ref);
        }
    }
    return {
        enabled: typeof r.enabled === 'boolean' ? r.enabled : CHATROOM_DEFAULT.enabled,
        style: isChatroomStyle(r.style) ? r.style : CHATROOM_DEFAULT.style,
        extraCards,
    };
}

function sanitiseSheet(ctx, raw) {
    if (!isObject(raw)) return null;
    known(ctx, raw, ['personaId', 'personaHash', 'draftRevision', 'sheet'], 'setup.sheet');
    if (!isObject(raw.sheet)) return null;
    return {
        personaId: typeof raw.personaId === 'string' ? line(ctx, raw.personaId, 200, 'setup.sheet.personaId') : null,
        personaHash: hash(raw.personaHash),
        draftRevision: int(raw.draftRevision, 0, Number.MAX_SAFE_INTEGER, 0),
        // Checked again by the sheet rules at Play; kept here as plain data.
        sheet: plainJson(raw.sheet),
    };
}

function sanitiseSetup(ctx, raw, kind) {
    known(ctx, raw, SETUP_KEYS, 'setup');
    const r = isObject(raw) ? raw : {};
    const persona = isObject(r.persona) ? r.persona : {};
    known(ctx, r.persona, ['id', 'noteIds'], 'setup.persona');
    const cast = isObject(r.castSelection) && typeof r.castSelection.id === 'string' && ID_PATTERN.test(r.castSelection.id) ? r.castSelection : null;
    if (cast) known(ctx, cast, ['id', 'revision', 'manifestHash', ...(kind === 'kamige' ? ['people'] : [])], 'setup.castSelection');
    // Who a kamige's player invited, as the server last saw the selection and the cards: the build knows them by it once either is gone.
    const people = kind === 'kamige' && cast && Array.isArray(cast.people) ? cast.people
        .filter(person => isObject(person) && typeof person.id === 'string' && CAST_ID.test(person.id))
        .map(person => ({
            id: person.id,
            name: line(ctx, person.name, 100, 'setup.castSelection.people.name'),
            role: person.role === 'starter' ? 'starter' : 'guest',
            ...(CARD_KEY.test(person.key ?? '') ? { key: person.key } : {}),
            ...(hash(person.cardHash) ? { cardHash: person.cardHash } : {}),
            // Cards this person had before, oldest first, with what the player allowed on each.
            ...(Array.isArray(person.was) && person.was.length ? { was: person.was.slice(-20).filter(entry => isObject(entry) && hash(entry.cardHash)).map(({ cardHash, checks }) => ({
                cardHash,
                ...(Array.isArray(checks) && checks.length ? { checks: checks.slice(0, BUILD_COUNTS.characterChecks).map((check, i) => sanitiseCheck(ctx, check, i, `setup.castSelection.people.was.${i}`, true)) } : {}),
            })) } : {}),
            // Not invited at the moment: taken out by the player, or lost with their card or the selection.
            ...(['left', 'gone'].includes(person.away) ? { away: person.away } : {}),
        }))
        .filter(person => person.name) : [];
    const castFit = {};
    if (isObject(r.castFit)) {
        for (const [key, note] of Object.entries(r.castFit)) {
            if (CARD_KEY.test(key) && !key.startsWith('.') && typeof note === 'string') castFit[key] = text(ctx, note, CAPS.castFit, `setup.castFit.${key}`);
            else ctx.advisories.push(`setup.castFit.${key}:dropped`);
        }
    }
    const lore = isObject(r.lore) ? r.lore : {};
    known(ctx, r.lore, ['books', 'pathfinder'], 'setup.lore');
    const source = sourceOf(r.source, ctx);
    return {
        gm: typeof r.gm === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(r.gm) ? r.gm : null,
        gmInStory: r.gmInStory === true,
        persona: {
            id: typeof persona.id === 'string' && persona.id ? line(ctx, persona.id, 200, 'setup.persona.id') : null,
            noteIds: [...new Set(list(ctx, persona.noteIds, BUILD_COUNTS.noteIds, 'setup.persona.noteIds').filter(id => typeof id === 'string' && id && id.length <= 200))],
        },
        powers: r.powers === undefined || r.powers === null ? null : plainJson(r.powers),
        castSelection: cast ? {
            id: cast.id,
            revision: int(cast.revision, 0, Number.MAX_SAFE_INTEGER, null),
            manifestHash: hash(cast.manifestHash),
            ...(people.length ? { people } : {}),
        } : null,
        castFit,
        lore: {
            books: [...new Set(list(ctx, lore.books, BUILD_COUNTS.loreBooks, 'setup.lore.books').filter(book => typeof book === 'string' && book && book.length <= 200))],
            pathfinder: lore.pathfinder !== false,
        },
        tier: oneOf(r.tier, Object.keys(TIERS), null),
        length: oneOf(r.length, Object.keys(LENGTHS), null),
        webSearch: oneOf(r.webSearch, WEB_SEARCH_MODES, 'off'),
        prose: isObject(r.prose) ? plainJson(r.prose) : null,
        story: isObject(r.story) ? plainJson(r.story) : null,
        // Reserved for the persona stat sheet (plan 8): null means 'draft it at Play'.
        sheet: sanitiseSheet(ctx, r.sheet),
        // Reserved for levelling (plan 9.8) and the Chatroom page (plan 10.9).
        levels: levelsOf(r.levels),
        chatroom: chatroomOf(r.chatroom, ctx),
        invited: invitedOf(r.invited, ctx, kind),
        // Absent, not null, when there is none: a build made before this keeps its bytes.
        ...(source ? { source } : {}),
    };
}

function sanitiseCompiled(ctx, raw) {
    if (!isObject(raw)) return null;
    known(ctx, raw, ['inputHash', 'wordsHash', 'ok', 'errors', 'at'], 'compiled');
    return {
        inputHash: hash(raw.inputHash),
        wordsHash: hash(raw.wordsHash),
        ok: raw.ok === true,
        errors: list(ctx, raw.errors, 200, 'compiled.errors').map((error, i) => line(ctx, error, CAPS.error, `compiled.errors.${i}`)).filter(Boolean),
        at: iso(raw.at),
    };
}

function sanitisePlays(ctx, raw) {
    return list(ctx, raw, BUILD_COUNTS.plays, 'plays').flatMap(play => {
        if (!isObject(play) || typeof play.campaignId !== 'string' || !ID_PATTERN.test(play.campaignId)) return [];
        return [{ campaignId: play.campaignId, version: int(play.version, 1, Number.MAX_SAFE_INTEGER, null), startedAt: iso(play.startedAt) }];
    });
}

function sanitisePolish(ctx, raw, kind) {
    if (raw === null || raw === undefined) return null;
    if (kind !== 'kamige' || !isObject(raw)) {
        ctx.advisories.push('polish:dropped');
        return null;
    }
    known(ctx, raw, ['parts', 'done'], 'polish');
    const allowed = new Set(partIdsOf(kind));
    const parts = {};
    if (isObject(raw.parts)) {
        for (const [part, entry] of Object.entries(raw.parts).slice(0, 16)) {
            if (!allowed.has(part) || !isObject(entry)) {
                ctx.advisories.push(`polish.parts.${part}:dropped`);
                continue;
            }
            known(ctx, entry, ['hash', 'basis', 'proposalId', 'sceneBasis'], `polish.parts.${part}`);
            const value = hash(entry.hash);
            const proposalId = smallId(entry.proposalId);
            if (!value || !proposalId) {
                ctx.advisories.push(`polish.parts.${part}:dropped`);
                continue;
            }
            const sceneBasis = isObject(entry.sceneBasis)
                ? Object.fromEntries(Object.entries(entry.sceneBasis).flatMap(([sceneId, sceneHash]) => (smallId(sceneId) && hash(sceneHash) ? [[sceneId, sceneHash]] : [])))
                : null;
            parts[part] = {
                hash: value,
                basis: hash(entry.basis),
                proposalId,
                ...(sceneBasis && Object.keys(sceneBasis).length ? { sceneBasis } : {}),
            };
        }
    }
    const done = [...new Set(list(ctx, raw.done, 400, 'polish.done').map((item, i) => line(ctx, item, 160, `polish.done.${i}`)).filter(Boolean))];
    return Object.keys(parts).length ? { parts, done } : null;
}

function sanitiseRevisionRun(ctx, raw, kind) {
    if (raw === null || raw === undefined) return null;
    if (kind !== 'kamige' || !isObject(raw)) {
        ctx.advisories.push('revisionRun:dropped');
        return null;
    }
    known(ctx, raw, ['part', 'instruction', 'chip', 'proposalId', 'before', 'basis', 'sceneBasis', 'done', 'coverage', 'questions'], 'revisionRun');
    const part = oneOf(raw.part, partIdsOf(kind), null);
    const proposalId = smallId(raw.proposalId);
    const before = hash(raw.before);
    if (!part || !proposalId || !before) {
        ctx.advisories.push('revisionRun:dropped');
        return null;
    }
    const sceneBasis = isObject(raw.sceneBasis)
        ? Object.fromEntries(Object.entries(raw.sceneBasis).flatMap(([sceneId, sceneHash]) => (smallId(sceneId) && hash(sceneHash) ? [[sceneId, sceneHash]] : [])))
        : null;
    const questions = list(ctx, raw.questions, 40, 'revisionRun.questions').flatMap((item, i) => {
        if (!isObject(item)) return [];
        const plain = line(ctx, item.plain, CAPS.question, `revisionRun.questions.${i}.plain`);
        if (!plain) return [];
        const suggestions = list(ctx, item.suggestions, 4, `revisionRun.questions.${i}.suggestions`)
            .map((word, j) => line(ctx, word, CAPS.suggestion, `revisionRun.questions.${i}.suggestions.${j}`))
            .filter(Boolean);
        return [{ plain, suggestions }];
    });
    return {
        part,
        instruction: text(ctx, raw.instruction, 2000, 'revisionRun.instruction'),
        chip: raw.chip ? line(ctx, raw.chip, 80, 'revisionRun.chip') : null,
        proposalId,
        before,
        basis: hash(raw.basis),
        ...(sceneBasis && Object.keys(sceneBasis).length ? { sceneBasis } : {}),
        done: [...new Set(list(ctx, raw.done, 400, 'revisionRun.done').map((item, i) => line(ctx, item, 160, `revisionRun.done.${i}`)).filter(Boolean))],
        coverage: list(ctx, raw.coverage, 200, 'revisionRun.coverage').map((item, i) => line(ctx, item, CAPS.coverage, `revisionRun.coverage.${i}`)).filter(Boolean),
        ...(questions.length ? { questions } : {}),
    };
}

const TOP_KEYS = ['schema', 'kind', 'id', 'revision', 'saveId', 'createdAt', 'updatedAt', 'title', 'origin', 'sealed', 'seed', 'brief', 'interview', 'parts', 'proposals', 'setup', 'compiled', 'plays', 'polish', 'revisionRun'];

/**
 * Cleans a build record into the bk.build/2 shape: known fields only, text
 * capped, counts bounded, defaults filled. Errors are things that must be
 * refused rather than trimmed (an over-long brief, a keepsake with a bonus,
 * a missing or unknown kind).
 * @returns {{build: object, advisories: string[], errors: string[]}}
 */
export function sanitiseBuild(raw) {
    const ctx = context();
    if (!isObject(raw)) return { build: null, advisories: [], errors: ['build:type'] };
    known(ctx, raw, TOP_KEYS, 'build');
    const partsRaw = isObject(raw.parts) ? raw.parts : {};
    known(ctx, partsRaw, partIdsOf(raw.kind), 'parts');
    // A build that does not say what it makes is never guessed to be a campaign.
    if (!BUILD_KINDS.includes(raw.kind)) ctx.errors.push('kind');
    const polish = sanitisePolish(ctx, raw.polish, raw.kind);
    const revisionRun = sanitiseRevisionRun(ctx, raw.revisionRun, raw.kind);
    const build = {
        schema: BUILD_SCHEMA,
        kind: oneOf(raw.kind, BUILD_KINDS, null),
        id: typeof raw.id === 'string' && ID_PATTERN.test(raw.id) ? raw.id : null,
        revision: int(raw.revision, 1, Number.MAX_SAFE_INTEGER, 1),
        saveId: typeof raw.saveId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.saveId) ? raw.saveId : null,
        createdAt: iso(raw.createdAt),
        updatedAt: iso(raw.updatedAt),
        title: line(ctx, raw.title, CAPS.title, 'title'),
        origin: sanitiseOrigin(ctx, raw.origin),
        sealed: raw.sealed === true,
        seed: typeof raw.seed === 'string' && /^[A-Za-z0-9|:_-]{1,64}$/.test(raw.seed) ? raw.seed : '',
        brief: sanitiseBrief(ctx, raw.brief, raw.kind),
        interview: sanitiseInterview(ctx, raw.interview, raw),
        parts: Object.fromEntries(partIdsOf(raw.kind).map(part => [part, sanitisePart(ctx, part, partsRaw[part], `parts.${part}`, raw.kind)])),
        proposals: sanitiseProposals(ctx, raw.proposals, raw.kind),
        setup: sanitiseSetup(ctx, raw.setup, raw.kind),
        compiled: sanitiseCompiled(ctx, raw.compiled),
        plays: sanitisePlays(ctx, raw.plays),
        ...(polish ? { polish } : {}),
        ...(revisionRun ? { revisionRun } : {}),
    };
    return { build, advisories: [...new Set(ctx.advisories)], errors: [...new Set(ctx.errors)] };
}

/**
 * Structural check of a stored record, after sanitising: the fields the store
 * relies on. Returns error codes; an empty list means the record can be saved.
 */
export function validateBuild(build) {
    const errors = [];
    if (!isObject(build)) return ['build:type'];
    if (build.schema !== BUILD_SCHEMA) errors.push('schema');
    if (!BUILD_KINDS.includes(build.kind)) errors.push('kind');
    if (typeof build.id !== 'string' || !ID_PATTERN.test(build.id)) errors.push('id');
    if (!Number.isInteger(build.revision) || build.revision < 1) errors.push('revision');
    if (typeof build.seed !== 'string' || !build.seed) errors.push('seed');
    if (typeof build.brief?.text !== 'string' || build.brief.text.length > BUILD_LIMITS.brief) errors.push('brief:too_long');
    for (const part of partIdsOf(build.kind)) {
        const record = build.parts?.[part];
        if (!isObject(record) || !PART_STATUSES.includes(record.status) || typeof record.locked !== 'boolean') errors.push(`parts.${part}`);
    }
    const levels = build.setup?.levels;
    if (!isObject(levels) || typeof levels.enabled !== 'boolean' || !Number.isInteger(levels.startLevel) || levels.startLevel < 1 || levels.startLevel > 3 || !LEVEL_PACES.includes(levels.pace)) errors.push('setup.levels');
    const chatroom = build.setup?.chatroom;
    if (!isObject(chatroom) || typeof chatroom.enabled !== 'boolean' || !isChatroomStyle(chatroom.style) || !Array.isArray(chatroom.extraCards) || chatroom.extraCards.length > BUILD_COUNTS.chatroomExtraCards) errors.push('setup.chatroom');
    if (build.setup?.sheet !== null && !isObject(build.setup?.sheet)) errors.push('setup.sheet');
    return errors;
}

/**
 * A new, empty build. The store supplies the id, seed and time.
 * @param {{id: string, seed: string, at: string, kind?: 'campaign'|'kamige', title?: string, origin?: object, sealed?: boolean, brief?: object, interview?: object, setup?: object, parts?: object}} init
 */
export function newBuild({ id, seed, at, kind = 'campaign', title = '', origin = { kind: 'mine' }, sealed = false, brief = {}, interview = {}, setup = {}, parts = {} } = {}) {
    const { build, errors } = sanitiseBuild({
        schema: BUILD_SCHEMA,
        kind,
        id,
        revision: 1,
        createdAt: at,
        updatedAt: at,
        title,
        origin,
        sealed,
        seed,
        brief,
        interview,
        parts,
        proposals: [],
        setup,
        compiled: null,
        plays: [],
    });
    return { build, errors };
}

// ---------------------------------------------------------------- migrations

/**
 * Routes from one schema major to the next: MIGRATIONS[n] turns a bk.build/n
 * record into bk.build/(n+1). /2 gives every build a kind; a build from
 * before that is a campaign, and nothing else in it changes.
 */
export const BUILD_MIGRATIONS = Object.freeze({
    1: record => ({ ...record, schema: 'bk.build/2', kind: 'campaign' }),
});

/**
 * Reads any stored build. Runs on read; the file is rewritten only on the
 * next save. A record from a newer version is never changed: it comes back
 * read-only with the notice the list shows.
 * @returns {{ok: true, build: object, from: number, advisories: string[]} | {ok: false, readOnly: boolean, reason: string, notice?: string}}
 */
export function migrateBuild(raw) {
    const match = /^([a-z.-]+)\/(\d+)$/.exec(String(raw?.schema ?? ''));
    if (!isObject(raw) || !match || match[1] !== BUILD_SCHEMA_NAME) return { ok: false, readOnly: false, reason: 'bad_schema' };
    const from = Number(match[2]);
    if (from > BUILD_SCHEMA_MAJOR) return { ok: false, readOnly: true, reason: 'newer', notice: NEWER_BUILD_NOTICE };
    let value = raw;
    for (let major = from; major < BUILD_SCHEMA_MAJOR; major += 1) {
        const step = BUILD_MIGRATIONS[major];
        if (typeof step !== 'function') return { ok: false, readOnly: false, reason: 'no_route' };
        value = step(value);
    }
    if (!BUILD_KINDS.includes(value.kind)) return { ok: false, readOnly: false, reason: 'bad_kind' };
    const { build, advisories } = sanitiseBuild(value);
    return { ok: true, build, from, advisories };
}

// ---------------------------------------------------------------- status, locks, writes

const refusal = (build, errors, otherwise) => new StoreError(400, 'bad_part_value', build.kind === 'kamige' ? kamigeReasons(errors) : otherwise, { errors });

function requirePart(build, part) {
    if (!partIdsOf(build.kind).includes(part)) throw new StoreError(400, 'bad_part', 'That part of the build does not exist.');
}

function lockedError() {
    return new StoreError(409, 'part_locked', LOCKED_PART_MESSAGE);
}

/** A job may write a part only while it is empty and unlocked ('Write the campaign' fills empty parts only). */
export function jobMayWrite(record) {
    return !!record && record.locked !== true && record.status === 'empty';
}

/** A part takes a suggestion only while it is unlocked. */
export function mayTakeSuggestion(record) {
    return !!record && record.locked !== true;
}

/** The status chip the player sees: 'Locked' wins over the part's own status. */
export function partChip(record) {
    if (record?.locked) return 'locked';
    return record?.status ?? 'empty';
}

/**
 * Writes one part. A player's edit is 'edited'; a model's draft is 'drafted'.
 * A locked part refuses every write. `basis` is the hash of the upstream parts
 * it was written against (builder/plan.js basisFor).
 */
export function setPart(build, part, value, { by = { kind: 'player', label: '' }, at = null, basis = null, status } = {}) {
    requirePart(build, part);
    const record = build.parts[part];
    if (record.locked) throw lockedError();
    const ctx = context();
    const clean = sanitisePartValue(part, value, ctx, part, build.kind);
    if (ctx.errors.length) throw refusal(build, ctx.errors, 'That part holds something the game cannot keep.');
    const empty = isEmptyPartValue(part, clean);
    const kind = by?.kind === 'player' ? 'edited' : 'drafted';
    const next = clone(build);
    next.parts[part] = {
        value: clean,
        status: empty ? 'empty' : oneOf(status, PART_STATUSES, kind),
        locked: false,
        by: empty ? null : writer(context(), by, 'by'),
        at: empty ? null : iso(at),
        basis: empty ? null : hash(basis),
    };
    return refreshProposals(next);
}

export function setLock(build, part, locked) {
    requirePart(build, part);
    const next = clone(build);
    next.parts[part].locked = locked === true;
    return next;
}

/** Whether the part itself changed since a suggestion was asked for. */
export const partMoved = (build, { part, before }) => before !== null && before !== STALE_BEFORE && before !== valueHash(build.parts[part].value);

/** Marks waiting suggestions whose part changed since they were asked for. */
export function refreshProposals(build) {
    const next = clone(build);
    next.proposals = next.proposals.map(item => ({ ...item, stale: item.stale === true || (item.before !== null && item.before !== valueHash(next.parts[item.part].value)) }));
    return next;
}

/**
 * Adds a model's suggestion beside a part. It replaces nothing until the
 * player accepts it. `before` is the part's value hash when the job read it;
 * if the player edited the part meanwhile the suggestion arrives stale.
 */
export function makeProposal(build, { id, part, after, coverage = '', questions = [], by = null, at = null, jobId = null, before, late = false, only = null, basis = null, sceneBasis = null }) {
    requirePart(build, part);
    if (!smallId(id)) throw new StoreError(400, 'bad_proposal', 'That suggestion id is not valid.');
    // Words that were already on their way when the part was locked may still wait beside it.
    if (build.parts[part].locked && !late) throw lockedError();
    if (build.proposals.length >= BUILD_COUNTS.proposals) {
        throw new StoreError(409, 'too_many_suggestions', `This build has ${BUILD_COUNTS.proposals} suggestions waiting. Use or discard some, then try again.`);
    }
    if (build.proposals.some(item => item.id === id)) throw new StoreError(409, 'duplicate_proposal', 'That suggestion is already waiting.');
    const ctx = context();
    const clean = sanitisePartValue(part, after, ctx, 'after', build.kind);
    if (ctx.errors.length) throw refusal(build, ctx.errors, 'That suggestion holds something the game cannot keep.');
    const next = clone(build);
    next.proposals.push(...sanitiseProposals(context(), [{
        id, part, after: clean, coverage, questions, by, at, jobId,
        before: before === undefined ? valueHash(build.parts[part].value) : before,
        ...(only ? { only } : {}),
        ...(basis ? { basis } : {}),
        ...(sceneBasis ? { sceneBasis } : {}),
    }], build.kind));
    return refreshProposals(next);
}

function hasEarlyEndingWords(earlyEndings) {
    return Object.values(earlyEndings ?? {}).some(entry => Boolean(entry?.title?.trim() || entry?.lines?.length));
}

function mergeProposalAfter(part, current, after, only) {
    if (part !== 'script' || !isObject(current) || !isObject(after)) return after;
    const merged = {
        scenes: clone(current.scenes ?? {}),
        hearts: clone(current.hearts ?? {}),
        earlyEndings: clone(current.earlyEndings ?? {}),
    };
    if (only) {
        for (const id of only.scenes ?? []) {
            if (Object.hasOwn(after.scenes ?? {}, id)) merged.scenes[id] = clone(after.scenes[id]);
        }
        for (const how of only.earlyEndings ?? []) {
            if (Object.hasOwn(after.earlyEndings ?? {}, how)) merged.earlyEndings[how] = clone(after.earlyEndings[how]);
        }
        for (const id of only.hearts ?? []) {
            if (Object.hasOwn(after.hearts ?? {}, id)) merged.hearts[id] = clone(after.hearts[id]);
        }
        return merged;
    }
    return {
        scenes: clone(after.scenes ?? {}),
        hearts: Object.keys(after.hearts ?? {}).length ? clone(after.hearts) : merged.hearts,
        earlyEndings: hasEarlyEndingWords(after.earlyEndings) ? clone(after.earlyEndings) : merged.earlyEndings,
    };
}

/**
 * Uses a suggestion. The before-check refuses a suggestion written against an
 * older version of the part unless the player confirms it after seeing
 * 'You changed this part while it was being written'.
 */
export function acceptProposal(build, proposalId, { at = null, confirmStale = false, basis = null } = {}) {
    const proposal = build.proposals.find(item => item.id === proposalId);
    if (!proposal) throw new StoreError(404, 'unknown_proposal', 'That suggestion is no longer waiting.');
    if (build.parts[proposal.part].locked) throw lockedError();
    const changed = partMoved(build, proposal);
    if ((proposal.stale === true || changed) && !confirmStale) {
        const message = changed
            ? uiText('You changed this part while it was being written. Check the suggestion, then use it again.')
            : uiText('Something this suggestion was written from has changed. Check the suggestion, then use it again.');
        throw new StoreError(409, 'suggestion_stale', message);
    }
    const value = mergeProposalAfter(proposal.part, build.parts[proposal.part].value, proposal.after, proposal.only);
    const next = setPart(build, proposal.part, value, { by: proposal.by ?? { kind: 'model', label: '' }, at, basis, status: 'drafted' });
    next.proposals = next.proposals.filter(item => item.id !== proposalId);
    if (next.revisionRun?.proposalId === proposalId) delete next.revisionRun;
    return next;
}

export function discardProposal(build, proposalId) {
    const next = clone(build);
    next.proposals = next.proposals.filter(item => item.id !== proposalId);
    if (next.revisionRun?.proposalId === proposalId) delete next.revisionRun;
    return next;
}

// ---------------------------------------------------------------- versions

function defaultVersionName(at) {
    const value = iso(at);
    return value ? `${value.slice(0, 10)} ${value.slice(11, 16)} UTC` : 'Saved version';
}

/** A named snapshot: bk.build-version/1. */
export function versionRecord(build, { n, name = '', at }) {
    const label = line(context(), name, 80, 'name').trim();
    return { schema: BUILD_VERSION_SCHEMA, n, name: label || defaultVersionName(at), at: iso(at), build: clone(build) };
}

/**
 * The build after restoring a snapshot: the snapshot's words, answers and
 * choices, with this build's id, kind, revision, play history and origin kept.
 */
export function restoredBuild(current, snapshot, { at }) {
    const { build } = sanitiseBuild({
        ...clone(snapshot),
        id: current.id,
        kind: current.kind,
        revision: current.revision,
        saveId: null,
        createdAt: current.createdAt,
        updatedAt: at,
        origin: current.origin,
        plays: current.plays,
        compiled: null,
    });
    return build;
}

// ---------------------------------------------------------------- what lists show

/** Parts this build needs before it can be compiled without writing anything. */
export function requiredParts(build) {
    if (build?.kind === 'kamige') {
        const { focus, bonds, script } = kamigeSettings(build);
        return [
            'premise', 'core', 'cast', 'places', 'finale', 'endings', 'facts', 'scenes',
            ...(focus === 'romance' ? [] : ['loot', 'testimonies']),
            ...(bonds ? ['bonds', 'routes'] : []),
            ...(script === 'ahead' ? ['script'] : []),
        ];
    }
    const ownWorld = build?.parts?.premise?.value?.genre === OPEN_TABLE_GENRE;
    const noFights = hasDoorsLayout(build);
    return REQUIRED_PARTS.filter(part => !(ownWorld && part === 'ally') && !(noFights && (part === 'encounters' || part === 'bestiary')));
}

/** 'Brief only', 'In progress: 4 of 12 parts' or 'Ready to play'. */
export function buildProgress(build) {
    const needed = requiredParts(build);
    const done = needed.filter(part => build.parts[part].status !== 'empty').length;
    const anything = partIdsOf(build.kind).some(part => build.parts[part].status !== 'empty');
    const label = !anything ? 'Brief only' : done === needed.length ? 'Ready to play' : `In progress: ${done} of ${needed.length} parts`;
    return { done, total: needed.length, label };
}

/** The card Mine shows. A sealed build shows only its title, pitch, genre and length. */
export function buildCard(build) {
    const premise = build.parts.premise.value;
    return {
        id: build.id,
        title: build.title || premise.title,
        pitch: premise.pitch,
        genre: premise.genre,
        length: build.setup.length ?? premise.length,
        progress: buildProgress(build),
        sealed: build.sealed,
        // Surprise Me lists the sealed builds it kept ('Kept surprises').
        origin: build.origin.kind,
        updatedAt: build.updatedAt,
        plays: build.plays.length,
        // 'Play' needs the premise; the rest can be written at Begin. A sealed surprise is drawn, so even its premise can be.
        playable: build.parts.premise.status !== 'empty' || (build.kind === 'kamige' && build.sealed && build.origin?.kind === 'surprise'),
        readOnly: false,
        ...(premise.description ? { description: premise.description } : {}),
        ...(build.kind === 'kamige' ? { kind: 'kamige', ...(isLooseSurprise(build) ? { loose: true } : {}) } : {}),
    };
}

/** A surprise kamige nobody kept or played yet. The next one drawn takes its place. */
export function isLooseSurprise(build) {
    return build.kind === 'kamige' && build.sealed && build.origin.kind === 'surprise' && !build.origin.kept && !build.origin.buildId && !build.plays.length;
}
