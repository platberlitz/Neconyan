import { h, icon, sectionTitle } from '../ui.js';
import { keepLoadedImages, setImageSource } from '../../loaded-images.js';
import { clock } from './clocks.js';
import { peopleHere, worldClock } from './world-status.js';
import { skillLabel, statusLabel, tierLabel } from '../shared/labels.js';

function bar(label, value, kind) {
    const max = Math.max(1, Number(value?.max) || 1);
    const now = Math.max(0, Number(value?.now) || 0);
    const pct = Math.max(0, Math.min(100, Math.round((now / max) * 100)));
    const state = pct <= 25 ? 'critical' : pct <= 55 ? 'low' : 'steady';
    return h('div', { class: 'bk-vital bk-vt-bar', dataset: { bkVital: kind, bkState: state } }, [
        h('div', { class: 'bk-vital-head' }, [
            h('span', { class: 'bk-vt-label' }, [icon(kind === 'health' ? 'fa-heart' : 'fa-bolt'), h('span', { text: label })]),
            h('strong', { class: 'bk-vt-num', text: `${now} / ${max}` }),
        ]),
        h('div', { class: 'bk-bar bk-vt-track', role: 'meter', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': String(max), 'aria-valuenow': String(now) }, [
            h('span', { style: `--bk-fill: ${pct}%` }),
        ]),
    ]);
}

export function secondWinds(sheet, tier, limits = {}) {
    const total = Number(limits.secondWinds ?? sheet.secondWinds) || 0;
    if (!total) return h('p', { class: 'bk-quiet bk-winds-none', text: 'No Second Winds on this tier' });
    const left = Number(sheet.secondWinds) || 0;
    const coins = h('div', { class: 'bk-winds', role: 'img', 'aria-label': `Second Winds: ${left} of ${total} left` });
    for (let i = 0; i < total; i += 1) coins.append(h('span', { class: `bk-token${i < left ? '' : ' is-spent'}` }, [icon('fa-heart')]));
    return h('div', { class: 'bk-winds-row', dataset: { bkWidget: 'second-winds' } }, [h('span', { class: 'bk-quiet', text: 'Second Winds' }), coins]);
}

function personaLine(view) {
    const p = view.persona;
    if (!p?.name) return null;
    const notes = Array.isArray(p.notes) ? p.notes.filter(Boolean).join(', ') : '';
    const text = [p.title, notes].filter(Boolean).join(' · ');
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

function skillList(skills) {
    const rows = Object.entries(skills || {})
        .map(([id, value], index) => ({ id, value: Number(value) || 0, index }))
        .sort((a, b) => b.value - a.value || a.index - b.index);
    if (!rows.length) return null;
    return h('div', { class: 'bk-sheet-skills bk-vt-section' }, [
        sectionTitle('Skills'),
        h('ul', { class: 'bk-skills bk-vt-stats' }, rows.map(row => h('li', { dataset: { bkSkill: row.id, bkTier: row.value >= 3 ? 'high' : row.value <= 0 ? 'low' : 'mid' } }, [
            h('span', { text: skillLabel(row.id) }),
            h('strong', { text: String(row.value) }),
        ]))),
    ]);
}

// A persona sheet's rows load on first use, so campaigns without one fetch nothing more.
let rowsModule = null;
function sheetSkills(sheet, levels, options) {
    if (!sheet.traits) return skillList(sheet.skills);
    if (rowsModule) return rowsModule.sheetRows(sheet, levels, options);
    const host = h('div', { class: 'bk-vt-section', dataset: { bkWidget: 'persona-sheet' } });
    import('./sheet-rows.js').then(mod => {
        rowsModule = mod;
        host.replaceWith(mod.sheetRows(sheet, levels, options));
    }).catch(() => host.replaceWith(skillList(sheet.skills) || ''));
    return host;
}

function attachedLore(view) {
    const lore = view?.frozen?.lore;
    const books = Array.isArray(lore?.books) ? lore.books.filter(Boolean) : [];
    if (!books.length) return null;
    return h('div', { class: 'bk-sheet-lore bk-vt-section', dataset: { bkWidget: 'lorebooks' } }, [
        sectionTitle('Lorebooks'),
        h('div', { class: 'bk-lore-chips' }, books.map(book => h('span', { class: 'bk-chip', 'data-i18n-ignore': 'true', text: book }))),
        h('p', { class: 'bk-quiet bk-lore-note', text: lore.pathfinder ? 'Read-only · Pawthfinder active' : 'Read-only reference' }),
    ]);
}

/** A campaign build's keepsakes: story notes about the character, never inventory, so no rule reads them. */
function keepsakeList(view) {
    const items = Array.isArray(view?.keepsakes) ? view.keepsakes.filter(item => item?.name) : [];
    if (!items.length) return null;
    return h('div', { class: 'bk-vt-section', dataset: { bkWidget: 'keepsakes' } }, [
        sectionTitle('Keepsakes'),
        h('ul', { class: 'bk-inventory bk-vt-inv' }, items.map(item => h('li', { 'data-i18n-ignore': 'true' }, [
            h('span', { class: 'bk-vt-item-name', text: item.mine ? item.name : `${item.name}, carried by ${item.owner}` }),
            item.about ? h('span', { class: 'bk-quiet', text: ` ${item.about}` }) : null,
        ]))),
        h('p', { class: 'bk-quiet bk-lore-note', text: 'Story only: no dice bonus' }),
    ]);
}

const WEB_MODES = [['off', 'Off'], ['auto', 'Auto'], ['always', 'Always']];

function webSearchNote(view, onWebSearchChange = null) {
    const mode = view?.frozen?.webSearch === 'auto' || view?.frozen?.webSearch === 'always' ? view.frozen.webSearch : 'off';
    if (view?.state?.status === 'active' && typeof onWebSearchChange === 'function') {
        return h('div', { class: 'bk-sheet-web bk-vt-section', dataset: { bkWidget: 'web-search' } }, [
            sectionTitle('Web Search'),
            h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'Web Search mode' }, WEB_MODES.map(([id, text]) => h('button', {
                type: 'button',
                class: 'bk-studio-segment',
                'aria-pressed': String(mode === id),
                dataset: { bkWebSearch: id },
                onclick: () => mode !== id && void onWebSearchChange(id),
                text,
            }))),
            h('p', { class: 'bk-quiet bk-lore-note', text: 'Applies across all active and new stories.' }),
        ]);
    }
    if (mode === 'off') return null;
    return h('p', { class: 'bk-quiet bk-sheet-web', dataset: { bkWidget: 'web-search' }, text: `Web Search: ${mode === 'always' ? 'Always on' : 'Auto'}` });
}

export function sheetPanel(view, { kittyless = false, labels = {}, previous = null, people = false, bag = null, onWebSearchChange = null } = {}) {
    const state = view.state;
    const sheet = state.sheet;
    const statuses = sheet.statuses?.length
        ? h('div', { class: 'bk-statuses bk-vt-pills' }, sheet.statuses.map(s => h('span', { class: 'bk-chip bk-vt-cond', text: s.label || statusLabel(s.id) })))
        : h('p', { class: 'bk-quiet', text: 'No conditions.' });
    const scars = sheet.scars?.length ? h('p', { class: 'bk-scars', text: `Scars: ${sheet.scars.length}` }) : null;
    const inventory = sheet.inventory?.length
        ? h('ul', { class: 'bk-inventory bk-vt-inv' }, sheet.inventory.map(item => h('li', {}, [
            h('span', { class: 'bk-vt-item-name', text: item.name }),
            item.bonus ? h('span', { class: 'bk-quiet bk-vt-item-bonus', text: ` +${item.bonus.value} ${skillLabel(item.bonus.skill)}` }) : null,
        ])))
        : h('p', { class: 'bk-quiet', text: 'Nothing carried yet.' });
    const picture = portrait(view);
    const name = h('div', { class: 'bk-name' }, [
        h('strong', { text: sheet.name }),
        personaLine(view),
        h('span', { class: 'bk-quiet bk-vt-tier', text: tierLabel(view.frozen?.tier, { kittyless }) }),
    ]);
    const panel = h('aside', { class: 'bk-side bk-sheet bk-vt', 'aria-label': 'Character sheet' }, [
        picture ? h('div', { class: 'bk-sheet-who bk-vt-hero' }, [picture, name]) : h('div', { class: 'bk-vt-hero' }, [name]),
        h('div', { class: 'bk-vt-card bk-vt-bars' }, [
            bar(labels.health || 'Health', sheet.health, 'health'),
            bar(labels.resolve || 'Resolve', sheet.resolve, 'resolve'),
            h('div', { class: 'bk-vt-meta' }, [
                h('p', { class: 'bk-supplies bk-vt-pill', text: `${labels.supplies || 'Supplies'}: ${sheet.supplies}` }),
                secondWinds(sheet, view.frozen?.tier, view.frozen?.limits),
            ]),
        ]),
        h('div', { class: 'bk-vt-card bk-vt-time-card' }, [
            h('div', { class: 'bk-clocks', dataset: { bkWidget: 'clocks' } }, [
                clock(labels.doom || 'Doom', state.clocks?.doom, 'doom'),
                clock(labels.objective || 'Objective', state.clocks?.objective, 'objective'),
            ]),
            worldClock(view),
        ]),
        h('div', { class: 'bk-sheet-statuses bk-vt-section', dataset: { bkWidget: 'statuses' } }, [sectionTitle('Conditions'), statuses]),
        scars,
        sheetSkills(sheet, state.levels, state.kamige),
        h('div', { class: 'bk-sheet-carried bk-vt-section' }, [sectionTitle('Carried'), bag || inventory]),
        keepsakeList(view),
        attachedLore(view),
        webSearchNote(view, onWebSearchChange),
        people ? peopleHere(view) : null,
    ].filter(Boolean));
    if (previous) keepLoadedImages(previous, panel);
    return panel;
}
