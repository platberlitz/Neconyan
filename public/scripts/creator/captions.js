import { formatLocaleSlots } from '../localization-format.js';

// Model and recovery modules also load in Node without browser i18n.
export function translate(text, key, options) {
    return globalThis.SillyTavern?.getContext?.()?.translate?.(text, key, options) ?? text;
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

export function writingStepCaption(step) {
    if (step.agent || step.fields?.length !== 1) return step.label;
    const field = step.fields[0];
    if (field === 'alternate_greetings' && Number.isInteger(step.start)
        && step.label === `Alternate greeting ${step.start + 1}`) {
        return formatLocaleSlots(translate('Alternate greeting ${0}'), step.start + 1);
    }
    const labels = { name: 'Display name', description: 'Description', personality: 'Personality', scenario: 'Scenario', first_mes: 'First greeting', mes_example: 'Interviewer examples', depth_prompt: 'Character’s Note' };
    return step.label === labels[field] ? translate(step.label) : step.label;
}

export function writingProgress(plan, writing = false) {
    if (plan.next >= plan.steps.length) return formatLocaleSlots(
        translate('Written ${0} of ${1} steps. Ready to review.', 'scoped.creator.writing_ready'), plan.next, plan.steps.length);
    const frame = writing
        ? translate('Writing ${0} of ${1}: ${2}. Finished steps are saved for review.', 'scoped.creator.writing_progress')
        : translate('Written ${0} of ${1} steps. Next: ${2}.', 'scoped.creator.writing_next');
    return formatLocaleSlots(frame, writing ? plan.next + 1 : plan.next, plan.steps.length, writingStepCaption(plan.steps[plan.next]));
}
