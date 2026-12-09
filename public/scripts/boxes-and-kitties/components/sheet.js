import { h, icon, sectionTitle } from '../ui.js';
import { clock } from './clocks.js';
import { skillLabel, statusLabel, tierLabel } from '../shared/labels.js';

function bar(label, value, kind) {
    const max = Math.max(1, Number(value?.max) || 1);
    const now = Math.max(0, Number(value?.now) || 0);
    return h('div', { class: 'bk-vital', dataset: { bkVital: kind } }, [
        h('div', { class: 'bk-vital-head' }, [h('span', { text: label }), h('strong', { text: `${now} / ${max}` })]),
        h('div', { class: 'bk-bar', role: 'meter', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': String(max), 'aria-valuenow': String(now) }, [
            h('span', { style: `--bk-fill: ${Math.round((now / max) * 100)}%` }),
        ]),
    ]);
}

export function secondWinds(sheet, tier, limits = {}) {
    const total = Number(limits.secondWinds ?? sheet.secondWinds) || 0;
    if (!total) return h('p', { class: 'bk-quiet bk-winds-none', text: 'No Second Winds on this tier' });
    const left = Number(sheet.secondWinds) || 0;
    const coins = h('div', { class: 'bk-winds', role: 'img', 'aria-label': `Second Winds: ${left} of ${total} left` });
    for (let index = 0; index < total; index += 1) {
        coins.append(h('span', { class: `bk-token${index < left ? '' : ' is-spent'}` }, [icon('fa-heart')]));
    }
    return h('div', { class: 'bk-winds-row' }, [h('span', { class: 'bk-quiet', text: 'Second Winds' }), coins]);
}

export function sheetPanel(view, { kittyless = false, labels = {} } = {}) {
    const state = view.state;
    const sheet = state.sheet;
    const statuses = sheet.statuses?.length
        ? h('div', { class: 'bk-statuses' }, sheet.statuses.map(status => h('span', { class: 'bk-chip', text: status.label || statusLabel(status.id) })))
        : h('p', { class: 'bk-quiet', text: 'No conditions.' });
    const scars = sheet.scars?.length
        ? h('p', { class: 'bk-scars', text: `Scars: ${sheet.scars.length}` })
        : null;
    const inventory = sheet.inventory?.length
        ? h('ul', { class: 'bk-inventory' }, sheet.inventory.map(item => h('li', {}, [
            h('span', { text: item.name }),
            item.bonus ? h('span', { class: 'bk-quiet', text: ` +${item.bonus.value} ${skillLabel(item.bonus.skill)}` }) : null,
        ])))
        : h('p', { class: 'bk-quiet', text: 'Nothing carried yet.' });
    return h('aside', { class: 'bk-side bk-sheet', 'aria-label': 'Character sheet' }, [
        h('div', { class: 'bk-name' }, [
            h('strong', { text: sheet.name }),
            h('span', { class: 'bk-quiet', text: tierLabel(view.frozen?.tier, { kittyless }) }),
        ]),
        bar(labels.health || 'Health', sheet.health, 'health'),
        bar(labels.resolve || 'Resolve', sheet.resolve, 'resolve'),
        h('p', { class: 'bk-supplies', text: `${labels.supplies || 'Supplies'}: ${sheet.supplies}` }),
        secondWinds(sheet, view.frozen?.tier, view.frozen?.limits),
        h('div', { class: 'bk-clocks' }, [
            clock(labels.doom || 'Doom', state.clocks?.doom, 'doom'),
            clock(labels.objective || 'Objective', state.clocks?.objective, 'objective'),
        ]),
        sectionTitle('Conditions'),
        statuses,
        scars,
        sectionTitle('Carried'),
        inventory,
    ]);
}
