import path from 'node:path';
import sanitize from 'sanitize-filename';
import { createHash } from 'node:crypto';
import { normalizeScenarioAvatar } from '../../public/scripts/persona-appendix-avatar.js';
import { readScenarioAvatarFile } from '../scenario-avatar-files.js';
import { roleplayLease, readRoleplayFile, validRoleplayAvatar } from '../roleplay-store.js';
import { readAccountSettingsFile } from '../account-settings-file.js';
import { roleplayEntityContent } from '../generation/roleplay-source.js';
import { CONVERSATION_STORE_KEY } from '../../public/scripts/neconyan-conversation/constants.js';
import { normaliseScenarioNoteRefs } from '../../public/scripts/scratchpad/scenario-note-references.js';
import { ScratchpadError } from './store.js';
import { uiText } from '../../public/scripts/ui-text.js';

const invalid = message => new ScratchpadError('SCRATCHPAD_IMAGE_TARGET', message, 409);

export function normalisePersonaTarget(value) {
    if (!value || typeof value.avatar !== 'string' || value.avatar !== sanitize(value.avatar) || value.avatar.length > 255
        || !/\.(png|jpe?g|webp)$/i.test(value.avatar) || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 200) return null;
    const noteRefs = normaliseScenarioNoteRefs(value.noteRefs, value.avatar);
    return { avatar: value.avatar, name: value.name, ...(noteRefs ? { noteRefs } : {}) };
}

export function readPersonaTargetLocked(lease, avatar) {
    if (!normalisePersonaTarget({ avatar, name: 'Persona' })) throw invalid('Choose an existing shared persona.');
    const directories = roleplayLease(lease).scope.directories;
    const settingsFile = readAccountSettingsFile(directories);
    const settings = settingsFile && JSON.parse(settingsFile.bytes.toString('utf8'));
    const name = settings?.power_user?.personas?.[avatar];
    const file = readRoleplayFile(path.join(directories.avatars, avatar), 20 * 1024 * 1024);
    if (!file || typeof name !== 'string' || !name.trim()) throw invalid(uiText('The shared persona no longer exists.'));
    const descriptor = settings.power_user.persona_descriptions?.[avatar];
    return { avatar, name, file, kind: 'persona', description: String(descriptor?.description || ''), appendices: descriptor?.appendices };
}

export function readScenarioNoteTargetLocked(lease, avatar, noteId) {
    const persona = readPersonaTargetLocked(lease, avatar);
    const matches = noteId !== null && Array.isArray(persona.appendices) ? persona.appendices.filter(note => note?.id === noteId) : [];
    if (matches.length !== 1) throw invalid('This Scenario Note no longer exists or its ID is ambiguous. Ask for a fresh suggestion.');
    const note = matches[0];
    const portrait = normalizeScenarioAvatar(note.avatar);
    let portraitFile = null;
    if (portrait) {
        try {
            portraitFile = readScenarioAvatarFile(roleplayLease(lease).scope.directories, portrait);
        } catch {
            throw invalid(uiText('The Scenario Note portrait could not be read. Pick the picture again.'));
        }
        if (!portraitFile) throw invalid(uiText('The Scenario Note portrait could not be read. Pick the picture again.'));
    }
    const bytes = portraitFile ? portraitFile.bytes : persona.file.bytes;
    return { ...persona, kind: 'persona-note', noteId, avatarValue: portrait, name: `${persona.name}: ${note.name}`,
        description: [persona.description, note.description].filter(Boolean).join('\n\n'),
        file: { bytes, rawHash: createHash('sha256').update(bytes).digest('hex') } };
}

export function capturePersonaTargetLocked(lease, source, value, shared) {
    const target = normalisePersonaTarget(value);
    if (!shared || source.kind === 'notebook' || !target || imagePersonaIdLocked(lease, source) !== target.avatar) return null;
    try {
        const current = readPersonaTargetLocked(lease, target.avatar);
        return current.name === target.name ? target : null;
    } catch { return null; }
}

export function resolvePersonaTargetLocked(lease, source, session, message, name) {
    const shared = message.sharedPersona;
    const target = capturePersonaTargetLocked(lease, source, shared, session.settings.include.persona);
    if (!target || target.name.toLowerCase() !== name.trim().toLowerCase()) throw invalid('Keep the original persona selected and shared. Ask again if it has been renamed.');
    return readPersonaTargetLocked(lease, target.avatar);
}

export function readImageCardLocked(lease, avatar) {
    if (!validRoleplayAvatar(avatar)) throw invalid('Choose an existing shared character card.');
    const file = readRoleplayFile(path.join(roleplayLease(lease).scope.directories.characters, avatar), 64 * 1024 * 1024);
    if (!file) throw invalid(uiText('The shared character card no longer exists.'));
    const parsed = roleplayEntityContent('character', avatar, file.bytes).data;
    const data = parsed.data ?? parsed;
    return { file, character: { ...parsed, ...data, avatar, data }, name: String(data.name ?? parsed.name ?? '').trim().slice(0, 200) };
}

function sourceAvatarsLocked(lease, source) {
    if (source.kind === 'general') return source.avatar ? [source.avatar] : [];
    if (source.kind === 'notebook' || !source.scope) return [];
    if (source.scope.kind === 'character') return [source.scope.id];
    const dirs = roleplayLease(lease).scope.directories;
    let group;
    if (source.kind === 'roleplay') {
        const file = readRoleplayFile(path.join(dirs.groups, `${source.scope.id}.json`), 4 * 1024 * 1024);
        group = file && JSON.parse(file.bytes.toString('utf8'));
    } else {
        const file = readAccountSettingsFile(dirs);
        const groups = file && JSON.parse(file.bytes.toString('utf8')).extension_settings?.[CONVERSATION_STORE_KEY]?.groups;
        const persona = /^conversation:persona:([^:]+):/.exec(source.key)?.[1];
        group = Array.isArray(groups) ? groups.find(item => String(item.id) === source.scope.id
            && String(groupPersonaId(item)) === (persona ? decodeURIComponent(persona) : '')) : null;
        if (!group) {
            const legacy = readRoleplayFile(path.join(dirs.groups, `${source.scope.id}.json`), 4 * 1024 * 1024);
            group = legacy && JSON.parse(legacy.bytes.toString('utf8'));
        }
    }
    return Array.isArray(group?.members) ? group.members.filter(validRoleplayAvatar) : [];
}

/** Conversation groups accept the same legacy persona field names the browser still reads. */
function groupPersonaId(group) {
    return group?.personaId || group?.persona || group?.personaAvatar || group?.userAvatar || '';
}

export function normaliseImageTargets(value) {
    if (!Array.isArray(value)) return [];
    return value.slice(0, 200).flatMap(item => {
        if (!item || !validRoleplayAvatar(item.avatar) || typeof item.name !== 'string' || !item.name.trim()) return [];
        // Long card names are shortened, not rejected, so a shared card never blocks a plain text reply.
        return [{ avatar: item.avatar, name: item.name.trim().slice(0, 200) }];
    });
}

export function imagePersonaIdLocked(lease, source) {
    if (source.kind === 'general') return source.personaId || '';
    const persona = /^conversation:persona:([^:]+):/.exec(source.key)?.[1];
    if (persona) return decodeURIComponent(persona).slice(0, 256);
    const dirs = roleplayLease(lease).scope.directories;
    const file = readAccountSettingsFile(dirs);
    return String(file && JSON.parse(file.bytes.toString('utf8')).user_avatar || '').slice(0, 256);
}

/**
 * Capture the browser's shared targets. A bad target is dropped rather than thrown so it can never
 * block an ordinary text reply; generation re-checks the target and refuses if it is now missing.
 */
export function captureImageTargetsLocked(lease, source, targets, { shared = true } = {}) {
    const supplied = normaliseImageTargets(targets);
    if (!shared || source.kind === 'notebook') return [];
    const allowed = new Set(sourceAvatarsLocked(lease, source));
    const seen = new Set();
    const captured = [];
    for (const target of supplied) {
        if (!allowed.has(target.avatar) || seen.has(target.avatar)) continue;
        let card;
        try { card = readImageCardLocked(lease, target.avatar); } catch { continue; }
        if (card.name !== target.name) continue;
        seen.add(target.avatar);
        captured.push({ avatar: target.avatar, name: card.name });
    }
    return captured;
}

export function resolveImageTargetLocked(lease, source, message, name) {
    const matches = (message.targets ?? []).filter(target => target.name.toLowerCase() === name.trim().toLowerCase());
    if (matches.length !== 1) throw invalid(matches.length ? uiText('More than one shared character has that name. Ask for an unambiguous target.') : uiText('This reply did not share that character. Request a new image suggestion with its card shared.'));
    const captured = captureImageTargetsLocked(lease, source, matches);
    if (captured.length !== 1) throw invalid(uiText('That shared character does not belong to this shared Scratchpad context or was renamed. Request a new image suggestion.'));
    return { ...captured[0], ...readImageCardLocked(lease, captured[0].avatar) };
}
