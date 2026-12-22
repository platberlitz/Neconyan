import { formatLocaleSlots } from '../../../../../localization-format.js';
import { element, hostT, translate } from '../dom.js';

/**
 * Options that several tabs show. Each text is one finished string in the
 * reader's language, so an option that holds a name is marked for the page to
 * leave alone.
 */

const ROLE_NAME = {
    system: () => translate('system', 'scoped.prompting_lab.role_system'),
    user: () => translate('user', 'scoped.prompting_lab.role_user'),
    assistant: () => translate('assistant', 'scoped.prompting_lab.role_assistant'),
};

export function roleName(role) {
    return ROLE_NAME[role]?.() ?? role;
}

export function roleOption(role) {
    return element('option', { text: roleName(role), attributes: { value: role } });
}

export function profileOption(profile) {
    const option = element('option', {
        text: profile.usable
            ? `${profile.name}${profile.model ? ` · ${profile.model}` : ''}`
            : formatLocaleSlots(translate('${0} (cannot be used here)'), profile.name),
        attributes: { value: profile.id, 'data-i18n-ignore': '' },
    });
    option.disabled = !profile.usable;
    return option;
}

/** An opening of a character card, from greetingChoices(). */
export function greetingOption(choice) {
    const label = choice.index === 0 ? translate('First message') : hostT`Alternate greeting ${choice.index}`;
    return element('option', {
        text: choice.snippet ? `${label}: ${choice.snippet}` : label,
        attributes: { value: String(choice.index), 'data-i18n-ignore': '' },
    });
}
