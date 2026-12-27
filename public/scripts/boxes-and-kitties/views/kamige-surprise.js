// What Surprise Me asks for a kamige. The gallery lists what was drawn; the Maker writes it, still sealed.
import { button, h } from '../ui.js';

const FIELDS = {
    focus: ['Focus', { '': 'Surprise me', mystery: 'Mystery', romance: 'Romance', both: 'Mystery and romance' }],
    length: ['Length', { short: 'Short', standard: 'Standard', long: 'Long' }],
    script: ['Script', { live: 'Written as you play', ahead: 'Written ahead' }],
};

/** onDraw gets the body of the new sealed build. */
export function kamigeSurpriseForm(onDraw) {
    const field = (id, text, control, note) => h('div', { class: 'bk-field' }, [h('label', { class: 'bk-field-label', for: id, text }), control, note ? h('p', { class: 'bk-quiet', text: note }) : null]);
    const picks = {};
    const selects = Object.entries(FIELDS).map(([key, [label, options]]) => {
        picks[key] = h('select', { class: 'text_pole bk-input', id: `bk-srk-${key}` }, Object.entries(options).map(([value, text]) => h('option', { value, text })));
        return field(picks[key].id, label, picks[key]);
    });
    const wish = h('textarea', { class: 'text_pole bk-input bk-scn-textarea', id: 'bk-srk-wish', rows: 3, maxlength: 2000 });
    return [
        h('p', { class: 'bk-quiet', text: 'Get a whole kamige you know nothing about. You see only its premise; the scenes, answers and routes stay sealed.' }),
        h('div', { class: 'bk-scn-row' }, selects),
        field(wish.id, 'What would you like it to be about?', wish, 'Optional. Leave it empty and the story is drawn for you.'),
        h('p', { class: 'bk-quiet', text: 'Writing can take several minutes. You can leave this page and come back.' }),
        h('div', { class: 'bk-srp-actions' }, button('Surprise me', {
            variant: 'primary', iconName: 'fa-dice', className: 'bk-srp-draw', onclick: () => onDraw({
                kind: 'kamige',
                origin: 'surprise',
                sealed: true,
                brief: { text: wish.value.trim(), kamige: { focus: picks.focus.value || undefined, script: picks.script.value } },
                setup: { length: picks.length.value },
            }),
        })),
    ];
}
