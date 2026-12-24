// What the editors of a kamige share: its parts with every field in place, its settings,
// shutters over spoilers, and lists to pick from, so that nobody types an id.

import { h } from '../ui.js';
import { skillLabel } from '../shared/labels.js';
import { selectField, textField } from './fields.js';
import { clone, note, pairs, rows } from './parts.js';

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
const RESULTS = pairs(['criticalSuccess', 'Critical success'], ['success', 'Success'], ['partial', 'Partial success'], ['failure', 'Failure'], ['criticalFailure', 'Critical failure']);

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
        script: 'live', loops: true, decisive: true, exactNumbers: false, bonded: [], systems: {},
        meters: clone(bonds ? METERS : DREAD),
        ...clone(saved),
        focus,
        bonds,
    };
}

export const setBrief = (state, patch) => state.editBrief({ kamige: { ...state.brief().kamige, ...patch } });

/** An id nothing else uses. */
export function fresh(prefix, taken) {
    const used = new Set(taken);
    let n = 1;
    while (used.has(`${prefix}-${n}`)) n += 1;
    return `${prefix}-${n}`;
}

export const people = state => (state.names?.people ?? []).map(person => ({ id: person.id, label: person.name }));
export const places = state => (state.names?.places ?? []).map(place => ({ id: place.id, label: place.name }));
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
    const found = new Map(['scenes', 'talks', 'testimonies', 'bonds'].flatMap(part => given(read(state, part))).map(item => [item.id, item]));
    for (const name of read(state, 'loot')) if (name.trim() && !found.has(slug(name))) found.set(slug(name), { id: slug(name), label: name });
    return [...found.values()];
}

/** A picker whose saved choice stays in the list even when nothing offers it any more. */
export function choice(name, label, value, options, onChange, { none = 'Not chosen yet', hint = '' } = {}) {
    const list = [...(none ? [{ id: '', label: none }] : []), ...options];
    // Names can go; the words of the id are still easier to read than its code.
    if (value && !list.some(option => option.id === value)) list.push({ id: value, label: /[a-z]/.test(value) ? value.split('|').at(-1).replace(/-/g, ' ') : value });
    return selectField({ name, label, value: value ?? '', options: list, hint, onChange }).element;
}

/** A drawer that builds its fields when it is first opened. */
export function drawer(label, body, { open = false, className = 'bk-bld-drawer' } = {}) {
    const inner = h('div', { class: 'bk-setup-extra-body' });
    let drawn = false;
    const fill = () => {
        if (drawn) return;
        drawn = true;
        inner.append(...body().filter(Boolean));
    };
    const node = h('details', { class: `bk-setup-extra ${className}`, ontoggle: () => { if (node.open) fill(); } }, [
        h('summary', { class: 'bk-setup-extra-summary' }, [h('span', { text: label })]), inner,
    ]);
    if (open) {
        fill();
        node.open = true;
    }
    return node;
}

/** Closed over what a player should not see yet, unless every shutter was asked to stay open. */
export const shutter = (ctx, label, body) => drawer(`Show spoilers: ${label}`, body, { open: ctx.spoilers === true, className: 'bk-bld-drawer bk-bld-shutter' });

/** What each of the five results of a roll says. Only a story written ahead needs them. */
export function resultFields(name, results, set) {
    return RESULTS.map(({ id, label }) => textField({
        name: `${name}.${id}`, label, value: results?.[id] ?? '', max: 280, area: true, onInput: text => set(id, text),
    }).element);
}

const keyOf = effect => (effect.type === 'meter.add' ? ['meter', effect.meter, effect.npc ?? ''].join('|')
    : effect.type === 'fact.reveal' ? `fact|${effect.id}` : effect.type === 'item.add' ? `item|${effect.item?.key}` : '');
const AMOUNTS = pairs(['2', 'Two more'], ['1', 'One more'], ['-1', 'One less'], ['-2', 'Two less']);

/** What an answer, a line or a hearing changes: a meter, a fact learned or an item given. */
export function effectRows(ctx, { name, list, change, add = 'Add a change', max = 6, metersOnly = false }) {
    const { state } = ctx;
    const { meters, bonded } = settings(state);
    const targets = [
        ...meters.flatMap(meter => (meter.role
            ? bonded.map(npc => ({ id: `meter|${meter.id}|${npc}`, label: `${meter.name}: ${nameOf(state, npc)}` }))
            : [{ id: `meter|${meter.id}|`, label: meter.name }])),
        ...(metersOnly ? [] : [
            ...factsOf(state).map(fact => ({ id: `fact|${fact.id}`, label: `Learn: ${fact.label}` })),
            ...itemsOf(state).map(item => ({ id: `item|${item.id}`, label: `Get: ${item.label}` })),
        ]),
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
