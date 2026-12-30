import { createCreatorDraft, editCreatorDraft, setCreatorNickname, ALL_TEXT_FIELDS } from './model.js';
import { uiText } from '../ui-text.js';
import { formatLocaleSlots } from '../localization-format.js';

export const CREATOR_SCRATCHPAD_INSTRUCTIONS = `Catelier workspace integration: when the user wants to develop a character in Catelier, Neconyan's character creator, collect the facts from your discussion into a private draft, not a published card.
Offer a scratchpad-change fence with {"type":"creator","action":"create","name":"Character name","dossier":"All agreed character information, unresolved questions labelled clearly","fields":{"description":"Optional drafted text","mes_example":"Interviewer: ...\\n{{char}}: ..."}}. fields is optional and accepts character text fields only. Keep macros literal. Include only information actually shared in this conversation; do not invent private notebook access. The user reviews this proposal before it creates a draft. Saving it does not publish a character, start a chat, generate an image or change a notebook. Prefer this over immediate character creation when the user asks to use Catelier or keep developing the card.`;

export function normaliseScratchpadCreator(value) {
    if (value?.type !== 'creator' || value.action !== 'create') throw new Error(uiText('Catelier proposals create a private draft.'));
    if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 200) throw new Error(uiText('Give this draft a name of up to 200 characters.'));
    if (typeof value.dossier !== 'string' || value.dossier.length > 100000) throw new Error(uiText('Provide Dossier text of up to 100,000 characters.'));
    const fields = value.fields ?? {};
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error(uiText('Character fields must be an object.'));
    for (const [key, text] of Object.entries(fields)) {
        const maxLength = key === 'nickname' ? 200 : 100000;
        if (!ALL_TEXT_FIELDS.includes(key) || key === 'name' || typeof text !== 'string' || text.length > maxLength) throw new Error(formatLocaleSlots(uiText('Unsupported Catelier field: ${0}'), key));
    }
    return { type: 'creator', action: 'create', name: value.name.trim(), dossier: value.dossier, fields: structuredClone(fields) };
}

export function scratchpadCreatorDraft(value, id) {
    const change = normaliseScratchpadCreator(value);
    const draft = createCreatorDraft({ id, card: { data: { ...change.fields, name: change.name } } });
    draft.dossier = change.dossier;
    draft.view.section = 'dossier';
    return draft;
}

/**
 * Applies what the author changed while reviewing a repeated proposal to the draft it already created.
 * Parts the review left alone keep any work done in Catelier since. Returns null when nothing changed.
 */
export function reviseScratchpadCreatorDraft(draft, proposed, edited) {
    const before = normaliseScratchpadCreator(proposed);
    const after = normaliseScratchpadCreator(edited);
    const fields = Object.entries({ ...(after.name !== before.name ? { name: after.name } : {}), ...after.fields })
        .filter(([field, text]) => field === 'name' || text !== (before.fields[field] ?? ''));
    if (!fields.length && after.dossier === before.dossier) return null;
    return editCreatorDraft(draft, next => {
        if (after.dossier !== before.dossier) next.dossier = after.dossier;
        for (const [field, text] of fields) {
            if (field === 'nickname') {
                setCreatorNickname(next.card, text);
                continue;
            }
            next.card.data[field] = text;
            const alias = field === 'creator_notes' ? 'creatorcomment' : field;
            if (Object.hasOwn(next.card, alias)) next.card[alias] = text;
            if (['description', 'personality', 'scenario'].includes(field)) next.rawAhead = true;
        }
    });
}
