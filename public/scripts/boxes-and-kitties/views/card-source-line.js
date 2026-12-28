// The card a build was made from, at the top of the Brief: which one it is, the opening the story
// starts with, and what to do when either is gone from the library.

import { note, selectField } from '../builder/fields.js';
import { button, h } from '../ui.js';

const NO_OPENING = 'none';

export function cardSourceLine({ state, builderApi, signal }) {
    const host = h('div', { class: 'bk-bld-source-body' });
    const madeFrom = name => h('p', { class: 'bk-quiet bk-bld-note' }, [h('span', { text: 'Made from' }), ' ', h('span', { 'data-i18n-ignore': '', text: name })]);
    const alert = text => h('p', { class: 'bk-error', role: 'alert', text });

    function choose(view, id) {
        const picked = view.openings.find(item => item.id === id);
        state.editSetup({ source: { ...state.setup().source, opening: picked?.id ?? NO_OPENING, openingHash: picked?.hash ?? null } });
        draw({ ...view, state: 'ready', message: '', opening: picked?.id ?? NO_OPENING });
    }

    function letGo() {
        state.editSetup({ source: null });
        host.replaceChildren(note('The story goes on without the card. What is written stays.'));
    }

    function opening(view) {
        const gone = view.state === 'opening_gone';
        const { control, element } = selectField({
            name: 'source.opening', label: 'Opening from the card', value: gone ? '' : view.opening,
            options: [
                ...(gone ? [{ id: '', label: 'Choose an opening' }] : []),
                ...view.openings.map(item => ({ id: item.id, label: item.words })),
                { id: NO_OPENING, label: 'No fixed opening' },
            ],
            onChange: id => id && choose(view, id),
        });
        for (const option of control.options) if (view.openings.some(item => item.id === option.value)) option.dataset.i18nIgnore = '';
        return element;
    }

    function draw(view) {
        const { source } = state.setup();
        if (!source) return;
        host.replaceChildren(...[
            madeFrom(source.name),
            view?.message ? alert(view.message) : null,
            view?.state === 'missing' ? button('Go on without the card', { className: 'bk-bld-source-drop', onclick: letGo }) : null,
            view && ['ready', 'opening_gone'].includes(view.state) ? opening(view) : null,
        ].filter(Boolean));
    }

    draw(null);
    // Only a build with its card at hand has anything to choose; a file from somebody else names the card and no more.
    if (state.id && state.setup().source?.card && !state.readOnly) {
        builderApi.source(state.id).then(view => { if (!signal?.aborted) draw(view); }, error => {
            if (!signal?.aborted) host.append(alert(error?.message || 'The card could not be looked up.'));
        });
    }
    return host;
}
