import { h, icon, sectionTitle } from '../ui.js';
import { keepLoadedImages, setImageSource } from '../../loaded-images.js';
import { clock } from './clocks.js';
import { peopleHere, worldClock } from './world-status.js';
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
    return h('div', { class: 'bk-winds-row', dataset: { bkWidget: 'second-winds' } }, [h('span', { class: 'bk-quiet', text: 'Second Winds' }), coins]);
}

function personaLine(view) {
    const persona = view.persona;
    if (!persona?.name) return null;
    const notes = Array.isArray(persona.notes) ? persona.notes.filter(Boolean).join(', ') : '';
    const text = [persona.title, notes].filter(Boolean).join(' · ');
    return text ? h('span', { class: 'bk-quiet bk-sheet-persona', 'data-i18n-ignore': 'true', text }) : null;
}

function portrait(view) {
    const url = view.persona?.portraitUrl;
    if (!url) return null;
    const image = h('img', {
        class: 'bk-sheet-portrait',
        alt: `${view.state?.sheet?.name || view.persona.name}'s portrait`,
        decoding: 'async',
        draggable: 'false',
        dataset: { bkPortraitFrom: view.persona.portraitFrom === 'note' ? 'note' : 'persona' },
    });
    setImageSource(image, url);
    return image;
}

// Skill ratings in the tally voice, strongest first.
function skillList(skills) {
    const rows = Object.entries(skills || {})
        .map(([id, value], index) => ({ id, value: Number(value) || 0, index }))
        .sort((a, b) => b.value - a.value || a.index - b.index);
    if (!rows.length) return null;
    return h('div', { class: 'bk-sheet-skills' }, [
        sectionTitle('Skills'),
        h('ul', { class: 'bk-skills' }, rows.map(row => h('li', { dataset: { bkSkill: row.id } }, [
            h('span', { text: skillLabel(row.id) }),
            h('strong', { text: String(row.value) }),
        ]))),
    ]);
}

function attachedLore(view) {
    const lore = view?.frozen?.lore;
    const books = Array.isArray(lore?.books) ? lore.books.filter(Boolean) : [];
    if (!books.length) return null;
    return h('div', { class: 'bk-sheet-lore', dataset: { bkWidget: 'lorebooks' } }, [
        sectionTitle('Lorebooks'),
        h('div', { class: 'bk-lore-chips' }, books.map(book => h('span', {
            class: 'bk-chip',
            'data-i18n-ignore': 'true',
            text: book,
        }))),
        h('p', {
            class: 'bk-quiet bk-lore-note',
            text: lore.pathfinder ? 'Read-only · Pawthfinder active' : 'Read-only reference',
        }),
    ]);
}

function webSearchNote(view) {
    const mode = view?.frozen?.webSearch;
    if (mode !== 'auto' && mode !== 'always') return null;
    const label = mode === 'always' ? 'Always on' : 'Auto';
    return h('p', { class: 'bk-quiet bk-sheet-web', dataset: { bkWidget: 'web-search' }, text: `Web Search: ${label}` });
}

export function sheetPanel(view, { kittyless = false, labels = {}, previous = null, people = false } = {}) {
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
    const picture = portrait(view);
    const name = h('div', { class: 'bk-name' }, [
        h('strong', { text: sheet.name }),
        personaLine(view),
        h('span', { class: 'bk-quiet', text: tierLabel(view.frozen?.tier, { kittyless }) }),
    ]);
    const panel = h('aside', { class: 'bk-side bk-sheet', 'aria-label': 'Character sheet' }, [
        picture ? h('div', { class: 'bk-sheet-who' }, [picture, name]) : name,
        bar(labels.health || 'Health', sheet.health, 'health'),
        bar(labels.resolve || 'Resolve', sheet.resolve, 'resolve'),
        h('p', { class: 'bk-supplies', text: `${labels.supplies || 'Supplies'}: ${sheet.supplies}` }),
        secondWinds(sheet, view.frozen?.tier, view.frozen?.limits),
        h('div', { class: 'bk-clocks', dataset: { bkWidget: 'clocks' } }, [
            clock(labels.doom || 'Doom', state.clocks?.doom, 'doom'),
            clock(labels.objective || 'Objective', state.clocks?.objective, 'objective'),
        ]),
        worldClock(view),
        h('div', { class: 'bk-sheet-statuses', dataset: { bkWidget: 'statuses' } }, [sectionTitle('Conditions'), statuses]),
        scars,
        skillList(sheet.skills),
        h('div', { class: 'bk-sheet-carried' }, [sectionTitle('Carried'), inventory]),
        attachedLore(view),
        webSearchNote(view),
        people ? peopleHere(view) : null,
    ]);
    if (previous) keepLoadedImages(previous, panel);
    return panel;
}
