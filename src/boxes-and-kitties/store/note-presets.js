// Campaign note presets the player saved for reuse (notes/<id>.json), plus the
// persona used by the most recent campaign so the picker can open on it.

import fs from 'node:fs';
import path from 'node:path';

import { readJson, writeJsonAtomic } from './files.js';
import { StoreError, isCampaignId, notePath, notesDir, recentPersonaPath } from './paths.js';

export const NOTE_SCHEMA = 'bk.note/1';
export const RECENT_SCHEMA = 'bk.recent-persona/1';
export const MAX_NOTE_PRESETS = 50;

export function listNotePresetIds(root) {
    let names;
    try {
        names = fs.readdirSync(notesDir(root));
    } catch (error) {
        if (error?.code === 'ENOENT') return [];
        throw error;
    }
    return names
        .filter(name => name.endsWith('.json'))
        .map(name => name.slice(0, -'.json'.length))
        .filter(isCampaignId)
        .sort();
}

export function readNotePreset(root, id) {
    if (!isCampaignId(id)) return null;
    return readJson(notePath(root, id), NOTE_SCHEMA, { optional: true });
}

export function listNotePresets(root) {
    return listNotePresetIds(root)
        .map(id => readNotePreset(root, id))
        .filter(Boolean)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function writeNotePreset(root, note) {
    fs.mkdirSync(notesDir(root), { recursive: true });
    writeJsonAtomic(notePath(root, note.id), { ...note, schema: NOTE_SCHEMA });
    return note;
}

export function removeNotePreset(root, id) {
    if (!readNotePreset(root, id)) throw new StoreError(404, 'unknown_note', 'That saved note no longer exists.');
    fs.rmSync(notePath(root, id), { force: true });
}

export function readRecentPersona(root) {
    try {
        return readJson(recentPersonaPath(root), RECENT_SCHEMA, { optional: true })?.personaId ?? null;
    } catch {
        return null;
    }
}

export function writeRecentPersona(root, personaId) {
    const file = recentPersonaPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonAtomic(file, { schema: RECENT_SCHEMA, personaId });
}
