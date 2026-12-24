// The Party tab's 'Chatroom' row (plan 10.9), loaded when it is opened: up to
// 12 extra library characters picked with the cast picker. Turning the Chatroom
// on or off and choosing its style are global Boxes & Kitties settings.

import { button, h } from '../ui.js';
import { createCastPicker } from '../components/cast-picker.js';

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
    return [
        note('Turning the Chatroom on or off and choosing its style are global Boxes & Kitties settings in Table Studio or Setup. Extra characters picked here join whenever the Chatroom is on.'),
        h('div', { class: 'bk-section-title', role: 'heading', 'aria-level': '4', text: 'Extra characters' }),
        unmatched,
        picker.element,
    ];
}
