// Campaign build files (plan 2.6): bk.build-file/2, written as
// <slug>.bk-build.json; a /1 file, from before builds had a kind, still
// reads. A file holds the current build only: no versions, no play history,
// no model names and no connection details. Invited characters travel as a
// name, a role and a card fingerprint, never the card's text, portrait or
// private notes, and in a kamige with the id its parts name them by;
// lorebooks travel as names. A Chatroom style of the player's
// own, and a platform prompt they changed, stay in the account: the file only
// says that one was left out. Reading a file runs every text through the same
// cleaning as a scenario import, drops and reports what the game does not
// use, and checks the world words by the same rules as a generated world: a
// part that fails comes in as 'Needs another look' rather than refusing the
// file. Pure: no files, no clock.

import { clone } from '../rules/canonical.js';
import { promptLikeScore, sanitiseText } from '../prompts/sanitise.js';
import { StoreError, isCustomStyleId } from '../store/paths.js';
import { compileBuild } from './compile.js';
import { kamigeReasons } from './kamige-reasons.js';
import {
    BUILD_COUNTS,
    BUILD_KINDS,
    BUILD_LIMITS,
    BUILD_SCHEMA,
    CHATROOM_DEFAULT,
    CHATROOM_STYLES,
    isEmptyPartValue,
    partIdsOf,
    sanitiseBuild,
} from './model.js';
import { ownerByName } from './notes.js';

export const BUILD_FILE_SCHEMA = 'bk.build-file/2';
export const BUILD_FILE_SCHEMA_NAME = 'bk.build-file';
export const BUILD_FILE_MAJOR = 2;
export const BUILD_FILE_SUFFIX = '.bk-build.json';
export const DROPPED_NOTICE = 'Parts the game does not use were left out';
export const NEEDS_LOOK_NOTICE = 'Some parts need another look';
export const STYLE_LEFT_OUT_NOTICE = 'This build\'s custom Chatroom style was not in the file, so its Chatroom uses In-World until you pick another';
export const PROMPT_LEFT_OUT_NOTICE = 'This build\'s changed Chatroom prompt was not in the file, so its Chatroom uses the one you have for that platform';

const FILE_KEYS = ['schema', 'kind', 'title', 'sealed', 'seed', 'layout', 'brief', 'interview', 'parts', 'setup', 'cards'];
const FILE_PART_KEYS = ['value', 'status', 'locked', 'at', 'basis'];
// Setup keys that point into the exporting account's own library. Cards
// travel in `cards` instead; the rest have no meaning in another account.
const LOCAL_SETUP_KEYS = ['castSelection', 'castFit', 'invited'];
// Keys never written into a file from the free-form setup choices.
const CONNECTION_KEY = /^(?:profiles?|profileid|connections?|connectionprofile|models?|modelid|modelname|apikey|api_key|apiurl|endpoint|proxy|reverseproxy|secrets?|token|password)$/i;
// Fields that hold ids, choices or hashes, not words: never run through text cleaning.
const NOT_WORDS = new Set([
    'genre', 'secondaryGenre', 'length', 'recommendedTier', 'intensity', 'pattern', 'flag', 'id', 'kind',
    'owner', 'status', 'at', 'basis', 'gmId', 'packHash', 'step', 'mode', 'genres', 'fingerprint', 'role',
    'disposition', 'hash', 'skill',
]);
const KEEPSAKE_MECHANICS = ['bonus', 'value', 'effect', 'effects', 'uses', 'consumable', 'skill', 'tags'];

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

function withoutConnections(value) {
    if (Array.isArray(value)) return value.map(withoutConnections);
    if (!isObject(value)) return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => !CONNECTION_KEY.test(key)).map(([key, item]) => [key, withoutConnections(item)]));
}

/** '<slug>.bk-build.json' from the build's title. */
export function buildFileName(build) {
    const kind = build?.kind === 'kamige' ? 'kamige' : 'campaign';
    const title = String(build?.title || build?.parts?.premise?.value?.title || `${kind} build`);
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || `${kind}-build`;
    return `${slug}${BUILD_FILE_SUFFIX}`;
}

const CHATROOM_KEYS = ['enabled', 'style', 'extraCards', 'leftOut'];

/** The Chatroom choice as a file holds it: a built-in style only, and what was left out ('style' or 'prompt'). */
function fileChatroom({ enabled, style }, promptChanged) {
    const builtin = CHATROOM_STYLES.includes(style);
    const leftOut = !builtin ? 'style' : promptChanged ? 'prompt' : null;
    return { enabled, style: builtin ? style : CHATROOM_DEFAULT.style, extraCards: [], ...(leftOut ? { leftOut } : {}) };
}

/** The Chatroom choice read from a file. Whatever the file says, it names a built-in style and brings no style or prompt in. */
function chatroomFromFile(raw, advisories) {
    if (!isObject(raw)) return { chatroom: raw, notice: null };
    for (const key of Object.keys(raw)) if (!CHATROOM_KEYS.includes(key)) advisories.push(`setup.chatroom.${key}:dropped`);
    const { enabled, style, extraCards, leftOut } = raw;
    const unknown = style !== undefined && !CHATROOM_STYLES.includes(style);
    if (unknown) advisories.push('setup.chatroom.style:dropped');
    return {
        chatroom: { enabled, style: unknown ? CHATROOM_DEFAULT.style : style, extraCards },
        notice: leftOut === 'style' || isCustomStyleId(style) ? STYLE_LEFT_OUT_NOTICE : leftOut === 'prompt' ? PROMPT_LEFT_OUT_NOTICE : null,
    };
}

/**
 * The file for one build.
 * @param {object} build a bk.build/2 record
 * @param {{cards?: {id?: string, name: string, role: 'main'|'guest'|'chatroom', fingerprint: string|null, fit?: string}[]}} [options]
 *   the build's invited characters, already reduced to names, roles and fingerprints by the caller
 * @param {Map<string, string>} [options.names] each invited card's key and name: a keepsake an invited character
 *   carries names them by card name, never by the file name in this account
 * @param {Map<string, string>} [options.owners] the same for people of one name, whose keepsakes name them by id
 * @param {boolean} [options.promptChanged] the player changed the prompt of the build's Chatroom platform
 */
export function exportBuildFile(build, { cards = [], names = new Map(), owners = new Map(), promptChanged = false } = {}) {
    const setup = clone(build.setup);
    for (const key of LOCAL_SETUP_KEYS) delete setup[key];
    for (const key of ['powers', 'prose', 'story', 'sheet']) {
        if (setup[key] !== null && setup[key] !== undefined) setup[key] = withoutConnections(setup[key]);
    }
    setup.chatroom = fileChatroom(setup.chatroom, promptChanged);
    // The card a build was made from travels as a credit: its name and fingerprint, no file name and no words.
    if (setup.source) setup.source = { name: setup.source.name, fingerprint: setup.source.fingerprint };
    return {
        schema: BUILD_FILE_SCHEMA,
        kind: build.kind,
        title: build.title,
        sealed: build.sealed === true,
        seed: build.seed,
        // A kept world's layout travels with its words, so they compile to the same world in another account.
        ...(build.origin?.layout ? { layout: clone(build.origin.layout) } : {}),
        brief: clone(build.brief),
        // Character checks quote the card as written, so they stay in the account.
        interview: {
            rounds: build.interview.rounds.map(round => ({
                ...clone(round),
                questions: round.questions.map(item => {
                    const question = clone(item);
                    delete question.open;
                    return question;
                }),
                voiceFailed: round.voiceFailed ? sanitiseText(round.voiceFailed, { max: 300 }) || null : null,
            })),
        },
        // Who wrote each part (a model's name) stays out; the words, status and lock travel.
        parts: Object.fromEntries(partIdsOf(build.kind).map(part => {
            const record = build.parts[part];
            const value = part === 'keepsakes' ? record.value.map(item => ({ ...item, owner: owners.get(item.owner) ?? ownerByName(item.owner, names) })) : clone(record.value);
            return [part, { value, status: record.status, locked: record.locked, at: record.at, basis: record.basis }];
        })),
        setup,
        cards: cards.map(card => ({
            ...(card.id ? { id: card.id } : {}),
            name: card.name,
            role: card.role,
            fingerprint: card.fingerprint ?? null,
            ...(card.fit ? { fit: card.fit } : {}),
        })),
    };
}

function cleanWords(value, where, notes) {
    if (typeof value === 'string') {
        const clean = sanitiseText(value, { max: BUILD_LIMITS.bytes }).replace(/\u2014/g, ', ');
        if (clean && promptLikeScore(clean) >= 0.5) notes.push(where);
        return clean;
    }
    if (Array.isArray(value)) return value.map((item, i) => cleanWords(item, `${where}.${i}`, notes));
    if (!isObject(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, NOT_WORDS.has(key) ? item : cleanWords(item, `${where}.${key}`, notes)]));
}

function fileError(status, code, message) {
    return new StoreError(status, code, message);
}

// No build this game writes comes near this; a deeper file is damaged or made to break the reader.
const NESTING_MAX = 40;

/** Whether a parsed file is nested deeper than any build. Walks level by level, so depth cannot exhaust it. */
function tooDeep(raw) {
    let level = [raw];
    for (let depth = 0; level.length; depth++) {
        if (depth > NESTING_MAX) return true;
        level = level.flatMap(item => (item && typeof item === 'object' ? Object.values(item).filter(child => child && typeof child === 'object') : []));
    }
    return false;
}

export function assertShallow(raw) {
    if (tooDeep(raw)) throw fileError(400, 'bad_build_file', 'That file is nested too deeply to be a build. Export the build again, then import the new file.');
}

/** Refuses what is not a build file this version reads; returns the file's version. */
function checkSchema(raw) {
    if (!isObject(raw)) throw fileError(400, 'bad_build_file', 'That file is not a campaign build.');
    if (raw.schema === 'bk.scenario/1') throw fileError(400, 'scenario_file', 'That file is a scenario, not a campaign build. Import it as a scenario.');
    const match = /^([a-z.-]+)\/(\d+)$/.exec(String(raw.schema ?? ''));
    if (!match || match[1] !== BUILD_FILE_SCHEMA_NAME) throw fileError(400, 'bad_build_file', 'That file is not a campaign build.');
    if (Number(match[2]) > BUILD_FILE_MAJOR) {
        throw fileError(409, 'build_file_newer', `This ${raw.kind === 'kamige' ? 'kamige' : 'campaign'} build was made by a newer version of Neconyan. Update Neconyan to import it.`);
    }
    return Number(match[2]);
}

/** Keepsakes are story notes: a bonus or a fifth keepsake for one owner is left out and the part flagged. */
function keepsakesOnly(value, advisories) {
    if (!Array.isArray(value)) return { value, flagged: false };
    let flagged = false;
    const counts = new Map();
    const kept = [];
    for (const [i, item] of value.entries()) {
        if (!isObject(item)) {
            kept.push(item);
            continue;
        }
        const next = { ...item };
        for (const key of KEEPSAKE_MECHANICS) {
            if (Object.hasOwn(next, key)) {
                delete next[key];
                advisories.push(`parts.keepsakes.value.${i}.${key}:dropped`);
                flagged = true;
            }
        }
        const owner = typeof next.owner === 'string' ? next.owner : 'player';
        const count = (counts.get(owner) ?? 0) + 1;
        counts.set(owner, count);
        if (count > BUILD_COUNTS.keepsakesPerOwner) {
            advisories.push(`parts.keepsakes.value.${i}:dropped`);
            flagged = true;
            continue;
        }
        kept.push(next);
    }
    return { value: kept, flagged };
}

/**
 * Reads a build file into what a new build is made from.
 * @param {unknown} raw the parsed file
 * @returns {{init: object, seed: string|null, advisories: string[], notices: string[], invalid: string[],
 *   cards: object[], books: string[]}}
 */
export function readBuildFile(raw) {
    // A /1 file has no kind: it holds a campaign, whatever else it says.
    const hasKind = checkSchema(raw) > 1;
    if (hasKind && !BUILD_KINDS.includes(raw.kind)) {
        throw fileError(400, 'bad_build_file', 'That file does not say whether it holds a campaign or a kamige, so it cannot be imported. Export the build again, then import the new file.');
    }
    assertShallow(raw);
    const kind = hasKind ? raw.kind : 'campaign';
    const partIds = partIdsOf(kind);
    const advisories = [];
    for (const key of Object.keys(raw)) if (!FILE_KEYS.includes(key) || (key === 'kind' && !hasKind)) advisories.push(`file.${key}:dropped`);
    const flagged = new Set();

    const parts = {};
    if (isObject(raw.parts)) {
        for (const [part, record] of Object.entries(raw.parts)) {
            if (!partIds.includes(part)) {
                advisories.push(`parts.${part}:dropped`);
                continue;
            }
            if (!isObject(record)) continue;
            for (const key of Object.keys(record)) if (!FILE_PART_KEYS.includes(key)) advisories.push(`parts.${part}.${key}:dropped`);
            let value = record.value;
            if (part === 'keepsakes') {
                const checked = keepsakesOnly(value, advisories);
                value = checked.value;
                if (checked.flagged) flagged.add('keepsakes');
            }
            parts[part] = { value, status: record.status, locked: record.locked === true, at: record.at, basis: record.basis };
        }
    }

    const setup = isObject(raw.setup) ? { ...raw.setup } : {};
    for (const key of LOCAL_SETUP_KEYS) {
        if (Object.hasOwn(setup, key)) {
            advisories.push(`setup.${key}:dropped`);
            delete setup[key];
        }
    }
    // A file only credits the card it was made from. It never points at a card in this account.
    if (isObject(setup.source)) {
        const { name, fingerprint, ...rest } = setup.source;
        if (Object.keys(rest).length) advisories.push('setup.source:dropped');
        setup.source = { name, fingerprint };
    }
    setup.invited = Array.isArray(raw.cards) ? raw.cards : [];
    const room = chatroomFromFile(setup.chatroom, advisories);
    setup.chatroom = room.chatroom;

    const interview = isObject(raw.interview) ? { ...raw.interview } : {};
    if (Object.hasOwn(interview, 'characterChecks')) {
        advisories.push('interview.characterChecks:dropped');
        delete interview.characterChecks;
    }
    if (kind === 'kamige' && Array.isArray(interview.rounds)) {
        for (const round of interview.rounds) {
            if (!round || typeof round !== 'object') continue;
            round.imported = true;
            if (!Array.isArray(round.questions)) continue;
            for (const question of round.questions) {
                if (!question || typeof question !== 'object') continue;
                delete question.answerBy;
                delete question.open;
            }
        }
    }

    // The same cleaning a scenario import gets, on every word in the file.
    const promptLike = [];
    const words = cleanWords({ title: raw.title, brief: raw.brief, interview, parts, setup }, 'file', promptLike);
    for (const where of promptLike) {
        advisories.push(`${where.replace(/^file\./, '')}:prompt_like`);
        const part = /^file\.parts\.([a-z]+)\./.exec(where)?.[1];
        if (part) flagged.add(part);
    }

    const { build, advisories: cleaned, errors } = sanitiseBuild({
        schema: BUILD_SCHEMA,
        kind,
        id: 'aaaaaaaaaaaaaaaaaaaa',
        revision: 1,
        title: words.title,
        origin: raw.layout === undefined ? { kind: 'import' } : { kind: 'import', layout: raw.layout },
        sealed: raw.sealed === true,
        seed: raw.seed,
        brief: words.brief,
        interview: words.interview,
        parts: words.parts,
        proposals: [],
        setup: words.setup,
        compiled: null,
        plays: [],
    });
    advisories.push(...cleaned);
    if (errors.includes('brief:too_long')) {
        throw fileError(413, 'brief_too_long', `The brief in this file is longer than ${BUILD_LIMITS.brief.toLocaleString('en-GB')} characters, so it cannot be imported.`);
    }
    if (errors.length) throw fileError(400, 'bad_build_file', kind === 'kamige' ? `That file was not imported. ${kamigeReasons(errors)}` : 'That file holds something the game cannot keep.');

    // The world words are checked by the same rules as a generated world.
    const compiled = compileBuild(build);
    for (const error of compiled.errors) if (partIds.includes(error.part)) flagged.add(error.part);
    const invalid = partIds.filter(part => flagged.has(part) && !isEmptyPartValue(part, build.parts[part].value));
    for (const part of partIds) {
        const record = build.parts[part];
        if (record.status === 'empty') continue;
        record.by = { kind: 'import', label: '' };
        if (invalid.includes(part)) record.status = 'stale';
    }

    const unique = [...new Set(advisories)];
    const notices = [];
    if (unique.some(code => code.endsWith(':dropped'))) notices.push(DROPPED_NOTICE);
    if (invalid.length) notices.push(NEEDS_LOOK_NOTICE);
    if (room.notice) notices.push(room.notice);
    return {
        init: {
            kind: build.kind,
            title: build.title,
            origin: build.origin,
            sealed: build.sealed,
            brief: build.brief,
            interview: build.interview,
            parts: build.parts,
            setup: build.setup,
        },
        seed: build.seed || null,
        advisories: unique,
        notices,
        invalid,
        cards: build.setup.invited,
        books: build.setup.lore.books,
    };
}
