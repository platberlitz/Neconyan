/**
 * Saves a person from the Cast as a new character card. The card is a copy: the story and its cast
 * stay as they are. Private notes stay out unless the writer ticks them in for this one card.
 */
import * as api from './api.js';
import { h } from './dom.js';
import { normaliseCharacterDraft } from '../../../../neconyan-character-draft.js';
import { t } from '../../../../i18n.js';

const DESCRIPTION = Object.freeze([
    ['role', 'Role'], ['looks', 'Looks'], ['wants', 'Wants'], ['relationships', 'Relationships'], ['secret', 'Secret'],
]);
const PERSONALITY = Object.freeze([['personality', 'Personality'], ['voice', 'Voice']]);

const linesOf = (person, fields) => fields.filter(([id]) => person[id]?.trim()).map(([id, label]) => `${label}: ${person[id].trim()}`);

/** What the card holds. Private notes only ever go into Creator's notes, and only when asked for. */
export function cardDraft(person, { includePrivate = false } = {}) {
    const description = linesOf(person, DESCRIPTION);
    if (person.aliases?.length) description.unshift(`Also called: ${person.aliases.join(', ')}`);
    const character = { name: person.name, description: description.join('\n'), personality: linesOf(person, PERSONALITY).join('\n') };
    if (includePrivate && person.privateNotes?.trim()) character.creator_notes = person.privateNotes.trim();
    return { character };
}

/** Asks first. Resolves to null for no, otherwise to what the writer ticked. The tick starts off every time. */
async function ask(person) {
    const context = api.ctx();
    const body = h('div', 'sbstory-cast-card-ask');
    body.append(h('p', '', t`Save ${person.name} as a character card? This makes a new card. Your story and its cast stay as they are.`));
    if (context.characters?.some((item) => item?.name === person.name)) {
        body.append(h('p', '', 'You already have a card with this name. It stays, and the new one goes beside it.'));
    }
    if (person.secret?.trim()) body.append(h('p', '', 'Their Secret goes into the description, so the model knows it in every chat with them.'));
    let tick = null;
    if (person.privateNotes?.trim()) {
        tick = h('input', 'sbstory-cast-card-private', '', { type: 'checkbox', 'aria-describedby': 'sbstory-cast-card-private-note' });
        const row = h('label', 'sbstory-cast-card-ask-tick');
        row.append(tick, h('span', '', 'Include Private notes'));
        body.append(row, h('p', 'sbstory-codex-note', 'They go into the card\'s Creator\'s notes. Anyone you give the card to can read them, and some tools may send them to a model.', { id: 'sbstory-cast-card-private-note' }));
    }
    const popup = new context.Popup(body, context.POPUP_TYPE.CONFIRM, '', { okButton: 'Save card', cancelButton: 'Cancel', leftAlign: true });
    return await popup.show() === context.POPUP_RESULT.AFFIRMATIVE ? { includePrivate: Boolean(tick?.checked) } : null;
}

/** Resolves to what to tell the writer, or to an empty string when they said no. */
export async function saveAsCard(person, { onStart = () => {} } = {}) {
    try {
        normaliseCharacterDraft(cardDraft(person));
    } catch {
        return 'A card needs a name of up to 200 characters, without / or \\ in it. Change the name, save, then try again.';
    }
    const choice = await ask(person);
    if (!choice) return '';
    onStart();
    let saveCharacterDraft;
    try {
        ({ saveCharacterDraft } = await import('../../../../neconyan-character-create.js'));
    } catch (error) {
        console.error('[Story Mode] The card maker did not load', error);
        return 'The card was not made. Try again.';
    }
    try {
        const made = await saveCharacterDraft(cardDraft(person, choice), { assert: () => {}, isCurrent: () => true });
        return made.refreshFailed
            ? t`${person.name} is saved as a character card. Reload the page to see it in your characters.`
            : t`${person.name} is saved as a character card.`;
    } catch (error) {
        console.error('[Story Mode] The card could not be saved', error);
        // A refusal comes back as an answer. Without one, the card may be there already.
        return error instanceof TypeError
            ? 'The connection dropped before the card was confirmed. Look in your characters before you try again.'
            : 'The card was not made. Try again.';
    }
}
