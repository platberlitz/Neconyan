/**
 * Plain English titles for Scratchpad change cards, and the flat inputs a saved
 * Change history record keeps so the same title can be rebuilt in the current
 * interface language after a reload or a language switch.
 *
 * Nothing here touches the page or the translation tables, so the server can
 * import this module through proposals.js.
 */
import { NOTE_TOOL_DEFINITIONS } from '../notebooks/assistant-note-tools.js';
import { characterField, characterFieldName } from './character-fields.js';
import { PERSONA_FIELDS } from './persona-fields.js';

const TARGET_INPUT = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

/** The English title of a proposed change, exactly as it has always read. */
export function describeChange(change) {
    if (change.type === 'preset') {
        const field = change.module ? `${change.module} / ${change.field}` : change.field;
        return `Edit preset '${change.preset}': ${field}`;
    }
    if (change.type === 'persona' && change.action === 'create') return `Create persona '${change.name}'`;
    if (change.type === 'persona-note' && change.action === 'create') return `Create Scenario Note '${change.name}' for ${change.persona}`;
    if (change.type === 'creator') return `Catelier draft: ${change.name}`;
    if (change.type === 'image') return change.target === 'persona-note-avatar' ? `New Scenario Note avatar for ${change.persona}` : change.target === 'persona-avatar' ? `New persona avatar for ${change.persona}` : change.target === 'avatar' ? `New avatar for ${change.character}` : change.action === 'edit' ? 'Edit an image' : 'Generate an image';
    if (change.type === 'persona') return `Change ${change.persona}'s persona ${PERSONA_FIELDS[change.field].toLowerCase()}`;
    if (change.type === 'persona-note') return `Change ${change.persona}'s Scenario Note ${PERSONA_FIELDS[change.field].toLowerCase()}`;
    if (change.type === 'notebook') {
        const label = Object.values(NOTE_TOOL_DEFINITIONS).find(item => item.kind === change.action)?.displayName || 'Change note';
        return `${label}${change.args.title ? ` '${change.args.title}'` : ''}`;
    }
    if (change.type === 'lorebook') {
        if (change.action === 'add') return `New lorebook entry${change.title ? ` '${change.title}'` : ''} in ${change.book}`;
        if (change.action === 'edit') return `Edit lorebook entry ${change.uid} in ${change.book}`;
        return `Delete lorebook entry ${change.uid} from ${change.book}`;
    }
    if (change.type === 'character') {
        if (change.action === 'create') return `Create character '${change.character.name}'`;
        if (change.action === 'append') return `Add alternate greetings to ${change.character}`;
        const label = characterField(change.field)?.label;
        return `Change ${change.character}'s ${label}`;
    }
    if (change.type === 'agent') return `Change Agent '${change.name || change.agent}': ${change.field}`;
    if (change.type === 'authors-note') return change.value.trim() ? 'Change the Author\'s Note' : 'Clear the Author\'s Note';
    if (change.type === 'regex') return `Change regex script '${change.name || change.script}': ${change.field}`;
    if (change.type === 'css-snippet') return `Change CSS snippet '${change.name || change.snippet}': ${change.field}`;
    if (change.type === 'dialogue-color') return `Change dialogue colour of '${change.character}'`;
    if (change.type === 'mewmory') {
        if (change.action === 'create') return ['Add', [change.kind === 'entity' ? 'NPC reference' : 'story event', change.name].filter(Boolean).join(': ')].join(' ');
        return `Correct memory '${change.record}': ${change.field}`;
    }
    switch (change.action) {
        case 'edit': return `Rewrite message #${change.message}`;
        case 'insert': return change.after < 0 ? 'Add a message at the start' : `Add a message after #${change.after}`;
        case 'hide': return `Hide message #${change.message}`;
        case 'unhide': return `Show message #${change.message} again`;
        default: return `Delete message #${change.message}`;
    }
}

function value(value) {
    return typeof value === 'string' ? value.trim() : '';
}

/**
 * Flat title inputs saved beside the target keys. Every one is a name, ID or
 * number the title uses; no prompt, text body, undo snapshot or translated
 * label is stored. `caption: 1` marks a record that carries the complete set.
 */
export function changeTitleInputs(change) {
    const inputs = { caption: 1 };
    const put = (key, item) => {
        if (typeof item === 'string' ? item.trim() : typeof item === 'number' ? Number.isFinite(item) : typeof item === 'boolean') inputs[key] = item;
    };
    if (!change || typeof change !== 'object') return inputs;
    put('rawField', change.field);
    switch (change.type) {
        case 'preset':
            put('preset', change.preset);
            put('module', change.module);
            break;
        case 'persona':
        case 'persona-note':
            put('persona', change.persona);
            if (change.action === 'create') put('name', change.name);
            break;
        case 'creator':
            put('name', change.name);
            break;
        case 'image':
            put('imageTarget', change.target);
            put('imageAction', change.action);
            put('character', change.character);
            put('persona', change.persona);
            break;
        case 'notebook':
            put('noteTitle', change.args?.title);
            break;
        case 'lorebook':
            put('title', change.title);
            break;
        case 'character':
            put('character', change.action === 'create' ? change.character?.name : change.character);
            if (change.action === 'create') put('name', change.character?.name);
            break;
        case 'agent':
            put('agent', change.agent);
            put('name', change.name);
            break;
        case 'regex':
            put('script', change.script);
            put('name', change.name);
            break;
        case 'css-snippet':
            put('snippet', change.snippet);
            put('name', change.name);
            break;
        case 'authors-note':
            put('noteCleared', typeof change.value === 'string' ? !change.value.trim() : undefined);
            break;
        case 'dialogue-color':
            put('character', change.character);
            break;
        case 'mewmory':
            put('record', change.record);
            break;
        default:
            break;
    }
    return inputs;
}

/** Keeps only the flat inputs a history target may carry, under the server's key rules. */
export function titleInputsForTarget(inputs) {
    const target = {};
    for (const [key, item] of Object.entries(inputs ?? {})) {
        if (!TARGET_INPUT.test(key)) continue;
        if (typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item)) || typeof item === 'boolean') target[key] = item;
    }
    return target;
}

function text(target, key) {
    return value(target?.[key]);
}

function number(target, key) {
    return Number.isFinite(target?.[key]) ? target[key] : null;
}

/**
 * Rebuilds the change shape the title needs from a saved history target, or
 * null when the record cannot name its title without guessing. Older records
 * are accepted only when their target data is unambiguous.
 */
export function changeFromTitleInputs(entry) {
    const target = entry?.target;
    if (!target || typeof target !== 'object' || Array.isArray(target)) return null;
    const complete = target.caption === 1;
    const type = typeof entry.type === 'string' ? entry.type : '';
    const action = typeof entry.action === 'string' ? entry.action : '';
    const rawField = text(target, 'rawField');
    switch (type) {
        case 'preset': {
            const preset = text(target, 'preset');
            if (!preset) return null;
            if (complete && rawField) return { type, preset, module: text(target, 'module'), field: rawField };
            // Older records kept the combined 'module / field' text in the field.
            if (!complete && typeof entry.field === 'string' && entry.field.trim()) return { type, preset, field: entry.field };
            return null;
        }
        case 'persona':
        case 'persona-note': {
            const persona = text(target, 'persona');
            if (action === 'create') {
                const name = text(target, 'name');
                return complete && name ? { type, action, name, persona } : null;
            }
            if (!persona || !rawField) return null;
            return { type, persona, field: rawField };
        }
        case 'creator': {
            const name = text(target, 'name');
            return complete && name ? { type, name } : null;
        }
        case 'image': {
            if (!complete) return null;
            const imageTarget = text(target, 'imageTarget');
            const imageAction = text(target, 'imageAction');
            if (!imageTarget || !imageAction) return null;
            return { type, target: imageTarget, action: imageAction, character: text(target, 'character'), persona: text(target, 'persona') };
        }
        case 'notebook': {
            if (!complete) return null;
            if (!Object.values(NOTE_TOOL_DEFINITIONS).some(item => item.kind === action)) return null;
            const noteTitle = text(target, 'noteTitle');
            return { type, action, args: { ...(noteTitle ? { title: noteTitle } : {}) } };
        }
        case 'lorebook': {
            const book = text(target, 'book');
            const uid = number(target, 'uid');
            if (action === 'add') {
                if (!complete || !book) return null;
                return { type, action, book, title: text(target, 'title') };
            }
            if (!book || uid === null) return null;
            if (action === 'edit') return { type, action, book, uid };
            if (action === 'delete') return { type, action, book, uid };
            return null;
        }
        case 'character': {
            const character = text(target, 'character');
            if (action === 'create') {
                const name = text(target, 'name');
                return complete && name ? { type, action, character: { name } } : null;
            }
            if (!character) return null;
            if (action === 'append') return { type, action, character };
            const field = rawField || (typeof entry.field === 'string' && characterField(characterFieldName(entry.field)) ? entry.field : '');
            return field ? { type, character, field } : null;
        }
        case 'agent': {
            const agent = text(target, 'agent');
            return complete && agent && rawField ? { type, agent, name: text(target, 'name'), field: rawField } : null;
        }
        case 'authors-note':
            return complete && typeof target.noteCleared === 'boolean' ? { type, value: target.noteCleared ? '' : 'x' } : null;
        case 'regex': {
            const script = text(target, 'script');
            return complete && script && rawField ? { type, script, name: text(target, 'name'), field: rawField } : null;
        }
        case 'css-snippet': {
            const snippet = text(target, 'snippet');
            return complete && snippet && rawField ? { type, snippet, name: text(target, 'name'), field: rawField } : null;
        }
        case 'dialogue-color': {
            const character = text(target, 'character');
            return complete && character ? { type, character } : null;
        }
        case 'mewmory': {
            const record = text(target, 'record');
            return complete && record && rawField ? { type, record, field: rawField } : null;
        }
        case 'chat': {
            const message = number(target, 'message');
            if (action === 'insert') {
                const after = number(target, 'after');
                return after === null ? null : { type, action, after };
            }
            if (['edit', 'hide', 'unhide', 'delete'].includes(action) && message !== null) return { type, action, message };
            return null;
        }
        default:
            return null;
    }
}
