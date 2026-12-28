import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { clone } from '../rules/canonical.js';
import { loadCampaign } from '../store/campaign-store.js';
import { exists, readJson, writeFileAtomic, writeJsonAtomic } from '../store/files.js';
import { withLock } from '../store/lock.js';
import { StoreError, assertInside, campaignAsset, libraryDir, newId } from '../store/paths.js';
import {
    WORKSHOP_FACES,
    assignCampaignAssetSlots,
    deleteCampaignAsset,
    normaliseLook,
    readAssetManifest,
    resolveCampaignOrArchiveDir,
    saveCampaignAsset,
} from './store.js';
import { faceKey, markWritten, writtenSince } from './revisions.js';

// The account Library keeps reusable sprite sets (one per person and outfit)
// outside any campaign, so deleting a campaign never deletes Library art.
export const LIBRARY_SCHEMA = 'bk-library/1';
export const LIBRARY_KINDS = Object.freeze(['persona', 'gm', 'character', 'foe']);
const LIBRARY_ASSET = /^lib-[a-z2-7]{12}$/;
const FACE_SET = new Set(WORKSHOP_FACES);

const lockKey = root => `bk-library:${root}`;
const indexPath = root => assertInside(libraryDir(root), path.join(libraryDir(root), 'index.json'));

function objectPath(root, assetId) {
    if (!LIBRARY_ASSET.test(String(assetId))) {
        throw new StoreError(404, 'not_found', 'That Library picture does not exist.');
    }
    return assertInside(libraryDir(root), path.join(libraryDir(root), 'objects', `${assetId}.webp`));
}
export { objectPath as libraryObjectPath };

export function libraryKey(kind, owner, outfit = '') {
    if (!LIBRARY_KINDS.includes(kind) || typeof owner !== 'string' || !owner) {
        throw new StoreError(400, 'bad_target', 'That Workshop person is not valid.');
    }
    const digest = createHash('sha256').update(`${kind}|${owner}|${outfit || ''}`).digest('hex').slice(0, 16);
    return `${kind}-${digest}`;
}

/**
 * Outfit of a Persona sprite set owned by one Scenario Note. Derived from the
 * Persona and note ids with length prefixes, never from the note's label.
 */
export function personaNoteOutfit(personaId, noteId) {
    const persona = String(personaId || '');
    const note = String(noteId || '');
    if (!persona || !note) throw new StoreError(400, 'bad_target', 'That Scenario Note is not valid.');
    const digest = createHash('sha256').update(`bk-note/1|${persona.length}:${persona}|${note.length}:${note}`).digest('hex').slice(0, 32);
    return `note-${digest}`;
}

/** Library key of a target, with its Scenario Note outfit when it has one. */
export function targetLibraryKey(target) {
    const noteId = target?.kind === 'persona' && target?.noteId ? target.noteId : '';
    return libraryKey(target?.kind, target?.owner, noteId ? personaNoteOutfit(target.owner, noteId) : '');
}

/**
 * Persona faces used on stage: each expression comes from the chosen note's set,
 * else from the Default set, so a partial note set never leaves a blank face.
 * Two note sets are never mixed.
 */
export function mergePersonaSets(defaultSet, noteSet) {
    const faces = {};
    const sources = {};
    for (const face of WORKSHOP_FACES) {
        const own = noteSet?.faces?.[face];
        const base = defaultSet?.faces?.[face];
        if (own?.assetId) {
            faces[face] = own;
            sources[face] = 'note';
        } else if (base?.assetId) {
            faces[face] = base;
            sources[face] = 'default';
        }
    }
    return { set: { name: noteSet?.name || defaultSet?.name || '', faces }, sources };
}

/**
 * Resolves which Persona sprite set a campaign uses. `notes` are the selected
 * Scenario Notes in source order; Auto picks the first one with its own set.
 */
export function resolvePersonaSprites(sets, personaId, notes = [], choice = { mode: 'auto' }) {
    const defaultKey = libraryKey('persona', personaId);
    const noteSet = id => sets?.[libraryKey('persona', personaId, personaNoteOutfit(personaId, id))] ?? null;
    const filled = set => Object.values(set?.faces ?? {}).some(ref => ref?.assetId);
    const mode = ['auto', 'default', 'note'].includes(choice?.mode) ? choice.mode : 'auto';
    let note = null;
    if (mode === 'note') note = notes.find(item => item?.id === choice.noteId) ?? null;
    if (mode === 'auto') note = notes.find(item => item?.id && filled(noteSet(item.id))) ?? null;
    const picked = note ? noteSet(note.id) : null;
    const merged = mergePersonaSets(sets?.[defaultKey] ?? null, picked);
    return {
        mode,
        noteId: note?.id || '',
        label: note ? String(note.name || 'Scenario Note').slice(0, 80) : 'Default',
        setKey: note ? libraryKey('persona', personaId, personaNoteOutfit(personaId, note.id)) : defaultKey,
        set: merged.set,
        sources: merged.sources,
    };
}

export function libraryAssetUrl(assetId) {
    return `api/boxes-and-kitties/library/assets/${assetId}`;
}

export function readLibrary(root) {
    const data = readJson(indexPath(root), LIBRARY_SCHEMA, { optional: true });
    const sets = data && typeof data.sets === 'object' && data.sets ? clone(data.sets) : {};
    return { schema: LIBRARY_SCHEMA, sets };
}

function writeLibrary(root, library) {
    writeJsonAtomic(indexPath(root), { schema: LIBRARY_SCHEMA, sets: library.sets });
}

/** Public faces of one set: expression -> url. */
export function libraryFaces(set) {
    const out = {};
    for (const [face, ref] of Object.entries(set?.faces ?? {})) {
        if (FACE_SET.has(face) && ref?.assetId) out[face] = libraryAssetUrl(ref.assetId);
    }
    return out;
}

export function findLibrarySet(root, kind, owner, outfit = '') {
    const key = libraryKey(kind, owner, outfit);
    return { key, set: readLibrary(root).sets[key] ?? null };
}

function removeObject(root, assetId) {
    try {
        fs.rmSync(objectPath(root, assetId), { force: true });
    } catch { /* already gone */ }
}

/**
 * Writes several faces of one set with a single index update. A face written
 * after `since` (a revision tick) is newer work and is left alone.
 */
export async function putLibraryFaces(root, { kind, owner, outfit = '', name = '', variant = null, faces = [], source = 'qig', since, looks = null } = {}) {
    for (const item of faces) {
        if (!FACE_SET.has(item.face)) throw new StoreError(400, 'bad_slot', 'That expression is not valid.');
        if (!item.bytes?.length) throw new StoreError(400, 'bad_image', 'That picture is empty.');
    }
    const key = libraryKey(kind, owner, outfit);
    return withLock(lockKey(root), async () => {
        const library = readLibrary(root);
        const set = library.sets[key] ?? { kind, owner, outfit: outfit || '', name: '', faces: {} };
        const result = { key, saved: [], unchanged: [], superseded: [] };
        const staged = [];
        const replaced = [];
        try {
            for (const item of faces) {
                if (writtenSince(faceKey(root, key, item.face), since)) {
                    result.superseded.push(item.face);
                    continue;
                }
                const sha = String(item.sha256 || createHash('sha256').update(item.bytes).digest('hex'));
                const current = set.faces[item.face];
                if (current?.sha256 === sha && exists(objectPath(root, current.assetId))) {
                    result.unchanged.push({ face: item.face, assetId: current.assetId });
                    continue;
                }
                const assetId = `lib-${newId().slice(0, 12)}`;
                writeFileAtomic(objectPath(root, assetId), item.bytes);
                staged.push(assetId);
                if (current?.assetId) replaced.push(current.assetId);
                const createdAt = new Date().toISOString();
                set.faces[item.face] = {
                    assetId,
                    width: Number(item.width) || 0,
                    height: Number(item.height) || 0,
                    sha256: sha,
                    source: source === 'upload' ? 'upload' : 'qig',
                    createdAt,
                };
                set.updatedAt = createdAt;
                result.saved.push({ face: item.face, assetId });
            }
            if (staged.length) {
                set.name = String(name || set.name || '').slice(0, 80);
                if (variant?.noteId) set.variant = { kind: 'note', noteId: String(variant.noteId).slice(0, 120), label: String(variant.label || set.variant?.label || '').slice(0, 80) };
                if (looks?.length) set.looks = looks.slice(0, 1).map(normaliseLook);
                library.sets[key] = set;
                writeLibrary(root, library);
            }
        } catch (error) {
            for (const assetId of staged) removeObject(root, assetId);
            throw error;
        }
        for (const assetId of replaced) removeObject(root, assetId);
        for (const { face } of [...result.saved, ...result.unchanged]) markWritten(faceKey(root, key, face));
        return result;
    });
}

export async function putLibraryFace(root, { face, bytes, width = 0, height = 0, sha256 = '', since, ...target }) {
    const result = await putLibraryFaces(root, { ...target, since, faces: [{ face, bytes, width, height, sha256 }] });
    const written = result.saved[0] || result.unchanged[0];
    if (!written) return { key: result.key, face, superseded: true };
    return { key: result.key, face, url: libraryAssetUrl(written.assetId), assetId: written.assetId };
}

export async function clearLibraryFace(root, kind, owner, outfit, face) {
    const key = libraryKey(kind, owner, outfit);
    return withLock(lockKey(root), async () => {
        markWritten(faceKey(root, key, face));
        const library = readLibrary(root);
        const set = library.sets[key];
        const ref = set?.faces?.[face];
        if (!ref) return { key, cleared: false };
        delete set.faces[face];
        if (!Object.keys(set.faces).length) delete library.sets[key];
        writeLibrary(root, library);
        removeObject(root, ref.assetId);
        return { key, cleared: true };
    });
}

export function readLibraryObject(root, assetId) {
    const file = objectPath(root, assetId);
    if (!exists(file)) throw new StoreError(404, 'not_found', 'That Library picture does not exist.');
    return { mime: 'image/webp', bytes: fs.readFileSync(file) };
}

/** Campaign slot that holds one face of a sprite base (`pc`, `gm`, `cast:<id>`...). */
export function faceSlot(base, face) {
    if (base === 'pc' || base === 'gm') return `${base}:${face}`;
    return face === 'neutral' ? base : `${base}:${face}`;
}

/**
 * Copies a Library set into a campaign so the campaign keeps its own copy.
 * Faces the campaign already holds are kept unless `overwrite` is set (Use this set),
 * and a face already holding the same picture is unchanged. All pictures are
 * read first and assigned in one batch; `strict` refuses a set with missing
 * pictures. Callers hold the campaign lock and read `set` in the same tick.
 */
export function copyLibrarySetToCampaign(root, campaignId, set, base, { overwrite = false, strict = false, clear = [] } = {}) {
    const result = { copied: 0, unchanged: 0, unavailable: [], cleared: 0 };
    if (!set?.faces) return result;
    const assigned = loadCampaign(root, campaignId).state?.assets ?? {};
    const picks = [];
    for (const face of WORKSHOP_FACES) {
        const ref = set.faces[face];
        if (!ref?.assetId) continue;
        const slot = faceSlot(base, face);
        const current = assigned[slot];
        if (current?.assetId && (!overwrite || (ref.sha256 && current.sha256 === ref.sha256))) {
            result.unchanged += 1;
            continue;
        }
        let bytes = null;
        try {
            bytes = fs.readFileSync(objectPath(root, ref.assetId));
        } catch { /* reported as unavailable */ }
        if (bytes?.length) picks.push({ face, slot, ref, bytes });
        else result.unavailable.push(face);
    }
    if (strict && result.unavailable.length) {
        throw new StoreError(409, 'library_incomplete', `Some Library pictures for this person are missing (${result.unavailable.join(', ')}). Redraw, upload or clear them in the Library first.`);
    }
    const staged = [];
    try {
        for (const { face, slot, ref, bytes } of picks) {
            staged.push({ slot, asset: saveCampaignAsset(root, campaignId, {
                prefix: 'lib',
                kind: 'sprite',
                source: 'library',
                bytes,
                width: ref.width,
                height: ref.height,
                sha256: ref.sha256,
                label: `${set.name || 'Library'} (${face})`,
                cutout: true,
                focalX: 50,
                focalY: 20,
            }) });
        }
        // Faces a previous set copied in but this set lacks are emptied in the same batch.
        const empty = clear.filter(face => FACE_SET.has(face) && !set.faces[face]?.assetId && assigned[faceSlot(base, face)]?.assetId)
            .map(face => ({ slot: faceSlot(base, face), assetId: null }));
        result.cleared = empty.length;
        const batch = [...staged.map(({ slot, asset }) => ({ slot, assetId: asset.id, focalX: 50, focalY: 20 })), ...empty];
        if (batch.length) assignCampaignAssetSlots(root, campaignId, batch);
    } catch (error) {
        for (const { asset } of staged) {
            try {
                deleteCampaignAsset(root, campaignId, asset.id);
            } catch { /* best-effort cleanup of staged copies */ }
        }
        throw error;
    }
    result.copied = staged.length;
    return result;
}

/**
 * Copies a single face from a Library set into its campaign slot, without
 * overwriting unrelated faces. Caller holds the campaign lock.
 */
export function copyLibraryFaceToCampaign(root, campaignId, set, face, base) {
    if (!set?.faces || !FACE_SET.has(face)) return null;
    const ref = set.faces[face];
    if (!ref?.assetId) return null;
    let bytes = null;
    try {
        bytes = fs.readFileSync(objectPath(root, ref.assetId));
    } catch {
        return null;
    }
    if (!bytes?.length) return null;
    const slot = faceSlot(base, face);
    const asset = saveCampaignAsset(root, campaignId, {
        prefix: 'lib',
        kind: 'sprite',
        source: 'library',
        bytes,
        width: ref.width,
        height: ref.height,
        sha256: ref.sha256,
        label: `${set.name || 'Library'} (${face})`,
        cutout: true,
        focalX: 50,
        focalY: 20,
    });
    assignCampaignAssetSlots(root, campaignId, [{ slot, assetId: asset.id, focalX: 50, focalY: 20 }]);
    return { slot, assetId: asset.id, face };
}

/** Reads a campaign's own faces of one sprite base, for Save to Library. */
export function readCampaignFaces(root, campaignId, base) {
    const { dir } = resolveCampaignOrArchiveDir(root, campaignId);
    const assigned = loadCampaign(root, campaignId).state?.assets ?? {};
    const manifest = readAssetManifest(dir);
    const faces = [];
    const unavailable = [];
    for (const face of WORKSHOP_FACES) {
        const ref = assigned[faceSlot(base, face)];
        if (!ref?.assetId) continue;
        const entry = manifest.items[ref.assetId];
        try {
            const bytes = fs.readFileSync(campaignAsset(dir, entry.file || `${ref.assetId}.webp`));
            faces.push({ face, bytes, width: entry.width, height: entry.height, sha256: entry.sha256 });
        } catch {
            unavailable.push(face);
        }
    }
    return { faces, unavailable };
}
