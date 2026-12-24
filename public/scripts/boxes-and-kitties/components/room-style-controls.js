import { button, h } from '../ui.js';

/** A style picker's options; `gone` adds the one for a style this account no longer has. */
export const styleOptions = (styles, gone) => [...(gone ? [{ id: '', label: 'Deleted style' }] : []), ...styles]
    .map(item => h('option', { value: item.id, text: item.label, disabled: !item.id, 'data-i18n-ignore': item.custom ? 'true' : null }));

/** 'Edit styles', which loads the editor when pressed. options() is what the editor needs; say() shows or clears a line. */
export function editStylesButton(className, options, say) {
    const edit = button('Edit styles', { iconName: 'fa-pencil', className, onclick: async () => {
        say('');
        try {
            const { openRoomStyles } = await import('../views/room-styles.js');
            await openRoomStyles({ trigger: edit, ...options() });
        } catch {
            say('The style editor could not load. Try again.');
        }
    } });
    return edit;
}
