import { h, sectionTitle } from '../ui.js';
import { skillLabel } from '../shared/labels.js';

/* A persona sheet in the sheet panel (plan 8.7), loaded only for campaigns that have one:
   attributes, the rating each roll is made against with its scale word, specialities under
   their skill, and traits, perks and weaknesses with their rules in plain words. */
const ATTRS = ['strength', 'perception', 'endurance', 'presence', 'intelligence', 'agility', 'luck'];
const GROUPS = [['Combat', ['melee', 'ranged', 'defence']], ['Utility', ['athletics', 'stealth', 'survival', 'tinker', 'lore', 'notice']], ['Social', ['persuade', 'deceive', 'intimidate']]];

function entryList(title, entries) {
    if (!entries?.length) return null;
    return h('details', { class: 'bk-setup-extra', dataset: { bkSheetGroup: title.toLowerCase() } }, [
        h('summary', { class: 'bk-setup-extra-summary', text: `${title} (${entries.length})` }),
        h('ul', { class: 'bk-vt-inv bk-setup-extra-body' }, entries.map(entry => h('li', { 'data-i18n-ignore': 'true' }, [
            h('span', { class: 'bk-vt-item-name', text: entry.name }),
            h('span', { class: 'bk-quiet', text: [entry.sentence, `(${entry.rule})`].filter(Boolean).join(' ') }),
        ]))),
    ]);
}

export function sheetRows(sheet) {
    const labels = sheet.skillLabels || {};
    const name = id => labels[id] || skillLabel(id);
    return h('div', { class: 'bk-sheet-skills bk-vt-section', dataset: { bkWidget: 'persona-sheet' } }, [
        sectionTitle(`Level ${Number(sheet.level) || 1}`),
        h('ul', { class: 'bk-skills bk-vt-stats', 'aria-label': 'Attributes' }, ATTRS.map(id => h('li', {}, [
            h('span', { text: id[0].toUpperCase() + id.slice(1) }),
            h('strong', { text: `${Number(sheet.attributes?.[id]) || 0}/10` }),
        ]))),
        ...GROUPS.map(([title, ids]) => h('div', { class: 'bk-vt-section' }, [
            sectionTitle(title),
            h('ul', { class: 'bk-vt-inv' }, ids.flatMap(id => [
                h('li', { dataset: { bkSkill: id } }, [
                    h('span', { text: name(id), 'data-i18n-ignore': labels[id] ? 'true' : null }),
                    h('span', { text: `${sheet.ratings?.[id] ?? 0} ${sheet.scale?.[id] || ''}`.trim() }),
                ]),
                ...(sheet.specialities || []).filter(entry => entry.parent === id).map(entry => h('li', { class: 'bk-quiet', 'data-i18n-ignore': 'true' }, [
                    h('span', { text: `\u00a0\u00a0${entry.name}` }),
                    h('span', { text: entry.rule }),
                ])),
            ])),
        ])),
        entryList('Traits', sheet.traits),
        entryList('Perks', sheet.perks),
        entryList('Weaknesses', sheet.weaknesses),
    ]);
}
