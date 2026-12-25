import { MANAGED_IMAGE_MARKER } from './import-managed-images.js';
import { SETTINGS_FILE, USER_DIRECTORY_TEMPLATE } from '../constants.js';
import { operationError } from './store.js';
import { uiText } from '../../public/scripts/ui-text.js';

export const CORE_IMPORT_PARTS = ['chats', 'personas', 'characters', 'lorebooks'];
/** Blank stories come along only when they are asked for by name. */
export const IMPORT_PARTS = [...CORE_IMPORT_PARTS, 'stories'];
const ATTACHMENT_DIRECTORIES = [USER_DIRECTORY_TEMPLATE.files, USER_DIRECTORY_TEMPLATE.userImages];

export function normaliseCoreImportParts(parts = CORE_IMPORT_PARTS) {
    if (!Array.isArray(parts) || !parts.length || parts.length > IMPORT_PARTS.length || new Set(parts).size !== parts.length || parts.some(part => !IMPORT_PARTS.includes(part))) {
        throw operationError(uiText('Select at least one library: chats, personas, character cards, lorebooks or blank stories.'), 400);
    }
    return IMPORT_PARTS.filter(part => parts.includes(part));
}

/** The blank story a file belongs to; a file with its notes is named by a hash, so that one has no id here. */
export function storyImportFile(relative) {
    const text = /^story-studio\/manuscripts\/(ms_[0-9a-f]{16})\/(manuscript\.jsonl|manuscript\.previous\.jsonl|meta\.json|mewmory\.json|mewmory\.recovery\.json)$/.exec(relative);
    if (text) return { id: text[1], kind: text[2] };
    if (/^story-studio\/standalone\/[0-9a-f]{64}\.story-studio\.json$/.test(relative)) return { id: null, kind: 'notes' };
    const book = /^worlds\/Chat Book (ms_[0-9a-f]{16})(?![0-9a-f])[^/]*\.json$/.exec(relative);
    return book ? { id: book[1], kind: 'lorebook' } : null;
}

function importPart(relative, directory) {
    if (relative === MANAGED_IMAGE_MARKER && !directory) return 'chats';
    const root = relative.split('/')[0];
    if (root === 'story-studio') return !directory && storyImportFile(relative) ? 'stories' : null;
    if (root === 'characters') return 'characters';
    if (root === USER_DIRECTORY_TEMPLATE.worlds) return 'lorebooks';
    if (root === USER_DIRECTORY_TEMPLATE.avatars || relative === SETTINGS_FILE && !directory) return 'personas';
    if (['chats', 'group chats', 'groups'].includes(root) || ATTACHMENT_DIRECTORIES.some(root => relative === root || relative.startsWith(root + '/')
        || directory && root.startsWith(relative + '/'))) return 'chats';
    return null;
}

/** Keep the four libraries and the files their chats need, not the source application's configuration. */
export function coreImportPath(relative, directory = false, parts = CORE_IMPORT_PARTS) {
    return parts.includes(importPart(relative, directory))
        || !directory && parts.includes('stories') && Boolean(storyImportFile(relative));
}

export function importExclusionReason(relative, parts = CORE_IMPORT_PARTS) {
    const part = importPart(relative, false);
    if (part && !parts.includes(part)) {
        return {
            chats: uiText('Chats were not selected for this import.'),
            personas: uiText('Personas were not selected for this import.'),
            characters: uiText('Character cards were not selected for this import.'),
            lorebooks: uiText('Lorebooks were not selected for this import.'),
            stories: uiText('Blank stories were not selected for this import.'),
        }[part];
    }
    const root = relative.split('/')[0];
    if (['entity-date-added.json', 'entity-last-chat.json'].includes(root)) return uiText('Account bookkeeping is not needed for chats, personas, character cards or lorebooks.');
    if (root === 'secrets.json') return uiText('API keys and passwords are not imported.');
    if (root === USER_DIRECTORY_TEMPLATE.extensions) return uiText('Extensions are not part of this import. Use Sync Extensions separately.');
    if (root === 'themes') return uiText('Themes are not part of this import. Your current appearance is kept.');
    return uiText('Not needed for chats, personas, character cards or lorebooks.');
}
