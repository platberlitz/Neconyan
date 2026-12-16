// Read-only access to the account's Roleplay personas for Boxes & Kitties.
// Nothing here writes settings.json, switches the active persona or touches
// user_avatar: a campaign keeps its own frozen copy (persona.json) instead.
import fs from 'node:fs';
import path from 'node:path';
import sanitize from 'sanitize-filename';
import { createHash } from 'node:crypto';
import { getScenarioAvatar, normalizeScenarioAvatar } from '../../public/scripts/persona-appendix-avatar.js';
import { conversationPersonaAppendices } from '../../public/scripts/neconyan-conversation/persona-description.js';
import { readAccountSettingsFile } from '../account-settings-file.js';
import { readRoleplayFile, roleplayAccountBase, withExistingRoleplayAccount } from '../roleplay-store.js';
import { readScenarioAvatarFile, scenarioAvatarMimeType } from '../scenario-avatar-files.js';
import { readPersonaTargetLocked } from '../scratchpad/image-targets.js';
import { readBoundedJimp } from '../jimp-safe.js';
import { canonicalJson } from './rules/canonical.js';
import { capAtSentence, promptLikeScore, sanitiseText } from './prompts/sanitise.js';
import { StoreError } from './store/paths.js';

export const PERSONA_SOURCE = 'roleplay-persona';
export const MAX_NOTES = 3;
export const PERSONA_CAPS = Object.freeze({
    description: 3000,
    note: 1500,
    notes: 3000,
    campaignNotes: 1200,
    preview: 200,
    card: 600,
    title: 120,
    name: 200,
});
export const PORTRAIT_SIZE = 768;
const AVATAR_LIMIT = 20 * 1024 * 1024;
const API_BASE = '/api/boxes-and-kitties';

const unreadable = () => new StoreError(409, 'personas_unreadable', 'Your Roleplay settings could not be read, so personas are not available right now.');
const unknownPersona = () => new StoreError(404, 'unknown_persona', 'That persona no longer exists. Choose another one.');

export function validPersonaId(id) {
    return typeof id === 'string' && id.length > 0 && id.length <= 255 && id === sanitize(id)
        && !id.startsWith('.') && /\.(png|jpe?g|webp)$/i.test(id);
}

function sha256(value) {
    return createHash('sha256').update(value).digest('hex');
}

function readSettings(directories) {
    const file = readAccountSettingsFile(directories);
    if (!file) return {};
    try {
        const parsed = JSON.parse(file.bytes.toString('utf8'));
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        throw unreadable();
    }
}

/** Runs a read inside the Roleplay account lease when the protected store exists. */
function readAccount(directories, operation) {
    const base = roleplayAccountBase(directories);
    if (!base) return operation(null);
    return withExistingRoleplayAccount(base, lease => operation(lease));
}

function personaTable(settings) {
    const personas = settings?.power_user?.personas;
    return personas && typeof personas === 'object' ? personas : {};
}

function descriptorFor(settings, id) {
    const descriptor = settings?.power_user?.persona_descriptions?.[id];
    return descriptor && typeof descriptor === 'object' ? descriptor : {};
}

function plain(value, max) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function encode(value) {
    return encodeURIComponent(value);
}

export function personaPortraitUrl(id) {
    return `${API_BASE}/persona-thumbnail/${encode(id)}`;
}

export function notePortraitUrl(id, noteId) {
    return `${API_BASE}/persona-note-portrait/${encode(id)}/${encode(noteId)}`;
}

function notesOf(descriptor) {
    return conversationPersonaAppendices(descriptor);
}

function noteView(personaId, note) {
    const text = String(note.description || '');
    const hasAvatar = Boolean(normalizeScenarioAvatar(note.avatar));
    return {
        id: note.id,
        name: plain(note.name, 80) || 'Scenario Note',
        preview: plain(text, PERSONA_CAPS.preview),
        length: text.length,
        hasAvatar,
        portraitUrl: hasAvatar ? notePortraitUrl(personaId, note.id) : null,
    };
}

function lorebookName(descriptor) {
    return typeof descriptor.lorebook === 'string' && descriptor.lorebook.trim() ? descriptor.lorebook.trim().slice(0, 200) : null;
}

function summaryFor(id, name, descriptor) {
    const description = String(descriptor.description || '');
    const lorebook = lorebookName(descriptor);
    return {
        id,
        name: plain(name, PERSONA_CAPS.name),
        title: plain(descriptor.title, PERSONA_CAPS.title),
        descriptionPreview: plain(description, PERSONA_CAPS.preview),
        descriptionLength: description.length,
        hasLorebook: Boolean(lorebook),
        lorebook,
        notes: notesOf(descriptor).map(note => noteView(id, note)),
        portraitUrl: personaPortraitUrl(id),
    };
}

/** Reads one persona: name, avatar bytes and descriptor, never writing anything. */
function readSource(directories, lease, id) {
    if (!validPersonaId(id)) throw unknownPersona();
    const settings = readSettings(directories);
    let name;
    let file;
    if (lease) {
        try {
            const target = readPersonaTargetLocked(lease, id);
            name = target.name;
            file = target.file;
        } catch (error) {
            if (error instanceof SyntaxError) throw unreadable();
            if (error?.code === 'SCRATCHPAD_IMAGE_TARGET') throw unknownPersona();
            throw error;
        }
    } else {
        name = personaTable(settings)[id];
        file = readRoleplayFile(path.join(directories.avatars, id), AVATAR_LIMIT);
        if (!file || typeof name !== 'string' || !name.trim()) throw unknownPersona();
    }
    return { id, name, file, descriptor: descriptorFor(settings, id) };
}

/** Avatar bytes of one persona, used as the Workshop sprite reference. */
export function personaAvatarBytes(directories, id) {
    return readAccount(directories, lease => readSource(directories, lease, id).file.bytes);
}

function hasAvatarFile(directories, id) {
    try {
        return Boolean(directories?.avatars) && fs.statSync(path.join(directories.avatars, id)).isFile();
    } catch {
        return false;
    }
}

export function listPersonas(directories) {
    return readAccount(directories, () => {
        const settings = readSettings(directories);
        const personas = [];
        for (const [id, name] of Object.entries(personaTable(settings))) {
            if (!validPersonaId(id) || typeof name !== 'string' || !name.trim()) continue;
            if (!hasAvatarFile(directories, id)) continue;
            personas.push(summaryFor(id, name, descriptorFor(settings, id)));
        }
        personas.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
        return personas;
    });
}

export function personaDetail(directories, id) {
    return readAccount(directories, lease => {
        const source = readSource(directories, lease, id);
        const summary = summaryFor(id, source.name, source.descriptor);
        const notes = notesOf(source.descriptor);
        return {
            ...summary,
            description: String(source.descriptor.description || ''),
            notes: summary.notes.map((view, index) => ({ ...view, description: String(notes[index].description || '') })),
        };
    });
}

/** Bytes and type of a Scenario Note portrait, for the B&K portrait route. */
export function notePortrait(directories, id, noteId) {
    return readAccount(directories, lease => {
        const source = readSource(directories, lease, id);
        const note = notesOf(source.descriptor).find(entry => entry.id === noteId);
        const value = note ? normalizeScenarioAvatar(note.avatar) : '';
        if (!value) throw new StoreError(404, 'unknown_note', 'That Scenario Note has no portrait.');
        const file = readScenarioAvatarFile(directories, value);
        if (!file) throw new StoreError(404, 'unknown_note', 'That Scenario Note portrait is missing.');
        return { bytes: file.bytes, mime: scenarioAvatarMimeType(file.extension) };
    });
}

function cleanText(text, max) {
    return sanitiseText(String(text || ''), { max, stripInstructions: true }).replace(/\u2014/g, ', ').trim();
}

function sentences(text) {
    return String(text || '').match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g)?.map(part => part.trim()).filter(Boolean) ?? [];
}

/** The short player card the prompts use when no model has written one. */
export function codeCard({ name, title, description, notes }) {
    const lead = title ? `${name}, ${title}.` : `${name}.`;
    const parts = [lead, ...sentences(description).slice(0, 2), ...notes.map(note => sentences(note.description)[0]).filter(Boolean)];
    return capAtSentence(parts.join(' '), PERSONA_CAPS.card);
}

async function portraitAsset(bytes, extension, stem) {
    try {
        const image = await readBoundedJimp(bytes);
        if (image.bitmap.width > PORTRAIT_SIZE || image.bitmap.height > PORTRAIT_SIZE) {
            image.scaleToFit({ w: PORTRAIT_SIZE, h: PORTRAIT_SIZE });
        }
        const webp = await image.getBuffer('image/webp', { quality: 90 });
        return { name: `${stem}.webp`, bytes: Buffer.from(webp) };
    } catch {
        const ext = String(extension || '').toLowerCase().replace('jpeg', 'jpg');
        return ['png', 'jpg', 'webp'].includes(ext) ? { name: `${stem}.${ext}`, bytes: Buffer.from(bytes) } : null;
    }
}

function pickNotes(all, noteIds) {
    const wanted = Array.isArray(noteIds) ? [...new Set(noteIds)] : [];
    if (wanted.length > MAX_NOTES) throw new StoreError(400, 'too_many_notes', `Equip up to ${MAX_NOTES} Scenario Notes.`);
    const known = new Set(all.map(note => note.id));
    if (wanted.some(id => !known.has(id))) throw new StoreError(409, 'note_missing', 'One of the chosen Scenario Notes no longer exists. Choose again.');
    const selected = new Set(wanted);
    return { selected, notes: all.filter(note => selected.has(note.id)) };
}

/**
 * Freezes the chosen persona and notes into a campaign copy (D-16).
 * Returns the persona.json record plus portrait assets for the campaign folder.
 */
export async function snapshotPersona(directories, { personaId, noteIds = [], campaignNotes = '' }, at) {
    const read = readAccount(directories, lease => {
        const source = readSource(directories, lease, personaId);
        const all = notesOf(source.descriptor);
        const { selected, notes } = pickNotes(all, noteIds);
        const portraitValue = getScenarioAvatar(all, [...selected]);
        const portraitNote = portraitValue ? notes.find(note => normalizeScenarioAvatar(note.avatar) === portraitValue) : null;
        const noteFile = portraitNote ? readScenarioAvatarFile(directories, portraitValue) : null;
        return { source, all, notes, portraitNote: noteFile ? portraitNote : null, noteFile };
    });
    const { source, notes, portraitNote, noteFile } = read;
    const name = plain(source.name, PERSONA_CAPS.name);
    const title = plain(source.descriptor.title, PERSONA_CAPS.title);
    const rawDescription = String(source.descriptor.description || '');
    const description = cleanText(rawDescription, PERSONA_CAPS.description);
    let budget = PERSONA_CAPS.notes;
    const frozenNotes = notes.map(note => {
        const raw = String(note.description || '');
        const cap = Math.max(0, Math.min(PERSONA_CAPS.note, budget));
        const text = cap > 0 ? cleanText(raw, cap) : '';
        budget -= text.length;
        return { id: note.id, name: plain(note.name, 80) || 'Scenario Note', description: text, truncated: text.length < raw.trim().length, hasPortrait: Boolean(normalizeScenarioAvatar(note.avatar)) };
    });
    const notesText = cleanText(campaignNotes, PERSONA_CAPS.campaignNotes);
    const promptLike = Math.max(promptLikeScore(rawDescription), ...notes.map(note => promptLikeScore(String(note.description || ''))), promptLikeScore(String(campaignNotes || '')));
    const assets = [];
    const base = await portraitAsset(source.file.bytes, path.extname(personaId).slice(1), 'base-portrait');
    if (base) assets.push(base);
    const fromNote = noteFile ? await portraitAsset(noteFile.bytes, noteFile.extension, 'portrait') : null;
    if (fromNote) assets.push(fromNote);
    const cardText = codeCard({ name, title, description, notes: frozenNotes });
    const lorebook = lorebookName(source.descriptor);
    const persona = {
        source: PERSONA_SOURCE,
        personaId,
        name,
        title,
        pronouns: '',
        description,
        notes: frozenNotes,
        campaignNotes: notesText,
        portrait: fromNote?.name ?? base?.name ?? null,
        basePortrait: base?.name ?? null,
        portraitFrom: fromNote ? { kind: 'note', noteId: portraitNote.id } : { kind: 'persona' },
        linkedLorebook: lorebook ? { name: lorebook, attached: false } : null,
        sourceHashes: { descriptor: sha256(canonicalJson(source.descriptor)), avatar: source.file.rawHash ?? sha256(source.file.bytes) },
        card: { text: cardText, madeBy: 'code', chars: cardText.length },
        checks: { promptLike: Math.round(promptLike * 100) / 100, decision: promptLike >= 0.5 ? 'flagged-lines-removed' : 'kept' },
        snapshotAt: at,
    };
    return { persona, assets };
}
