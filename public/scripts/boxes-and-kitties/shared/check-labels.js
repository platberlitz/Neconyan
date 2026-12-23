/* Words for a recorded check. The server sends the numbers; this file only names them. */
import { bandLabel, statusLabel } from './core-labels.js';
import { tierLabel, titleCase } from './hall-labels.js';

const FIXED = Object.freeze({
    assist: 'Assist',
    coordinate: 'Coordinated',
    escalation: 'Escalation',
    'callout:penalty': 'Call-out',
    'cap:situational': 'Bonus cap',
});

export function modifierLabel(source, { kittyless = false, items = null } = {}) {
    const text = String(source || '');
    if (FIXED[text]) return FIXED[text];
    const at = text.indexOf(':');
    const kind = at > 0 ? text.slice(0, at) : text;
    const id = at > 0 ? text.slice(at + 1) : '';
    if (kind === 'band') return bandLabel(id);
    if (kind === 'tier') return tierLabel(id, { kittyless });
    if (kind === 'status' || kind === 'battle') return statusLabel(id);
    if (kind === 'against') return `Foe ${statusLabel(id).toLowerCase()}`;
    if (kind === 'item') return items?.[id] || 'Item';
    return titleCase(text);
}

const signed = value => (value < 0 ? `-${Math.abs(value)}` : `+${value}`);

// A persona sheet entry is named by the server: 'Ghost', 'Shaky'.
const SHEET_SOURCE = /^(speciality|perk|weakness|trait):/;

export function chipText(mod, options) {
    const named = SHEET_SOURCE.test(String(mod?.source || '')) && typeof mod?.label === 'string' && mod.label ? mod.label : '';
    return `${signed(Number(mod?.value) || 0)} ${named || modifierLabel(mod?.source, options)}`;
}

export const targetLine = check => `Roll ${check.target} or under`;

export function marginLine(check) {
    const margin = Number(check?.margin) || 0;
    if (margin === 0) return 'Right on the target';
    return margin > 0 ? `Under by ${margin}` : `Over by ${-margin}`;
}

export function rollFace(roll) {
    return String(Math.trunc(Number(roll)) || 0).padStart(2, '0');
}
