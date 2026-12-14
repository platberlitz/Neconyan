import { h, icon } from '../ui.js';
import { calloutLevelLabel } from '../shared/core-labels.js';

export function calloutPlaque(callout) {
    if (!callout || typeof callout !== 'object') return null;
    const level = Math.max(1, Math.min(3, Number(callout.level) || 1));
    const hook = typeof callout.gmLine === 'string' && callout.gmLine.trim()
        ? callout.gmLine.trim()
        : (typeof callout.inCharacterHook === 'string' ? callout.inCharacterHook.trim() : '');
    const reason = typeof callout.reason === 'string' ? callout.reason.trim() : '';
    return h('div', {
        class: 'bk-callout-plaque',
        role: 'region',
        'aria-label': 'GM Call-out',
        dataset: { bkCalloutLevel: String(level) },
    }, [
        h('div', { class: 'bk-callout-head' }, [
            icon('fa-scale-balanced'),
            h('span', { class: 'bk-callout-badge', text: 'GM Call-out' }),
            h('span', { class: 'bk-callout-level', text: calloutLevelLabel(level) }),
            callout.lethalAllowed ? h('span', { class: 'bk-callout-lethal', text: 'Lethal in this fight' }) : null,
        ].filter(Boolean)),
        hook ? h('p', { class: 'bk-callout-hook', 'data-i18n-ignore': 'true', text: hook }) : null,
        reason ? h('p', { class: 'bk-callout-reason', 'data-i18n-ignore': 'true', text: reason }) : null,
    ].filter(Boolean));
}
