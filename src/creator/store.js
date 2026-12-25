import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { roleplayLease, roleplayError, createRoleplayDirectory } from '../roleplay-store.js';
import { readAuthoringFileLocked, writeAuthoringFileLocked } from '../authoring-store.js';
import { normalizeCreatorDraft, validateCreatorDraft } from '../../public/scripts/creator/model.js';
import { CREATOR_PACK_THRESHOLD, compactCreatorDraft, isPackedCreatorDraft, readPackedCreatorValue, unpackCreatorDraft } from '../../public/scripts/creator/draft-pack.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

const LIMIT = 24 * 1024 * 1024;
const MAX_DRAFTS = 40;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
// Saved drafts keep repeated lorebooks once; callers that send the draft on reuse that compact form.
const storedDrafts = new WeakMap();
const storedSizes = new WeakMap();
// Only the conflict check reads a save's id, so it stays off the items sent to the browser.
const saveIds = new WeakMap();

function filename(lease) {
    return path.join(roleplayLease(lease).scope.directories.root, 'creator', 'drafts.json');
}

function read(lease) {
    const file = readAuthoringFileLocked(lease, filename(lease), LIMIT);
    if (!file) return;
    const data = JSON.parse(file.bytes.toString('utf8'));
    if (data.schema === 2) return;
    if (data.schema !== 1 || !data.drafts || Array.isArray(data.drafts)) throw roleplayError('CREATOR_SCHEMA', 'The Creator store needs a newer version of Neconyan.', 409);
    // Each copy is durable before retiring the legacy aggregate. Retrying a partial
    // migration never replaces an already migrated draft or deletion tombstone.
    for (const item of Object.values(data.drafts)) {
        const target = draftPath(lease, requireId(item.draft.id));
        if (!readAuthoringFileLocked(lease, target, LIMIT)) writeAuthoringFileLocked(lease, target, JSON.stringify(item), { limit: LIMIT });
    }
    writeAuthoringFileLocked(lease, filename(lease), JSON.stringify({ schema: 2 }));
}

function draftPath(lease, id) {
    return path.join(roleplayLease(lease).scope.directories.root, 'creator', 'drafts', `${requireId(id)}.json`);
}

function readStored(lease, id) {
    const file = readAuthoringFileLocked(lease, draftPath(lease, id), LIMIT);
    if (!file) return null;
    const item = JSON.parse(file.bytes.toString('utf8'));
    if (item.deleted) return null;
    storedSizes.set(item, file.bytes.length);
    return item;
}

function openDraft(value, status) {
    try {
        const unpacked = unpackCreatorDraft(value);
        const draft = normalizeCreatorDraft(unpacked);
        return { draft, changed: draft !== unpacked };
    } catch (error) {
        throw roleplayError('CREATOR_DOCUMENT', error.message || 'This Catelier draft is damaged.', status);
    }
}

function write(lease, item, stored) {
    const bytes = JSON.stringify({ ...item, draft: stored, saveId: saveIds.get(item) });
    if (Buffer.byteLength(bytes) > LIMIT) throw roleplayError('CREATOR_DRAFT_SIZE', formatLocaleSlots(uiText('The draft “${0}” is too large. Remove portraits or shorten its lorebooks, then save again. Other drafts are unaffected.'), item.draft.card.data.name || item.draft.id), 413);
    writeAuthoringFileLocked(lease, draftPath(lease, item.draft.id), bytes, { limit: LIMIT });
    storedDrafts.set(item, stored);
}

function readItem(lease, id, { migrate = true } = {}) {
    const stored = readStored(lease, id);
    if (!stored) return null;
    const { draft, changed: normalized } = openDraft(stored.draft, 422);
    const item = { draft, revision: stored.revision, updatedAt: stored.updatedAt };
    if (validSaveId(stored.saveId)) saveIds.set(item, stored.saveId);
    // Huge drafts saved before compaction repeat every lorebook and undo snapshot. Rewrite them once,
    // keeping the stored revision so open tabs and devices can still save without a conflict.
    const huge = !isPackedCreatorDraft(stored.draft) && storedSizes.get(stored) > CREATOR_PACK_THRESHOLD;
    if (!normalized && !huge) storedDrafts.set(item, stored.draft);
    if (migrate && (normalized || huge)) {
        const compact = compactCreatorDraft(draft);
        // A draft that packs poorly, such as one made large by portraits, stays as it is.
        if (normalized || isPackedCreatorDraft(compact)) {
            try { write(lease, item, compact); } catch { /* Opening still works; the next save compacts it. */ }
        } else storedDrafts.set(item, stored.draft);
    }
    return item;
}

function requireId(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id)) throw roleplayError('CREATOR_ID', 'Choose a valid Creator draft.', 400);
    return id;
}

function validSaveId(id) {
    return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
}

/** The saved item with its draft as stored (packed only when very large), for responses that carry the whole draft. */
export function packedCreatorItem(item) {
    let stored = storedDrafts.get(item);
    if (!stored) {
        stored = compactCreatorDraft(item.draft);
        storedDrafts.set(item, stored);
    }
    return { ...item, draft: stored };
}

export function listCreatorDrafts(lease) {
    read(lease);
    const root = roleplayLease(lease).scope.directories.root;
    const directory = path.join(root, 'creator', 'drafts');
    createRoleplayDirectory(directory, root);
    return fs.readdirSync(directory).filter(name => /^[a-zA-Z0-9_-]{1,64}\.json$/.test(name))
        .map(name => {
            const item = readStored(lease, name.slice(0, -5));
            if (!item) return null;
            const value = key => readPackedCreatorValue(item.draft, key);
            const draftName = value(['card', 'data', 'name']);
            return {
                id: value(['id']),
                name: draftName || 'Untitled character',
                ...(!draftName ? { unnamed: true } : {}),
                updatedAt: item.updatedAt,
                revision: item.revision,
                avatar: value(['source', 'avatar']) ?? null,
            };
        }).filter(Boolean);
}

export function getCreatorDraft(lease, id) {
    read(lease);
    const item = readItem(lease, id);
    if (!item) throw roleplayError('CREATOR_NOT_FOUND', 'This Creator draft no longer exists.', 404);
    return item;
}

/** Running server requests only need to know the draft was not discarded, so they skip unpacking it. */
export function requireCreatorDraft(lease, id) {
    read(lease);
    if (!readStored(lease, id)) throw roleplayError('CREATOR_NOT_FOUND', 'This Creator draft no longer exists.', 404);
}

/**
 * A save can reach the account after the page that sent it closed, so that page never learns the new
 * revision. The browser keeps the ids of saves it has not heard back about; one of them on the saved
 * copy means that copy came from this browser, so building on it is not a conflict.
 */
export function saveCreatorDraft(lease, value, expectedRevision, { saveId = null, unconfirmed = [] } = {}) {
    const { draft } = openDraft(value, 400);
    requireId(draft?.id);
    try { validateCreatorDraft(draft); } catch (error) { throw roleplayError('CREATOR_DOCUMENT', error.message, 400); }
    read(lease);
    const previous = readItem(lease, draft.id, { migrate: false });
    const revision = hash(JSON.stringify(draft));
    if (previous?.revision === revision) return previous;
    const own = previous && saveIds.has(previous) && Array.isArray(unconfirmed) && unconfirmed.slice(-16).includes(saveIds.get(previous));
    if ((previous?.revision ?? null) !== expectedRevision && !own) throw roleplayError('CREATOR_CONFLICT', 'This draft changed elsewhere. Export your local draft as a private backup before opening the saved version.', 409);
    if (!previous && listCreatorDrafts(lease).length >= MAX_DRAFTS) throw roleplayError('CREATOR_LIMIT', 'Remove an old draft before creating another.', 409);
    const item = { draft, revision, updatedAt: new Date().toISOString() };
    if (validSaveId(saveId)) saveIds.set(item, saveId);
    write(lease, item, compactCreatorDraft(draft));
    return item;
}

export function deleteCreatorDraft(lease, id, expectedRevision) {
    read(lease);
    const previous = readStored(lease, id);
    if (!previous) return { deleted: true };
    if (previous.revision !== expectedRevision) throw roleplayError('CREATOR_CONFLICT', 'This draft changed elsewhere. Reload it before discarding.', 409);
    writeAuthoringFileLocked(lease, draftPath(lease, id), JSON.stringify({ deleted: true }), { limit: LIMIT });
    return { deleted: true };
}
