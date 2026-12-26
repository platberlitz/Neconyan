import { button, h, sectionTitle } from '../ui.js';
import { skillLabel } from '../shared/labels.js';

/* A persona sheet in the sheet panel (plan 8.7), loaded only for campaigns that have one. */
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

// Melee and Ranged are rolled only in fights, so a kamige without them lists Defence with the rest.
const PEACEFUL = [['Utility', ['defence', ...GROUPS[1][1]]], GROUPS[2]];

export function sheetRows(sheet, levels, { fights = true } = {}) {
    const labels = sheet.skillLabels || {};
    const name = id => labels[id] || skillLabel(id);
    return h('div', { class: 'bk-sheet-skills bk-vt-section', dataset: { bkWidget: 'persona-sheet' } }, [
        // A campaign without levelling shows no level (plan 9.9).
        sectionTitle(levels ? `Level ${Number(sheet.level) || 1}` : 'Attributes and skills'),
        // Levelling (plan 9.6): the marks towards the next level, and anything waiting.
        levels ? h('p', { class: 'bk-quiet', dataset: { bkWidget: 'level' } }, [
            levels.atCap ? 'The highest level for this campaign' : `${levels.marks} of ${levels.needed} marks to level ${levels.level + 1}`,
            levels.heldPerkSlots > 0 && h('span', { class: 'bk-badge', text: 'Perk slot open' }),
            levels.pendingPowerUpgrades > 0 && button('Upgrade a power', { iconName: 'fa-arrow-up', dataset: { bkPowerUpgrade: 'true' } }),
        ]) : null,
        h('ul', { class: 'bk-vt-stats bk-vt-attrs', 'aria-label': 'Attributes' }, ATTRS.map(id => {
            const full = id[0].toUpperCase() + id.slice(1);
            const value = `${Number(sheet.attributes?.[id]) || 0}/10`;
            return h('li', { title: full, 'aria-label': `${full} ${value}` }, [h('span', { text: full.slice(0, 3) }), h('strong', { text: value })]);
        })),
        ...(fights ? GROUPS : PEACEFUL).map(([title, ids]) => h('div', { class: 'bk-vt-section' }, [
            sectionTitle(title),
            h('ul', { class: 'bk-vt-inv bk-vt-twin' }, ids.map(id => h('li', { dataset: { bkSkill: id } }, [
                h('span', { text: name(id), 'data-i18n-ignore': labels[id] ? 'true' : null }),
                h('span', { text: `${sheet.ratings?.[id] ?? 0} ${sheet.scale?.[id] || ''}`.trim() }),
                ...(sheet.specialities || []).filter(entry => entry.parent === id).map(entry => h('span', { class: 'bk-quiet', 'data-i18n-ignore': 'true', text: `${entry.name}: ${entry.rule}` })),
            ]))),
        ])),
        entryList('Traits', sheet.traits),
        entryList('Perks', sheet.perks),
        entryList('Weaknesses', sheet.weaknesses),
    ]);
}
