import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { generateTimestamp } from '../util.js';
import { assertStoryCastFits } from './cast-limits.js';
import { StoryStudioError } from './errors.js';

/** The UTF-8 size of one saved story file. The browser measures the same text the same way before it sends it. */
export const MANUSCRIPT_MAX_BYTES = 8 * 1024 * 1024;
export const MANUSCRIPT_TITLE_LENGTH = 200;
export const MANUSCRIPT_DEFAULT_TITLE = 'Untitled story';

const ID_PATTERN = /^ms_[0-9a-f]{16}$/;
const REVISION_PATTERN = /^[0-9a-f][0-9a-f-]{7,63}$/;
export const MANUSCRIPT_STORY_FILE = 'manuscript.jsonl';
export const MANUSCRIPT_PREVIOUS_FILE = 'manuscript.previous.jsonl';
export const MANUSCRIPT_DETAILS_FILE = 'meta.json';
const STORY_FILE = MANUSCRIPT_STORY_FILE;
const PREVIOUS_FILE = MANUSCRIPT_PREVIOUS_FILE;
const DETAILS_FILE = MANUSCRIPT_DETAILS_FILE;
const MAX_WORDS = 100_000_000;

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function fail(status, code, message, details) {
    throw new StoryStudioError(status, code, message, details);
}

export function isManuscriptId(value) {
    return typeof value === 'string' && ID_PATTERN.test(value);
}

/** The app names a story's own lorebook after the story. Any other name was linked by hand or belongs to another story. */
export function isOwnLorebook(name, storyId) {
    const own = `Chat Book ${storyId}`;
    return typeof name === 'string' && (name === own || (name.startsWith(own) && /^ (?:\d+|\(\d+\))$/.test(name.slice(own.length))));
}

export function assertManuscriptId(value) {
    if (!isManuscriptId(value)) fail(400, 'STORY_STUDIO_INVALID_REQUEST', 'A valid story id is required.');
    return value;
}

function manuscriptsDirectory(directories) {
    const root = directories?.root;
    if (typeof root !== 'string' || !root) fail(401, 'STORY_STUDIO_UNAUTHORISED', 'Sign in to use Meownuscript.');
    return path.join(path.resolve(root), 'story-studio', 'manuscripts');
}

/** The id is matched in full before it reaches a path, so a request can only name a folder made here. */
function storyDirectory(directories, id) {
    return path.join(manuscriptsDirectory(directories), assertManuscriptId(id));
}

/** The folder of one story, whether or not it exists. */
export const manuscriptDirectory = (directories, id) => storyDirectory(directories, id);

export const manuscriptFile = (directories, id) => path.join(storyDirectory(directories, id), STORY_FILE);

/** The ids of the stories that have a file with this name beside their own. */
export function manuscriptsHolding(directories, name) {
    const root = manuscriptsDirectory(directories);
    let names;
    try {
        names = fs.readdirSync(root);
    } catch (error) {
        if (error?.code === 'ENOENT') return [];
        throw error;
    }
    return names.filter(id => isManuscriptId(id) && fs.existsSync(path.join(root, id, name)));
}

export const manuscriptTitle = (directories, id) => cleanTitle(readDetails(existingDirectory(directories, id)).title);

export function manuscriptExists(directories, id) {
    return Boolean(fs.lstatSync(storyDirectory(directories, id), { throwIfNoEntry: false })?.isDirectory());
}

function existingDirectory(directories, id) {
    const folder = storyDirectory(directories, id);
    if (!manuscriptExists(directories, id)) fail(404, 'STORY_NOT_FOUND', 'That story could not be found.');
    return folder;
}

/** A folder an unfinished import has only prepared holds none of these files yet, so it is not a story. */
function hasStoryFiles(folder) {
    return [STORY_FILE, PREVIOUS_FILE, DETAILS_FILE].some(name => fs.existsSync(path.join(folder, name)));
}

export function manuscriptIsSaved(directories, id) {
    return manuscriptExists(directories, id) && hasStoryFiles(storyDirectory(directories, id));
}

function readText(filename) {
    try {
        return fs.readFileSync(filename, 'utf8');
    } catch (error) {
        if (error?.code === 'ENOENT') return null;
        throw error;
    }
}

export function cleanManuscriptTitle(value) {
    const title = typeof value === 'string' ? value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim() : '';
    return Array.from(title).slice(0, MANUSCRIPT_TITLE_LENGTH).join('').trim() || MANUSCRIPT_DEFAULT_TITLE;
}
const cleanTitle = cleanManuscriptTitle;

function validStory(chat, id) {
    if (!Array.isArray(chat) || !chat.length || !chat.every(isPlainObject)) return false;
    const [header, ...passages] = chat;
    return isPlainObject(header.chat_metadata) && isPlainObject(header.manuscript)
        && header.manuscript.id === id && REVISION_PATTERN.test(header.manuscript.revision)
        && passages.every(passage => typeof passage.mes === 'string');
}

function parseStory(text, id) {
    try {
        const chat = String(text ?? '').split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
        return validStory(chat, id) ? chat : null;
    } catch {
        return null;
    }
}

/** Throws unless these bytes are a whole saved story with this id, within the limits. */
export function assertStoryFile(id, bytes) {
    const chat = parseStory(new TextDecoder('utf-8', { fatal: true }).decode(bytes), id);
    if (!chat) fail(422, 'STORY_DAMAGED', 'This story file is damaged.');
    if (bytes.length > MANUSCRIPT_MAX_BYTES) fail(413, 'STORY_TOO_LARGE', 'This story is over the size limit.', { bytes: bytes.length, limit: MANUSCRIPT_MAX_BYTES });
    assertStoryCastFits(chat[0]);
}

function serialiseStory(chat) {
    const text = chat.map(line => JSON.stringify(line)).join('\n');
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > MANUSCRIPT_MAX_BYTES) fail(413, 'STORY_TOO_LARGE', 'This story is at its size limit. Export it, then carry on in a new story.', { bytes, limit: MANUSCRIPT_MAX_BYTES });
    return { text, bytes };
}

function countWords(chat) {
    return chat.slice(1).filter(passage => !passage.is_system)
        .reduce((total, passage) => total + (passage.mes.match(/\S*[\p{L}\p{N}]\S*/gu)?.length ?? 0), 0);
}

function readDetails(folder, chat = null) {
    let saved = null;
    try { saved = JSON.parse(readText(path.join(folder, DETAILS_FILE)) ?? 'null'); } catch { /* rebuilt from the story below */ }
    if (isPlainObject(saved) && typeof saved.title === 'string' && Number.isFinite(saved.updated)) return saved;
    const story = chat ?? parseStory(readText(path.join(folder, STORY_FILE)), path.basename(folder))
        ?? parseStory(readText(path.join(folder, PREVIOUS_FILE)), path.basename(folder));
    const updated = Math.round(fs.statSync(path.join(folder, STORY_FILE), { throwIfNoEntry: false })?.mtimeMs ?? fs.statSync(folder).mtimeMs);
    return {
        title: cleanTitle(story?.[0].manuscript.title),
        created: Number(story?.[0].create_date) || updated,
        updated,
        words: story ? countWords(story) : 0,
        passages: story ? story.length - 1 : 0,
    };
}

function writeDetails(folder, details) {
    writeFileAtomicSync(path.join(folder, DETAILS_FILE), JSON.stringify(details));
}

function summary(id, details) {
    return {
        id, title: cleanTitle(details.title), created: Number(details.created) || 0, updated: Number(details.updated) || 0,
        words: Number(details.words) || 0, passages: Number(details.passages) || 0,
    };
}

function openStory(id, details, chat, bytes) {
    return { ...summary(id, details), revision: chat[0].manuscript.revision, bytes, limit: MANUSCRIPT_MAX_BYTES, chat };
}

export function listManuscripts(directories) {
    const root = manuscriptsDirectory(directories);
    let entries;
    try {
        entries = fs.readdirSync(root, { withFileTypes: true });
    } catch (error) {
        if (error?.code === 'ENOENT') return [];
        throw error;
    }
    return entries.filter(entry => entry.isDirectory() && isManuscriptId(entry.name) && hasStoryFiles(path.join(root, entry.name)))
        .map(entry => summary(entry.name, readDetails(path.join(root, entry.name))))
        .sort((left, right) => right.updated - left.updated || left.id.localeCompare(right.id));
}

/** The first record of a story file, which holds everything but the passages. */
export function readManuscriptHeader(filename, id) {
    let file;
    try {
        file = fs.openSync(filename, 'r');
        const pieces = [];
        const piece = Buffer.alloc(64 * 1024);
        for (let size = fs.readSync(file, piece); size > 0; size = fs.readSync(file, piece)) {
            const end = piece.subarray(0, size).indexOf(10);
            pieces.push(Buffer.from(piece.subarray(0, end < 0 ? size : end)));
            if (end >= 0) break;
        }
        const header = JSON.parse(Buffer.concat(pieces).toString('utf8'));
        return isPlainObject(header) && isPlainObject(header.chat_metadata) && header.manuscript?.id === id ? header : null;
    } catch {
        return null;
    } finally {
        if (file !== undefined) fs.closeSync(file);
    }
}
const readHeader = readManuscriptHeader;

/** The people of every story that has any. A story that can't be read is left out, so it never hides the others. */
export function listManuscriptCasts(directories) {
    const root = manuscriptsDirectory(directories);
    return listManuscripts(directories).flatMap(({ id, title, updated }) => {
        const header = readHeader(path.join(root, id, STORY_FILE), id) ?? readHeader(path.join(root, id, PREVIOUS_FILE), id);
        const people = header?.chat_metadata.story_mode?.cast?.people;
        return Array.isArray(people) && people.length ? [{ id, title, updated, people }] : [];
    });
}

/** Every blank story with the place it branched from, or null for a story of its own. */
export function listManuscriptTimelines(directories) {
    const root = manuscriptsDirectory(directories);
    return listManuscripts(directories).map(story => {
        const header = readHeader(path.join(root, story.id, STORY_FILE), story.id) ?? readHeader(path.join(root, story.id, PREVIOUS_FILE), story.id);
        const timeline = header?.chat_metadata.story_mode?.timeline;
        return { ...story, timeline: isPlainObject(timeline) ? timeline : null };
    });
}

/** The lorebook each story links, for the stories that link one. */
export function listManuscriptLorebooks(directories) {
    const root = manuscriptsDirectory(directories);
    return listManuscripts(directories).flatMap(({ id, title }) => {
        const lorebook = readHeader(path.join(root, id, STORY_FILE), id)?.chat_metadata.world_info;
        return typeof lorebook === 'string' && lorebook ? [{ id, title, lorebook }] : [];
    });
}

/** Points a story at another lorebook, or at none (''), only while it still links `from`. Nothing else in it changes. */
export function linkManuscriptLorebook(directories, { id, from, to } = {}) {
    if (typeof from !== 'string' || typeof to !== 'string') {
        fail(400, 'STORY_STUDIO_INVALID_REQUEST', 'Name the lorebook this story links.');
    }
    const { chat, title, words, revision } = readManuscript(directories, id);
    const [header, ...passages] = chat;
    const current = header.chat_metadata.world_info ?? '';
    if (current !== from) return { id, title, lorebook: current, changed: false };
    const metadata = { ...header.chat_metadata };
    if (to) metadata.world_info = to;
    else delete metadata.world_info;
    const next = { ...header, chat_metadata: metadata, manuscript: { ...header.manuscript, revision: crypto.randomUUID() } };
    saveManuscript(directories, { id, chat: [next, ...passages], revision, words });
    return { id, title, lorebook: to, changed: true };
}

function writeNewStory(directories, title, source = null, prepare = null) {
    const root = manuscriptsDirectory(directories);
    fs.mkdirSync(root, { recursive: true });
    const id = `ms_${crypto.randomBytes(8).toString('hex')}`;
    const folder = path.join(root, id);
    const now = Date.now();
    const header = {
        chat_metadata: source ? structuredClone(source[0].chat_metadata) : { story_mode: { enabled: true } },
        user_name: 'unused',
        character_name: 'unused',
        create_date: now,
        manuscript: { id, title, revision: crypto.randomUUID() },
    };
    prepare?.(header.chat_metadata, id);
    const chat = [header, ...(source?.slice(1) ?? [])];
    const { text, bytes } = serialiseStory(chat);
    const details = { title, created: now, updated: now, words: countWords(chat), passages: chat.length - 1 };
    fs.mkdirSync(folder);
    try {
        writeFileAtomicSync(path.join(folder, STORY_FILE), text);
        writeDetails(folder, details);
    } catch (error) {
        fs.rmSync(folder, { recursive: true, force: true });
        throw error;
    }
    return openStory(id, details, chat, bytes);
}

export function createManuscript(directories, { title } = {}) {
    return writeNewStory(directories, cleanTitle(title));
}

export function readManuscript(directories, id) {
    const folder = existingDirectory(directories, id);
    const text = readText(path.join(folder, STORY_FILE));
    const chat = parseStory(text, id);
    if (chat) return openStory(id, readDetails(folder, chat), chat, Buffer.byteLength(text, 'utf8'));
    const previousText = readText(path.join(folder, PREVIOUS_FILE));
    const previous = parseStory(previousText, id);
    return fail(422, 'STORY_DAMAGED', previous
        ? 'The latest copy of this story is damaged. The copy saved just before it can still be read.'
        : 'This story file is damaged and has no earlier copy to read.',
    previous ? { previous: openStory(id, readDetails(folder, previous), previous, Buffer.byteLength(previousText, 'utf8')) } : {});
}

/**
 * Replaces the whole story. Everything here is synchronous, so two saves cannot interleave: the second one always
 * sees the revision the first one wrote.
 */
export function saveManuscript(directories, { id, chat, revision, allowShrink = false, words } = {}) {
    const folder = existingDirectory(directories, id);
    if (!validStory(chat, id) || typeof revision !== 'string' || chat[0].manuscript.revision === revision) {
        fail(400, 'STORY_STUDIO_INVALID_REQUEST', 'The story could not be read. Nothing was changed.');
    }
    const next = serialiseStory(chat);
    const filename = path.join(folder, STORY_FILE);
    const currentText = readText(filename);
    const current = parseStory(currentText, id);
    if (!current) fail(422, 'STORY_DAMAGED', 'The saved copy of this story is damaged, so nothing was written over it.');
    const saved = current[0].manuscript.revision;
    if (saved !== revision) {
        fail(409, 'STORY_CONFLICT', 'This story changed on another device. Reload it before you carry on.', { revision: saved });
    }
    if (chat.length < current.length && allowShrink !== true) {
        fail(409, 'STORY_WOULD_SHRINK', 'This save would remove passages, so it was refused.', { revision: saved });
    }
    assertStoryCastFits(chat[0], () => current[0]);
    const details = readDetails(folder, current);
    writeFileAtomicSync(path.join(folder, PREVIOUS_FILE), currentText);
    writeFileAtomicSync(filename, next.text);
    const updated = {
        ...details, updated: Date.now(), passages: chat.length - 1,
        words: Number.isSafeInteger(words) && words >= 0 && words <= MAX_WORDS ? words : countWords(chat),
    };
    try {
        writeDetails(folder, updated);
    } catch (error) {
        // The story itself is safe. The list details are rebuilt by the next save.
        console.warn('[Meownuscript] Could not update the story list details:', error?.code ?? error?.message);
    }
    return { ...summary(id, updated), revision: chat[0].manuscript.revision, bytes: next.bytes, limit: MANUSCRIPT_MAX_BYTES };
}

export function renameManuscript(directories, id, title) {
    const folder = existingDirectory(directories, id);
    if (typeof title !== 'string' || !title.trim()) fail(400, 'STORY_STUDIO_INVALID_REQUEST', 'A story needs a title.');
    const details = { ...readDetails(folder), title: cleanTitle(title) };
    writeDetails(folder, details);
    return summary(id, details);
}

/** A damaged story duplicates from its previous copy, which is how a writer carries on after losing the latest one. */
export function duplicateManuscript(directories, id, prepare = null) {
    const folder = existingDirectory(directories, id);
    const source = parseStory(readText(path.join(folder, STORY_FILE)), id) ?? parseStory(readText(path.join(folder, PREVIOUS_FILE)), id);
    if (!source) fail(422, 'STORY_DAMAGED', 'This story file is damaged and has no earlier copy to read.');
    const title = Array.from(readDetails(folder, source).title).slice(0, MANUSCRIPT_TITLE_LENGTH - 5).join('');
    const copy = { ...writeNewStory(directories, `${title} copy`, source, prepare) };
    delete copy.chat;
    return copy;
}

/** Adds a number when another story already has the title, so two stories never look the same in the list. */
function freeTitle(directories, wanted) {
    const taken = new Set(listManuscripts(directories).map(story => story.title.toLowerCase()));
    if (!taken.has(wanted.toLowerCase())) return wanted;
    for (let number = 2; ; number++) {
        const suffix = ` ${number}`;
        const title = Array.from(wanted).slice(0, MANUSCRIPT_TITLE_LENGTH - suffix.length).join('').trimEnd() + suffix;
        if (!taken.has(title.toLowerCase())) return title;
    }
}

/** Makes a new story out of passages and story data that came from a file. No story already here is touched. */
export function importManuscript(directories, { title, metadata, passages } = {}, prepare = null) {
    if (!isPlainObject(metadata) || !Array.isArray(passages)
        || !passages.every(passage => isPlainObject(passage) && typeof passage.mes === 'string')
        || (metadata.story_mode !== undefined && !isPlainObject(metadata.story_mode))) {
        fail(400, 'STORY_STUDIO_INVALID_REQUEST', 'The story could not be read. Nothing was changed.');
    }
    const header = { chat_metadata: { ...metadata, story_mode: { ...metadata.story_mode, enabled: true } } };
    // A lorebook link in a file names a book on somebody else's account.
    delete header.chat_metadata.world_info;
    assertStoryCastFits(header);
    const story = { ...writeNewStory(directories, freeTitle(directories, cleanTitle(title)), [header, ...passages], (saved, id) => {
        // The cast belongs to the new story, not to the one the file was made from.
        if (isPlainObject(saved.story_mode.cast)) saved.story_mode.cast = { ...saved.story_mode.cast, story: id };
        prepare?.(saved, id);
    }) };
    delete story.chat;
    return story;
}

/** The writing details a branch shares with its parent: headings and beats up to the passage it leaves from. */
function branchState(state, mesId, timeline) {
    const shared = isPlainObject(state) ? structuredClone(state) : {};
    const upTo = item => Number(item?.anchor) <= mesId;
    if (Array.isArray(shared.outline)) shared.outline = shared.outline.filter(upTo);
    if (Array.isArray(shared.beats)) {
        shared.beats = shared.beats.filter(upTo).map(beat => {
            if (!(beat.written > mesId)) return beat;
            delete beat.accepted;
            return { ...beat, status: 'pending', written: null };
        });
    }
    delete shared.optedOut;
    delete shared.counts;
    return { ...shared, enabled: true, timeline };
}

/**
 * Makes a new story from the passages up to and including `mesId`. Only the branch
 * records where it came from, so the story it leaves is never written to.
 */
export function branchManuscript(directories, id, { mesId, label = '' } = {}, prepare = null) {
    const folder = existingDirectory(directories, id);
    // The copy saved before this one can have other passage numbers, so it is no stand-in here.
    const source = parseStory(readText(path.join(folder, STORY_FILE)), id);
    if (!source) fail(422, 'STORY_DAMAGED', 'This story file is damaged, so nothing was branched.');
    if (!Number.isInteger(mesId) || mesId < 0 || mesId > source.length - 2 || typeof label !== 'string') {
        fail(400, 'STORY_STUDIO_INVALID_REQUEST', 'That passage is not in this story any more. Nothing was changed.');
    }
    const timeline = {
        id: `timeline_${crypto.randomUUID()}`, title: '', parentChatId: id, forkMesId: mesId,
        forkLabel: Array.from(label).slice(0, 80).join(''), createdAt: new Date().toISOString(),
    };
    const metadata = source[0].chat_metadata;
    const header = { chat_metadata: { ...metadata, story_mode: branchState(metadata.story_mode, mesId, timeline) } };
    const suffix = ' - branch';
    const title = Array.from(readDetails(folder, source).title.replace(/ - branch(?: \d+)?$/, '')).slice(0, MANUSCRIPT_TITLE_LENGTH - suffix.length).join('') + suffix;
    const branch = { ...writeNewStory(directories, freeTitle(directories, title), [header, ...source.slice(1, mesId + 2)], prepare) };
    delete branch.chat;
    return branch;
}

/** Keeps one recovery copy in the account's backups folder before anything is removed. */
export function deleteManuscript(directories, id, { keepBackup = true } = {}) {
    const folder = existingDirectory(directories, id);
    const text = keepBackup ? readText(path.join(folder, STORY_FILE)) ?? readText(path.join(folder, PREVIOUS_FILE)) ?? '' : '';
    const name = sanitize(readDetails(folder).title).replace(/[^a-z0-9]+/gi, '_').toLowerCase().slice(0, 80).replace(/^_+|_+$/g, '') || 'story';
    const backups = path.resolve(directories.backups || path.join(directories.root, 'backups'));
    const backup = `chat_meownuscript_${name}_${generateTimestamp()}_${id}.jsonl`;
    if (text) {
        fs.mkdirSync(backups, { recursive: true });
        writeFileAtomicSync(path.join(backups, backup), text);
    }
    fs.rmSync(folder, { recursive: true, force: true });
    return { id, backup: text ? backup : null };
}

/**
 * Updates a blank story header copied out of the Litterbox when its id, title or lorebook link changed on restore.
 * Keeps `timeline.parentChatId` intact so restored branches stay under their parent story.
 */
export function rewriteRestoredManuscriptHeader(header, { id, title, lorebook, replaceWorldInfo = false, resetTimelineId = false, timelineId = null }) {
    const isObj = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    const next = structuredClone(header);
    next.manuscript = { ...(isObj(next.manuscript) ? next.manuscript : {}), id, title };
    if (replaceWorldInfo) {
        if (!isObj(next.chat_metadata)) next.chat_metadata = {};
        if (lorebook) next.chat_metadata.world_info = lorebook;
        else delete next.chat_metadata.world_info;
    }
    if (resetTimelineId) {
        if (isObj(next.chat_metadata?.story_mode?.cast)) {
            next.chat_metadata.story_mode.cast.story = id;
        }
        if (isObj(next.chat_metadata?.story_mode?.timeline)) {
            next.chat_metadata.story_mode.timeline.id = timelineId || `timeline_${crypto.randomUUID()}`;
        }
    }
    return next;
}

/** Reads one story for account search: its title and the prose, without the working data. */
export function manuscriptSearchText(text, id) {
    const chat = parseStory(text, id);
    return chat && chat.slice(1).map(passage => passage.mes).join('\n');
}
