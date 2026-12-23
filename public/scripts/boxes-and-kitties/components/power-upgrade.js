import { button, h } from '../ui.js';

/* The power upgrade pick (plan 9.5), loaded from the sheet's 'Upgrade a power' button: a power, then how. */
export function showPowerUpgrade(root, { api, getView, onRefetch, say }) {
    root.querySelector('.bk-levelup')?.remove();
    const view = getView();
    const back = document.activeElement;
    const upgrades = view.state.levels?.upgrades || [];
    const card = h('div', {
        class: 'bk-levelup',
        role: 'dialog',
        'aria-labelledby': 'bk-upgrade-title',
        onkeydown: e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } },
    });
    const close = () => {
        card.remove();
        back?.focus?.();
    };
    const pick = async (cardId, option) => {
        for (const node of card.querySelectorAll('button')) node.disabled = true;
        try {
            await api.call('POST', `/campaigns/${view.id}/power-upgrade`, { seq: view.state.seq, cardId, option });
            say('Power upgraded.');
        } catch (error) {
            say(error?.message || 'That upgrade could not be taken.');
        }
        close();
        await onRefetch?.();
    };
    const option = (label, note, data, onclick) => h('button', { type: 'button', class: 'bk-option', dataset: data, onclick }, [
        h('span', { class: 'bk-option-label', text: label }),
        h('span', { class: 'bk-option-note', text: note }),
    ]);
    const show = entry => {
        card.replaceChildren(...[
            h('h2', { class: 'bk-heading', id: 'bk-upgrade-title', text: entry ? entry.name : 'Upgrade a power' }),
            entry || upgrades.length ? null : h('p', { text: 'None of your powers can be upgraded right now.' }),
            ...(entry
                ? entry.options.map(o => option(o.label, o.line, { bkUpgrade: o.id }, () => void pick(entry.cardId, o.id)))
                : upgrades.map(u => option(u.name, `${u.options.length} way${u.options.length === 1 ? '' : 's'} to upgrade`, { bkUpgradeCard: u.cardId }, () => show(u)))),
            entry ? button('Back', { onclick: () => show(null) }) : button('Not now', { onclick: close }),
        ].filter(Boolean));
        card.querySelector('button')?.focus();
    };
    root.append(card);
    show(null);
}
