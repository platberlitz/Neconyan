import { normalizeMacroCastNames } from '../../public/scripts/character-cast.js';

/**
 * Macro names for text spoken by `speakerName`. The cast stays when the speaker is the card that
 * `{{char}}` already describes; another group member brings its own cast from `groupMembers`,
 * and anyone else has none.
 * @param {Record<string, any>} names
 * @param {string} speakerName
 * @param {{ name?: string, cast?: string[] }[]} [groupMembers]
 */
export function speakerMacroNames(names, speakerName, groupMembers) {
    const char = speakerName || names?.char || '';
    if (char === names?.char) return { ...names, char };
    const member = Array.isArray(groupMembers) ? groupMembers.find(item => item?.name === char) : null;
    return { ...names, char, cast: normalizeMacroCastNames(member?.cast) };
}
