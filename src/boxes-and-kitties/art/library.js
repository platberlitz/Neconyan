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
    assignCampaignAssetSlot,
    readAssetManifest,
    resolveCampaignOrArchiveDir,
    saveCampaignAsset,
} from './store.js';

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

export function libraryKey(kind, owner, outfit = '') {
    if (!LIBRARY_KINDS.includes(kind) || typeof owner !== 'string' || !owner) {
        throw new StoreError(400, 'bad_target', 'That Workshop person is not valid.');
    }
    const digest = createHash('sha256').update(`${kind}|${owner}|${outfit || ''}`).digest('hex').slice(0, 16);
    return `${kind}-${digest}`;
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

export async function putLibraryFace(root, { kind, owner, outfit = '', name = '', face, bytes, width = 0, height = 0, sha256 = '', source = 'qig' }) {
    if (!FACE_SET.has(face)) throw new StoreError(400, 'bad_slot', 'That expression is not valid.');
    if (!bytes?.length) throw new StoreError(400, 'bad_image', 'That picture is empty.');
    const key = libraryKey(kind, owner, outfit);
    return withLock(lockKey(root), async () => {
        const library = readLibrary(root);
        const set = library.sets[key] ?? { kind, owner, outfit: outfit || '', name: '', faces: {} };
        const assetId = `lib-${newId().slice(0, 12)}`;
        writeFileAtomic(objectPath(root, assetId), bytes);
        const previous = set.faces[face]?.assetId;
        const createdAt = new Date().toISOString();
        set.name = String(name || set.name || '').slice(0, 80);
        set.faces[face] = {
            assetId,
            width: Number(width) || 0,
            height: Number(height) || 0,
            sha256: String(sha256 || createHash('sha256').update(bytes).digest('hex')),
            source: source === 'upload' ? 'upload' : 'qig',
            createdAt,
        };
        set.updatedAt = createdAt;
        library.sets[key] = set;
        writeLibrary(root, library);
        if (previous && previous !== assetId) removeObject(root, previous);
        return { key, face, url: libraryAssetUrl(assetId), assetId };
    });
}

export async function clearLibraryFace(root, kind, owner, outfit, face) {
    const key = libraryKey(kind, owner, outfit);
    return withLock(lockKey(root), async () => {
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
 * Faces the campaign already holds are kept unless `overwrite` is set (Use this set).
 * Callers hold the campaign lock.
 */
export function copyLibrarySetToCampaign(root, campaignId, set, base, { overwrite = false } = {}) {
    if (!set?.faces) return { copied: 0 };
    const assigned = loadCampaign(root, campaignId).state?.assets ?? {};
    let copied = 0;
    for (const face of WORKSHOP_FACES) {
        const ref = set.faces[face];
        if (!ref?.assetId) continue;
        const slot = faceSlot(base, face);
        if (!overwrite && assigned[slot]?.assetId) continue;
        let bytes;
        try {
            bytes = fs.readFileSync(objectPath(root, ref.assetId));
        } catch {
            continue;
        }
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
        assignCampaignAssetSlot(root, campaignId, { slot, assetId: asset.id, focalX: 50, focalY: 20 });
        copied += 1;
    }
    return { copied };
}

/** Reads a campaign's own faces of one sprite base, for Save to Library. */
export function readCampaignFaces(root, campaignId, base) {
    const { dir } = resolveCampaignOrArchiveDir(root, campaignId);
    const assigned = loadCampaign(root, campaignId).state?.assets ?? {};
    const manifest = readAssetManifest(dir);
    const faces = [];
    for (const face of WORKSHOP_FACES) {
        const ref = assigned[faceSlot(base, face)];
        const entry = ref?.assetId ? manifest.items[ref.assetId] : null;
        if (!entry) continue;
        try {
            const bytes = fs.readFileSync(campaignAsset(dir, entry.file || `${ref.assetId}.webp`));
            faces.push({ face, bytes, width: entry.width, height: entry.height, sha256: entry.sha256 });
        } catch { /* skip a missing file */ }
    }
    return faces;
}
