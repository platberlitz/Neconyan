// The Party tab's 'Chatroom' row (plan 10.9), loaded when it is opened: on or
// off, the style with its editor, and up to 12 extra library characters picked
// with the cast picker. The build keeps ids and card names only.

import { button, h } from '../ui.js';
import { createCastPicker } from '../components/cast-picker.js';
import { editStylesButton, styleOptions } from '../components/room-feed.js';
import { checkField, selectField } from './fields.js';

export const MAX_EXTRAS = 12;
const note = text => h('p', { class: 'bk-quiet bk-bld-note', text });

/** The cast picker's selection calls, answered from the build itself: nothing is saved on the server until the build is. */
export function localSelection(api, { read, write }) {
    const names = new Map();
    let undo = null;
    const answer = () => ({ id: 'chatroom', revision: 0, canUndo: Boolean(undo), items: read().map(card => ({ ...card, avatar: card.key, role: 'guest' })) });
    return {
        avatarThumbnailUrl: api.avatarThumbnailUrl,
        async castLibrary(params) {
            const page = await api.castLibrary(params);
            for (const item of page.items ?? []) names.set(item.key, item.name);
            return page;
        },
        castSelection: async () => answer(),
        createCastSelection: async () => answer(),
        async updateCastSelection(_id, { op, items = [] }) {
            const cards = read();
            const keys = items.map(item => item.key);
            const next = op === 'add' ? [...cards, ...keys.filter(key => !cards.some(card => card.key === key)).map(key => ({ key, name: names.get(key) ?? '' }))]
                : op === 'remove' ? cards.filter(card => !keys.includes(card.key))
                    : op === 'clear' ? [] : op === 'undo' && undo ? undo : cards;
            if (next.length > MAX_EXTRAS) throw new Error(`Up to ${MAX_EXTRAS} extra characters can join. Remove one first.`);
            undo = op === 'undo' ? null : cards;
            write(next);
            return answer();
        },
    };
}

export async function roomEditor({ state, api, signal, room, set }) {
    let { styles } = await api.call('GET', '/chatroom-styles');
    const rest = h('div', { class: 'bk-bld-section' });
    const missing = note('This build\'s style was deleted, so it uses In-World until you pick another.');
    const style = selectField({ name: 'setup.chatroom.style', label: 'Style', options: [], onChange: value => { set({ style: value }); drawStyles(); } });
    function drawStyles() {
        const current = room().style;
        const gone = !styles.some(item => item.id === current);
        style.control.replaceChildren(...styleOptions(styles, gone));
        style.control.value = gone ? '' : current;
        missing.hidden = !gone;
    }
    const failed = note('');
    failed.hidden = true;
    const edit = editStylesButton('bk-bld-room-edit', () => ({
        api, current: room().style, useLabel: 'Use in this build',
        onUse: id => { set({ style: id }); drawStyles(); },
        onChange: () => api.call('GET', '/chatroom-styles').then(next => { styles = next.styles; drawStyles(); }, () => {}),
    }), text => { failed.textContent = text; failed.hidden = !text; });
    const picker = createCastPicker({
        api: localSelection(api, { read: () => room().extraCards, write: extraCards => set({ extraCards }) }),
        signal,
        initialSelection: 'chatroom',
        hint: `Up to ${MAX_EXTRAS} library characters who react from outside the story. They never join it.`,
    });
    const waiting = () => (state.setup().invited ?? []).filter(card => card.role === 'chatroom');
    const unmatched = h('div', { class: 'bk-bld-section', hidden: !waiting().length }, waiting().length ? [
        note(`Named in the imported file and not in your library: ${waiting().map(card => card.name).join(', ')}.`),
        button('Play without them', { onclick: () => {
            state.editSetup({ invited: state.setup().invited.filter(card => card.role !== 'chatroom') });
            unmatched.hidden = true;
        } }),
    ] : []);
    rest.append(style.element, missing, edit, failed, h('div', { class: 'bk-section-title', role: 'heading', 'aria-level': '4', text: 'Extra characters' }), unmatched, picker.element);
    const on = checkField({ name: 'setup.chatroom.enabled', label: 'Chatroom on', checked: room().enabled, onChange: enabled => { set({ enabled }); rest.hidden = !enabled; } });
    rest.hidden = !room().enabled;
    drawStyles();
    return [on.element, note('A page beside the story where its people react to each turn. One more model call a turn, and nothing said there changes the story.'), rest];
}
