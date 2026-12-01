/**
 * Field labels as mid-sentence phrases. These are the lower-case labels already
 * collected from the character and persona field definitions, so translating
 * them here reuses the catalogue keys the editor and Part 2 already use.
 *
 * Browser-only: the model-facing English title is built by change-captions.js.
 */
import * as i18n from '../i18n.js';
import { characterField } from './character-fields.js';

const { translate } = i18n;

/** A character field as a mid-sentence phrase. */
export function characterFieldPhrase(field) {
    const label = characterField(field)?.label;
    return label ? translate(label) : String(field ?? '');
}

/** A persona or Scenario Note field as a mid-sentence phrase. Never lowercases a translation. */
export function personaFieldPhrase(field) {
    switch (field) {
        case 'name': return translate('name');
        case 'description': return translate('description');
        case 'title': return translate('title', 'scoped.scratchpad.persona_field_title');
        case 'avatar': return translate('avatar', 'scoped.scratchpad.persona_field_avatar');
        default: return String(field ?? '');
    }
}
