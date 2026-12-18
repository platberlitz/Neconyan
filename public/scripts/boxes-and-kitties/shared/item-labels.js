import { skillLabel } from './labels.js';

export const VERB_LABELS = Object.freeze({ use: 'Use', combine: 'Combine', show: 'Show', give: 'Give' });

const KIND_ICONS = Object.freeze({
    remedy: 'fa-heart-pulse',
    primer: 'fa-bolt',
    luck: 'fa-dice',
    ward: 'fa-shield-halved',
    insight: 'fa-lightbulb',
    gift: 'fa-cookie-bite',
    shortcut: 'fa-route',
    tool: 'fa-wrench',
    key: 'fa-key',
});

const EFFECTS = Object.freeze({
    'heal-8': 'Restores 8 Health',
    'steady-3': 'Restores 3 Resolve',
    'supplies-2': 'Adds 2 Supplies',
    'boost-15': '+15 on your next check',
    'cure:bleeding': 'Stops bleeding',
    'cure:poisoned': 'Cures poison',
    'cure:frightened': 'Calms fear',
    'luck-die': 'Edge on your next check: roll twice, keep the lower',
    'ward-1': 'Stops the next Doom from lost time or being seen',
    'insight-1': 'Reveals a hidden fact',
    gift: 'Give it to someone to win them over',
    'shortcut-1': 'Moves the goal one step closer, once an act',
});

const GROUPS = Object.freeze({ combat: 'fighting', utility: 'practical', social: 'talking' });

export const kindIcon = kind => KIND_ICONS[kind] || 'fa-cube';

export function itemEffect(item, kind) {
    const consumable = String(item?.consumable || '');
    if (EFFECTS[consumable]) return EFFECTS[consumable];
    const focus = /^focus-10:(\w+)$/.exec(consumable);
    if (focus) return `+10 on your next two ${GROUPS[focus[1]] || focus[1]} checks`;
    if (item?.bonus?.skill) return `+${item.bonus.value} ${skillLabel(item.bonus.skill)} when a check fits it`;
    if (kind === 'key') return 'A key item: show it or use it on something';
    return 'Something you carry';
}

export const usesLabel = uses => (Number.isInteger(uses) && uses > 1 ? `x${uses}` : '');
