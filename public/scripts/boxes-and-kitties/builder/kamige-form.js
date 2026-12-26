// What the editors of a kamige share: its parts with every field in place, its settings,
// shutters over spoilers, and lists to pick from, so that nobody types an id.

import { h } from '../ui.js';
import { skillLabel } from '../shared/labels.js';
import { note, selectField, textField } from './fields.js';
import { clone, pairs, rows } from './parts.js';

const BLANK = {
    scenes: { scenes: [], flags: [] },
    talks: {},
    script: { scenes: {}, hearts: {}, earlyEndings: {} },
    testimonies: { testimonies: [], deductions: [] },
    bonds: { people: {} },
    routes: { lock: {}, routes: [] },
    loops: { opens: {}, learned: {} },
};
const METERS = [{ id: 'heart', name: 'Heart', icon: 'heart', role: 'closeness' }, { id: 'trust', name: 'Trust', icon: 'shield', role: 'safety' }];
const DREAD = [{ id: 'dread', name: 'Dread', icon: 'eye' }];

/** For a picker that always has a choice. */
export const SET = { none: '' };
export const side = (...nodes) => h('div', { class: 'bk-scn-row' }, nodes);

export const SKILLS = ['notice', 'lore', 'tinker', 'survival', 'persuade', 'intimidate', 'deceive', 'stealth', 'athletics', 'melee', 'ranged', 'defence'].map(id => ({ id, label: skillLabel(id) }));
export const STAGES = pairs(['noticed', 'Noticed'], ['acquaintance', 'Acquaintance'], ['familiar', 'Familiar'], ['friendly', 'Friendly'], ['close', 'Close'],
    ['confidant', 'Confidant'], ['intimate', 'Intimate'], ['devoted', 'Devoted']);

/** A part of a kamige, or one of the lists it shares with a campaign, safe to change. */
export function read(state, part) {
    const value = clone(state.value(part));
    return BLANK[part] ? { ...clone(BLANK[part]), ...value } : value ?? [];
}

export function edit(state, part, change) {
    const value = read(state, part);
    change(value);
    state.editPart(part, value);
}

/** The Brief's choices with every default filled in. Romance and Both always have bonds. */
export function settings(state) {
    const saved = state.brief().kamige ?? {};
    const focus = saved.focus ?? 'both';
    const bonds = focus !== 'mystery' || saved.bonds === true;
    return {
        script: 'live', loops: true, decisive: true, exactNumbers: false, systems: {},
        meters: clone(bonds ? METERS : DREAD),
        ...clone(saved),
        focus,
        bonds,
        // A Game Master out of the story keeps their bond, out of sight until they are back.
        bonded: (saved.bonded ?? []).filter(id => id !== 'npc-gm-avatar' || state.setup?.()?.gmInStory !== false),
    };
}

export const setBrief = (state, patch) => state.editBrief({ kamige: { ...state.brief().kamige, ...patch } });

const named = key => state => (state.names?.[key] ?? []).map(({ id, name }) => ({ id, label: name }));
export const people = named('people');
export const places = named('places');
export const nameOf = (state, id) => state.names?.people?.find(person => person.id === id)?.name ?? id;
export const scenesOf = state => read(state, 'scenes').scenes;
export const factsOf = state => read(state, 'facts').filter(fact => fact?.id && fact.text).map(fact => ({ id: fact.id, label: fact.text }));
export const slug = text => String(text).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
/** Every item an effect hands over, wherever it stands. */
function given(value) {
    if (!value || typeof value !== 'object') return [];
    if (value.type === 'item.add' && value.item?.key) return [{ id: value.item.key, label: value.item.name || value.item.key }];
    return Object.values(value).flatMap(given);
}

/** The items a story knows: the ones it gives by name, then the loot. */
export function itemsOf(state) {
    const all = [...given(['scenes', 'talks', 'testimonies', 'bonds'].map(part => read(state, part))), ...read(state, 'loot').filter(name => name.trim()).map(label => ({ id: slug(label), label }))];
    return all.filter((item, at) => all.findIndex(({ id }) => id === item.id) === at);
}

/** When a scene or a line plays, in the server's words. */
export const only = (state, when, lead) => h('p', { class: 'bk-quiet bk-bld-note' }, [
    h('span', { text: lead }), ' ',
    h('span', { 'data-i18n-ignore': 'true', text: `${state.answer?.conditions?.[JSON.stringify(when)] ?? 'a condition from the file this came from'}.` }),
]);

/** A picker whose saved choice stays in the list even when nothing offers it any more. */
export function choice(name, label, value, options, onChange, { none = 'Not chosen yet', hint = '' } = {}) {
    const list = [...(none ? [{ id: '', label: none }] : []), ...options];
    // Names can go; the words of the id are still easier to read than its code.
    if (value && !list.some(option => option.id === value)) list.push({ id: value, label: /[a-z]/.test(value) ? value.split('|').at(-1).replace(/-/g, ' ') : value });
    const { control, element } = selectField({ name, label, value: value ?? '', options: list, hint, onChange: id => { tell(id); onChange(id); } });
    // Where the select cuts the choice off, the whole of it stands below.
    const full = control.full = h('p', { class: 'bk-quiet bk-bld-chosen', hidden: true });
    const tell = id => {
        full.textContent = list.find(option => option.id === id)?.label ?? '';
        if (control.fitted) fit([control]);
    };
    tell(control.value);
    sizes?.observe(control);
    element.append(full);
    return element;
}

/** Boxes as tall as their words, measured together: one at a time, a long script froze the page. */
export function fit(boxes) {
    for (const { full, style } of boxes) if (!full) style.height = 'auto';
    const found = boxes.map(box => (box.full ? fits(box) : box.scrollHeight + box.offsetHeight - box.clientHeight));
    boxes.forEach(({ full, style }, at) => {
        if (full) full.hidden = found[at];
        else style.height = `${found[at]}px`;
    });
}
let ruler;
/** Whether a select shows its whole choice; it does not say so itself. */
function fits(control) {
    const { font, paddingLeft, paddingRight } = getComputedStyle(control);
    ruler ??= document.createElement('canvas').getContext('2d');
    ruler.font = font;
    return ruler.measureText(control.full.textContent).width <= control.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
}
// Only a new width counts: a drawer that opens, a page that turns.
const sizes = globalThis.ResizeObserver && new ResizeObserver(seen => {
    const boxes = seen.map(({ target }) => target).filter(box => box.fitted !== box.clientWidth);
    for (const box of boxes) box.fitted = box.clientWidth;
    fit(boxes);
});
export function growing({ control, element }) {
    if (sizes && control.tagName === 'TEXTAREA') {
        control.oninput = () => fit([control]);
        sizes.observe(control);
    }
    return element;
}

/** A drawer that builds its fields when it is first opened. */
export function drawer(label, body, open = false, extra = '') {
    const inner = h('div', { class: 'bk-setup-extra-body' });
    let drawn = false;
    const fill = () => {
        if (drawn) return;
        drawn = true;
        inner.append(...body().filter(Boolean));
    };
    const node = h('details', { class: `bk-setup-extra bk-bld-drawer${extra}`, ontoggle: () => { if (node.open) fill(); } }, [
        h('summary', { class: 'bk-setup-extra-summary' }, [h('span', { text: label })]), inner,
    ]);
    if (open) {
        fill();
        node.open = true;
    }
    return node;
}

/** Closed over what a player should not see yet, unless every shutter was asked to stay open. */
export const shutter = (ctx, label, body) => drawer(`Show spoilers: ${label}`, body, ctx.spoilers === true, ' bk-bld-shutter');

/** What each of the five results of a roll says. Only a story written ahead needs them. */
export function resultFields({ translate }, name, results, set) {
    return pairs(
        ['criticalSuccess', translate('Critical success', 'scoped.dice.critical_success')],
        ['success', translate('Success', 'scoped.dice.success')],
        ['partial', translate('Partial success', 'scoped.dice.partial_success')],
        ['failure', translate('Failure', 'scoped.dice.failure')],
        ['criticalFailure', translate('Critical failure', 'scoped.dice.critical_failure')],
    ).map(({ id, label }) => textField({
        name: `${name}.${id}`, label, value: results?.[id] ?? '', max: 280, area: true, onInput: text => set(id, text),
    }).element);
}

const keyOf = effect => (effect.type === 'meter.add' ? ['meter', effect.meter, effect.npc ?? ''].join('|')
    : effect.type === 'fact.reveal' ? `fact|${effect.id}` : effect.type === 'item.add' ? `item|${effect.item?.key}` : '');
const AMOUNTS = pairs(['2', 'Two more'], ['1', 'One more'], ['-1', 'One less'], ['-2', 'Two less']);

/** Every fact and item as an option, with words before its name. */
export const known = (state, fact, item) => [
    ...factsOf(state).map(({ id, label }) => ({ id: `fact|${id}`, label: fact(label) })),
    ...itemsOf(state).map(({ id, label }) => ({ id: `item|${id}`, label: item(label) })),
];

/** What an answer, a line or a hearing changes: a meter, a fact learned or an item given. */
export function effectRows(ctx, { name, list, change, add = 'Add a change', max = 6, metersOnly = false }) {
    const { state } = ctx;
    const { meters, bonded } = settings(state);
    const targets = [
        ...meters.flatMap(meter => (meter.role
            ? bonded.map(npc => ({ id: `meter|${meter.id}|${npc}`, label: `${meter.name}: ${nameOf(state, npc)}` }))
            : [{ id: `meter|${meter.id}|`, label: meter.name }])),
        ...(metersOnly ? [] : known(state, name => `Learn: ${name}`, name => `Get: ${name}`)),
    ];
    const made = key => {
        const [type, id, npc] = key.split('|');
        if (type === 'fact') return { type: 'fact.reveal', id };
        if (type === 'item') return { type: 'item.add', item: { key: id, name: itemsOf(state).find(item => item.id === id)?.label ?? id, tags: ['key'], kind: 'key' } };
        return { type: 'meter.add', meter: id, ...(npc ? { npc } : {}), amount: 1 };
    };
    if (!targets.length) return note('There is nothing to change yet. Choose the meters and the people to bond with on the Brief tab, or write some facts.');
    return rows({
        label: 'Change', add, max, list, change, blank: () => made(targets[0].id),
        body: (effect, at, draw) => [
            choice(`${name}.${at}.what`, 'What changes', keyOf(effect), targets, key => {
                change(all => { all[at] = made(key); });
                draw(at);
            }, SET),
            effect.type === 'meter.add' ? choice(`${name}.${at}.amount`, 'By how much', String(effect.amount), AMOUNTS, value => change(all => { all[at].amount = Number(value); }), SET) : null,
        ],
    });
}
