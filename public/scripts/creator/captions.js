import { formatLocaleSlots } from '../localization-format.js';

// Model and recovery modules also load in Node without browser i18n.
export function translate(text, key, options) {
    return globalThis.SillyTavern?.getContext?.()?.translate?.(text, key, options) ?? text;
}

/** A search, server or browser message in the reader's language, for use inside a translated sentence. */
export function shownReason(text) {
    return globalThis.SillyTavern?.getContext?.()?.shownError?.(text) ?? String(text ?? '');
}

export function rendered(node) {
    node.setAttribute('data-i18n-ignore', '');
    return node;
}

export function loreEntryCaption(entry, uid) {
    const title = entry.comment || formatLocaleSlots(translate('Entry ${0}', 'scoped.creator.lore_entry', { fallbackKey: 'Entry ${0}' }), uid);
    if (entry.disable) {
        const frame = entry.agentBlacklisted
            ? translate('Disabled: ${0} · Protected from AI', 'scoped.creator.lore_disabled_protected')
            : translate('Disabled: ${0}', 'scoped.creator.lore_disabled', { fallbackKey: 'Disabled: ${0}' });
        return formatLocaleSlots(frame, title);
    }
    return entry.agentBlacklisted
        ? formatLocaleSlots(translate('${0} · Protected from AI', 'scoped.creator.lore_protected'), title)
        : title;
}

// One shared list of the card fields Catelier can write: the English words as stored in step labels and shown before the
// page localiser runs, and the same words translated. Every field an agent can reach is here (PROPOSAL_FIELDS).
const FIELD_CAPTIONS = {
    name: ['Display name', () => translate('Display name')],
    nickname: ['Character name ({{char}})', () => translate('Character name ({{char}})')],
    description: ['Description', () => translate('Description')],
    personality: ['Personality', () => translate('Personality')],
    scenario: ['Scenario', () => translate('Scenario')],
    first_mes: ['First greeting', () => translate('First greeting')],
    mes_example: ['Interviewer examples', () => translate('Interviewer examples')],
    creator_notes: ['Public creator notes', () => translate('Public creator notes')],
    system_prompt: ['Main prompt', () => translate('Main prompt')],
    post_history_instructions: ['Post-history instructions', () => translate('Post-history instructions')],
    creator: ['Creator', () => translate('Creator')],
    character_version: ['Card version', () => translate('Card version')],
    depth_prompt: ['Character’s Note', () => translate('Character’s Note')],
};

/** The English name of a card field, or undefined for a field the list does not know. */
export function creatorFieldLabel(field) {
    return Object.hasOwn(FIELD_CAPTIONS, field) ? FIELD_CAPTIONS[field][0] : undefined;
}

/** The translated name of a card field, or undefined for a field the list does not know. */
export function creatorFieldCaption(field) {
    return Object.hasOwn(FIELD_CAPTIONS, field) ? FIELD_CAPTIONS[field][1]() : undefined;
}

/**
 * What an agent step shows: the agent's own name as written, then the field in the app's words. The stored label is
 * compared as a whole elsewhere and stays as saved; a step without an agent name or with an unknown field shows it.
 */
export function agentStepCaption(step) {
    const name = step?.agent?.name;
    if (typeof name !== 'string' || !name.trim() || step.fields?.length !== 1) return step?.label;
    const field = step.fields[0];
    const target = field === 'alternate_greetings' && Number.isInteger(step.start)
        ? formatLocaleSlots(translate('Alternate greeting ${0}'), step.start + 1)
        : creatorFieldCaption(field);
    return target === undefined ? step.label : `${name}: ${target}`;
}

export function writingStepCaption(step) {
    if (step.agent) return agentStepCaption(step);
    if (step.fields?.length !== 1) return step.label;
    const field = step.fields[0];
    if (field === 'alternate_greetings' && Number.isInteger(step.start)
        && step.label === `Alternate greeting ${step.start + 1}`) {
        return formatLocaleSlots(translate('Alternate greeting ${0}'), step.start + 1);
    }
    return step.label === creatorFieldLabel(field) ? creatorFieldCaption(field) : step.label;
}

export function writingProgress(plan, writing = false) {
    if (plan.next >= plan.steps.length) return formatLocaleSlots(
        translate('Written ${0} of ${1} steps. Ready to review.', 'scoped.creator.writing_ready'), plan.next, plan.steps.length);
    const frame = writing
        ? translate('Writing ${0} of ${1}: ${2}. Finished steps are saved for review.', 'scoped.creator.writing_progress')
        : translate('Written ${0} of ${1} steps. Next: ${2}.', 'scoped.creator.writing_next');
    return formatLocaleSlots(frame, writing ? plan.next + 1 : plan.next, plan.steps.length, writingStepCaption(plan.steps[plan.next]));
}
