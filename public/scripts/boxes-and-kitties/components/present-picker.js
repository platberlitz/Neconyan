import { button, h, icon } from '../ui.js';

/**
 * Picks one thing to show in a hearing, or to answer a question with. The first
 * press only marks it; the button at the end sends it, so a slip costs nothing.
 * @param {object} parts
 * @param {string} parts.title what it will be shown against
 * @param {string} parts.confirmLabel
 * @param {{label: string, icon: string, entries: {kind: string, id: string, name: string}[]}[]} parts.groups
 * @param {(evidence: object) => void} parts.onPresent called with { item | fact | npc: id }
 * @param {() => void} parts.onClose
 */
export function presentPicker({ title, confirmLabel, groups, onPresent, onClose }) {
    let picked = null;
    const options = [];
    const send = button(confirmLabel, {
        variant: 'primary',
        iconName: 'fa-scale-balanced',
        className: 'bk-present-send',
        disabled: true,
        onclick: () => {
            if (!picked) return;
            send.disabled = true;
            onPresent({ [picked.kind]: picked.id });
        },
    });

    function option(entry) {
        const node = h('button', {
            type: 'button',
            class: 'bk-present-option',
            'aria-pressed': 'false',
            dataset: { bkPresent: `${entry.kind}:${entry.id}` },
            onclick: () => {
                picked = entry;
                for (const other of options) other.setAttribute('aria-pressed', String(other === node));
                send.disabled = false;
            },
        }, [h('span', { text: entry.name, 'data-i18n-ignore': 'true' })]);
        options.push(node);
        return node;
    }

    const held = groups.filter(group => group.entries.length);
    return h('div', {
        class: 'bk-present-picker',
        role: 'group',
        'aria-label': title,
        onkeydown: event => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            onClose();
        },
    }, [
        h('p', { class: 'bk-present-title', text: title }),
        ...held.map(group => h('div', { class: 'bk-present-group', role: 'group', 'aria-label': group.label }, [
            h('p', { class: 'bk-present-label' }, [icon(group.icon), h('span', { text: group.label })]),
            ...group.entries.map(option),
        ])),
        held.length ? null : h('p', { class: 'bk-present-empty', text: 'You have nothing to show yet. Things you find go to Items, and things you learn go to the Journal.' }),
        h('div', { class: 'bk-present-actions' }, [
            button('Back', { iconName: 'fa-arrow-left', className: 'bk-present-back', onclick: onClose }),
            held.length ? send : null,
        ].filter(Boolean)),
    ].filter(Boolean));
}
