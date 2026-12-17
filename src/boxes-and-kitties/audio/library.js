import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import {
    AUDIO_LIBRARY_ID,
    applyAssignmentsPatch,
    normaliseAssignments,
    resolveAssignments,
} from '../../../public/scripts/boxes-and-kitties/shared/audio-assign.js';
import { clone } from '../rules/canonical.js';
import { readJson, writeFileAtomic, writeJsonAtomic } from '../store/files.js';
import { withLock } from '../store/lock.js';
import { StoreError, assertInside, audioLibraryDir, newId } from '../store/paths.js';
import { AUDIO_FORMATS, AUDIO_LIMITS, assertAudioKind, checkAudioBody, cleanAudioName } from './validate.js';

// The account audio Library: uploaded and AI-made sounds kept outside any
// campaign. Campaigns and account slots refer to entries by id only.
export const AUDIO_LIBRARY_SCHEMA = 'bk-audio-library/1';
export const AUDIO_ASSIGNMENTS_SCHEMA = 'bk-audio-assignments/1';
export const AUDIO_SOURCES = Object.freeze(['upload', 'ai']);
const EXTENSIONS = new Set(Object.values(AUDIO_FORMATS).map(format => format.ext));
const MIMES = new Map(Object.values(AUDIO_FORMATS).map(format => [format.ext, format.mime]));

export const audioLibraryLockKey = root => `bk-audio-library:${root}`;
const indexPath = root => assertInside(audioLibraryDir(root), path.join(audioLibraryDir(root), 'index.json'));
const assignmentsPath = root => assertInside(audioLibraryDir(root), path.join(audioLibraryDir(root), 'assignments.json'));

export function assertAudioId(id) {
    if (!AUDIO_LIBRARY_ID.test(String(id))) {
        throw new StoreError(404, 'not_found', 'That sound is not in your Library.');
    }
    return id;
}

function objectPath(root, id, ext) {
    assertAudioId(id);
    if (!EXTENSIONS.has(ext)) throw new StoreError(404, 'not_found', 'That sound is not in your Library.');
    const dir = path.join(audioLibraryDir(root), 'objects');
    return assertInside(dir, path.join(dir, `${id}.${ext}`));
}

function cleanEntry(id, raw) {
    if (!AUDIO_LIBRARY_ID.test(id) || !raw || typeof raw !== 'object') return null;
    if (!['music', 'sfx'].includes(raw.kind) || !EXTENSIONS.has(raw.ext)) return null;
    const entry = {
        id,
        kind: raw.kind,
        name: cleanAudioName(raw.name),
        mime: MIMES.get(raw.ext),
        ext: raw.ext,
        bytes: Number.isSafeInteger(raw.bytes) && raw.bytes > 0 ? raw.bytes : 0,
        sha256: typeof raw.sha256 === 'string' && /^[a-f0-9]{64}$/.test(raw.sha256) ? raw.sha256 : '',
        source: AUDIO_SOURCES.includes(raw.source) ? raw.source : 'upload',
        added: typeof raw.added === 'string' ? raw.added : '',
    };
    if (Number.isFinite(raw.durationMs) && raw.durationMs > 0) entry.durationMs = Math.round(raw.durationMs);
    if (raw.loop === true) entry.loop = true;
    if (entry.source === 'ai') {
        if (typeof raw.provider === 'string') entry.provider = raw.provider.slice(0, 40);
        if (typeof raw.description === 'string') entry.description = raw.description.slice(0, 600);
    }
    if (typeof raw.licenceNote === 'string' && raw.licenceNote) entry.licenceNote = raw.licenceNote.slice(0, 200);
    return entry;
}

export function readAudioLibrary(root) {
    const data = readJson(indexPath(root), AUDIO_LIBRARY_SCHEMA, { optional: true });
    const items = {};
    for (const [id, raw] of Object.entries(data?.items ?? {})) {
        const entry = cleanEntry(id, raw);
        if (entry) items[id] = entry;
    }
    return { schema: AUDIO_LIBRARY_SCHEMA, items };
}

function writeAudioLibrary(root, library) {
    writeJsonAtomic(indexPath(root), { schema: AUDIO_LIBRARY_SCHEMA, items: library.items });
}

export function audioLibraryUrl(id) {
    return `/api/boxes-and-kitties/audio/library/${id}`;
}

function publicEntry(entry) {
    const out = clone(entry);
    delete out.sha256;
    out.url = audioLibraryUrl(entry.id);
    return out;
}

export function audioLibraryUsage(library) {
    const items = Object.values(library.items);
    return {
        files: items.length,
        bytes: items.reduce((sum, item) => sum + item.bytes, 0),
        maxFiles: AUDIO_LIMITS.files,
        maxBytes: AUDIO_LIMITS.totalBytes,
    };
}

export function listAudioLibrary(root) {
    const library = readAudioLibrary(root);
    const items = Object.values(library.items)
        .sort((a, b) => String(b.added).localeCompare(String(a.added)) || a.id.localeCompare(b.id))
        .map(publicEntry);
    return { items, usage: audioLibraryUsage(library) };
}

/** Store checked audio bytes as a new Library entry. */
export async function addAudioToLibrary(root, body, {
    kind,
    name,
    contentType = '',
    source = 'upload',
    provider = '',
    description = '',
    loop = false,
    durationMs = 0,
    now = new Date(),
} = {}) {
    assertAudioKind(kind);
    const checked = checkAudioBody(body, { kind, contentType });
    return withLock(audioLibraryLockKey(root), async () => {
        const library = readAudioLibrary(root);
        const usage = audioLibraryUsage(library);
        if (usage.files >= AUDIO_LIMITS.files) {
            throw new StoreError(413, 'audio_quota_files', 'Your audio Library is full (400 sounds). Delete one to make room.');
        }
        if (usage.bytes + checked.bytes.length > AUDIO_LIMITS.totalBytes) {
            throw new StoreError(413, 'audio_quota_bytes', 'Your audio Library is full (500 MB). Delete a sound to make room.');
        }
        let id;
        do {
            id = `aud-${newId().slice(0, 12)}`;
        } while (library.items[id]);
        const file = objectPath(root, id, checked.ext);
        writeFileAtomic(file, checked.bytes);
        const entry = cleanEntry(id, {
            kind,
            name: cleanAudioName(name, kind === 'music' ? 'Untitled music' : 'Untitled sound'),
            ext: checked.ext,
            bytes: checked.bytes.length,
            sha256: createHash('sha256').update(checked.bytes).digest('hex'),
            source,
            provider,
            description,
            loop,
            durationMs,
            added: now.toISOString(),
        });
        library.items[id] = entry;
        try {
            writeAudioLibrary(root, library);
        } catch (error) {
            fs.rmSync(file, { force: true });
            throw error;
        }
        return publicEntry(entry);
    });
}

export async function renameAudio(root, id, name) {
    assertAudioId(id);
    return withLock(audioLibraryLockKey(root), async () => {
        const library = readAudioLibrary(root);
        const entry = library.items[id];
        if (!entry) throw new StoreError(404, 'not_found', 'That sound is not in your Library.');
        entry.name = cleanAudioName(name, entry.name);
        writeAudioLibrary(root, library);
        return publicEntry(entry);
    });
}

/** Delete a Library sound. Slots that point at it fall back to the default on their own. */
export async function removeAudio(root, id) {
    assertAudioId(id);
    return withLock(audioLibraryLockKey(root), async () => {
        const library = readAudioLibrary(root);
        const entry = library.items[id];
        if (!entry) throw new StoreError(404, 'not_found', 'That sound is not in your Library.');
        delete library.items[id];
        writeAudioLibrary(root, library);
        fs.rmSync(objectPath(root, id, entry.ext), { force: true });
        return { removed: id, usage: audioLibraryUsage(library) };
    });
}

/** File path and type of a Library sound, for streaming. */
export function audioFileFor(root, id) {
    assertAudioId(id);
    const entry = readAudioLibrary(root).items[id];
    if (!entry) throw new StoreError(404, 'not_found', 'That sound is not in your Library.');
    const file = objectPath(root, id, entry.ext);
    if (!fs.existsSync(file)) throw new StoreError(404, 'not_found', 'That sound is not in your Library.');
    return { file, mime: entry.mime, entry };
}

export function readAccountAssignments(root) {
    const data = readJson(assignmentsPath(root), AUDIO_ASSIGNMENTS_SCHEMA, { optional: true });
    const slots = normaliseAssignments(data);
    return { revision: Number.isSafeInteger(data?.revision) ? data.revision : 0, ...slots };
}

/** Revision-guarded account slot change. Returns { conflict } on a stale revision. */
export async function updateAccountAssignments(root, revision, patch) {
    return withLock(audioLibraryLockKey(root), async () => {
        const current = readAccountAssignments(root);
        if (revision !== current.revision) return { conflict: true, assignments: current };
        const library = readAudioLibrary(root);
        checkPatchTargets(library, patch);
        const next = { revision: current.revision + 1, ...applyAssignmentsPatch(current, patch) };
        writeJsonAtomic(assignmentsPath(root), { schema: AUDIO_ASSIGNMENTS_SCHEMA, ...next });
        return { conflict: false, assignments: next };
    });
}

/** Library ids named by a patch must exist and match the slot kind. */
export function checkPatchTargets(library, patch) {
    for (const group of ['music', 'sfx']) {
        for (const slot of Object.values(patch?.[group] ?? {})) {
            if (slot?.type !== 'library') continue;
            const entry = library.items[slot.id];
            if (!entry) throw new StoreError(404, 'not_found', 'That sound is not in your Library.');
            if (entry.kind !== group) {
                throw new StoreError(400, 'wrong_kind', group === 'music'
                    ? 'Choose a music file for a music slot.'
                    : 'Choose a sound effect for an effect slot.');
            }
        }
    }
}

/** Account and campaign slots merged, with missing Library sounds dropped and urls filled in. */
export function resolvedAssignments(root, campaignSlots = null) {
    const library = readAudioLibrary(root);
    const account = readAccountAssignments(root);
    const has = id => Boolean(library.items[id]);
    const merged = resolveAssignments(account, campaignSlots, has);
    for (const group of ['music', 'sfx']) {
        for (const slot of Object.values(merged[group])) {
            if (slot.type !== 'library') continue;
            const entry = library.items[slot.id];
            slot.url = audioLibraryUrl(slot.id);
            slot.name = entry.name;
            slot.mime = entry.mime;
            slot.source = entry.source;
        }
    }
    return merged;
}
