import { isValidSpeakerKey, normalizeHexColour } from '../../public/scripts/boxes-and-kitties/shared/dialogue-colours.js';

const DIALOGUE_MAX_CHANGES = 64;

export function checkColourChangeList(changes) {
    if (!Array.isArray(changes)) return { ok: false, code: 'bad_colour_changes', detail: 'Changes must be an array.' };
    if (changes.length > DIALOGUE_MAX_CHANGES) {
        return { ok: false, code: 'bad_colour_changes', detail: `At most ${DIALOGUE_MAX_CHANGES} colour changes per save.` };
    }
    const clean = [];
    for (const item of changes) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return { ok: false, code: 'bad_colour_changes', detail: 'Each colour change must be an object.' };
        }
        if (!isValidSpeakerKey(item.key)) {
            return { ok: false, code: 'bad_colour_key', detail: `Unknown speaker key: ${String(item.key || '')}` };
        }
        if (item.baseColour === null) {
            clean.push({ key: item.key, reset: true });
            continue;
        }
        const entry = { key: item.key };
        if (item.baseColour !== undefined) {
            const hex = normalizeHexColour(item.baseColour);
            if (!hex) return { ok: false, code: 'bad_colour_value', detail: `Invalid colour for ${item.key}.` };
            entry.baseColour = hex;
        }
        if (item.keep !== undefined) entry.keep = Boolean(item.keep);
        if (item.locked !== undefined) entry.locked = Boolean(item.locked);
        if (item.name !== undefined && typeof item.name === 'string') {
            entry.name = item.name.trim().slice(0, 80);
        }
        clean.push(entry);
    }
    return { ok: true, changes: clean };
}
