import { formatLocaleSlots } from '../localization-format.js';

export function purrkDisplayLabel(item, translate) {
    const origin = item.labelOrigin;
    if (!origin) return item.label || item.id;
    let frame;
    switch (origin.kind) {
        case 'purrk': frame = translate('Purrk ${0}', 'scoped.purrks.generated_item', { fallbackKey: 'Purrk ${0}' }); break;
        case 'mood': frame = translate('Mood ${0}', 'scoped.purrks.generated_mood', { fallbackKey: 'Mood ${0}' }); break;
        case 'directive': frame = translate('Directive ${0}', 'scoped.purrks.generated_directive', { fallbackKey: 'Directive ${0}' }); break;
        case 'when': frame = translate('When ${0}', 'scoped.purrks.generated_condition', { fallbackKey: 'When ${0}' }); break;
        default: return item.label || item.id;
    }
    return formatLocaleSlots(frame, origin.value);
}

export function purrkDepthCaption(item, translate) {
    const role = item.role === 'user' ? translate('user', 'scoped.purrks.depth_user')
        : item.role === 'assistant' ? translate('assistant', 'scoped.purrks.depth_assistant')
            : translate('system', 'scoped.purrks.depth_system');
    return formatLocaleSlots(translate('@ Depth ${0} (${1})', 'scoped.purrks.depth_role', { fallbackKey: '@ Depth ${0} (${1})' }), item.depth, role);
}
