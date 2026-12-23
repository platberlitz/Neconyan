import { button, h } from '../ui.js';

/* The level-up card (plan 9.6), loaded the first time a level is gained mid-act. */
export function showLevelUp(root, up, say) {
    root.querySelector('.bk-levelup')?.remove();
    const lines = [
        ...up.reasons,
        ...up.growth.map(g => `${g.label} +${g.amount}, now ${g.rating}`),
        up.attribute && `${up.attribute.label} rises to ${up.attribute.now}`,
        up.speciality && `${up.speciality.name} reaches rank ${up.speciality.rank}`,
        ...up.perks.map(p => `New perk: ${p.name}. ${p.sentence}`),
        up.powerUpgrade && 'A power upgrade waits on your sheet',
    ].filter(Boolean);
    const close = () => {
        card.remove();
        root.querySelector('.bk-plaque:not([disabled])')?.focus();
    };
    const go = button('Continue', { variant: 'primary', onclick: close });
    const card = h('div', {
        class: 'bk-levelup',
        role: 'dialog',
        'aria-labelledby': 'bk-levelup-title',
        dataset: { bkLevel: String(up.level) },
        onkeydown: e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } },
    }, [h('h2', { class: 'bk-heading', id: 'bk-levelup-title', text: `Level ${up.level}` }), ...lines.map(text => h('p', { text })), go]);
    root.append(card);
    say([`Level ${up.level}`, ...lines].map(t => t.replace(/\.?$/, '.')).join(' '));
    go.focus();
}
