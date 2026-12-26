// Field editors for the builder tabs, in the scenario editor's look.
// Player text sits in inputs, which translation already leaves alone.

import { h } from '../ui.js';

export const note = text => h('p', { class: 'bk-quiet bk-bld-note', text });
export const pair = children => h('div', { class: 'bk-bld-pair', dataset: { bkPair: 'true' } }, children);

// Who was invited and can no longer be found: the server puts each sentence on a line, and names stay as written.
export const missingNote = ({ state, localizeMessage }) => state.answer?.castMissingNote?.split('\n').map(text => localizeMessage?.(text) ?? text).join(' ');

let count = 0;

export function fieldId(name) {
    count += 1;
    return `bk-bld-${name}-${count}`;
}

function shell(id, label, control, foot) {
    return h('div', { class: 'bk-field bk-scn-field' }, [
        h('label', { class: 'bk-field-label', for: id, text: label }),
        control,
        foot,
    ]);
}

function foot(hint, counter) {
    return h('span', { class: 'bk-scn-field-foot' }, [hint ? h('span', { class: 'bk-quiet bk-scn-hint', text: hint }) : null, counter]);
}

function counted(id, label, control, hint, read, size, onInput) {
    const counter = h('span', { class: 'bk-scn-count', 'aria-hidden': 'true', text: size() });
    control.addEventListener('input', () => {
        counter.textContent = size();
        onInput?.(read());
    });
    return { control, element: shell(id, label, control, foot(hint, counter)) };
}

/** A box to type in: one line, or as many as `rows` says. */
function box(id, name, max, rows) {
    return h(rows ? 'textarea' : 'input', {
        id,
        class: rows ? 'text_pole bk-input bk-scn-textarea' : 'text_pole bk-input',
        type: rows ? null : 'text',
        rows: rows ? String(rows) : null,
        maxlength: String(max),
        autocomplete: 'off',
        dataset: { bkBldField: name },
    });
}

export function textField({ name = 'text', label, value = '', max, hint = '', area = false, rows = 2, onInput }) {
    const id = fieldId(name);
    const control = box(id, name, max, area && rows);
    control.value = value ?? '';
    return counted(id, label, control, hint, () => control.value, () => `${control.value.length} / ${max.toLocaleString('en-GB')}`, onInput);
}

/** One item per line, each capped; blank lines are left out of what is saved. */
export function linesField({ name = 'lines', label, value = [], max, each, hint = '', rows = 4, onInput }) {
    const id = fieldId(name);
    const control = box(id, name, max * (each + 1), rows);
    control.value = (Array.isArray(value) ? value : []).join('\n');
    const read = () => control.value.split('\n').map(item => item.trim().slice(0, each)).filter(Boolean).slice(0, max);
    return counted(id, label, control, hint, read, () => `${read().length} of ${max}`, onInput);
}

export function selectField({ name = 'select', label, value = '', options, hint = '', onChange }) {
    const id = fieldId(name);
    const control = h('select', { id, class: 'text_pole bk-input bk-scn-select', dataset: { bkBldField: name } });
    control.replaceChildren(...options.map(option => h('option', { value: option.id, text: option.label })));
    control.value = options.some(option => option.id === value) ? value : options[0]?.id ?? '';
    control.addEventListener('change', () => onChange?.(control.value));
    return { control, element: shell(id, label, control, hint ? foot(hint, null) : null) };
}

export function checkField({ name = 'check', label, checked = false, onChange }) {
    const id = fieldId(name);
    const control = h('input', { type: 'checkbox', id, class: 'bk-accept-box', checked, dataset: { bkBldField: name } });
    control.addEventListener('change', () => onChange?.(Boolean(control.checked)));
    return { control, element: h('label', { class: 'bk-accept', for: id }, [control, h('span', { text: label })]) };
}
