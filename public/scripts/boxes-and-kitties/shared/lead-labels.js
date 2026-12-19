import { costsLine } from './labels.js';

export const HINT_ORDER = ['nudge', 'pointer', 'answer'];
export const LEVELS = { nudge: 'Nudge', pointer: 'Pointer', answer: 'Answer' };
export const HINT_ERRORS = {
    adventure_off: 'This campaign has no adventure rules.',
    not_settled: 'Wait for the table to settle.',
    stale_seq: 'The table moved on. Ask again.',
    no_lead: 'You have not found that lead yet.',
    lead_solved: 'That lead is already solved.',
    no_more_hints: 'You have every hint for this step.',
    hint_not_offered: 'No more hints on this difficulty.',
    hint_unaffordable: 'Not enough Resolve to spare.',
    campaign_sealed: 'This campaign has ended.',
};
const SETTLED = ['awaiting-choice', 'awaiting-advance'];

/** The price shown before paying, e.g. 'Pointer: costs 1 Resolve'. */
export function priceLabel(next) {
    const level = LEVELS[next?.level] || 'Hint';
    return next?.free || !next?.costs?.length ? `${level}: free` : `${level}: costs ${costsLine(next.costs)}`;
}

/** Why no hint can be bought now, or '' when one can. */
export function hintBlock(lead, state) {
    const next = lead.nextHint;
    if (!next) return HINT_ERRORS[lead.hints?.[0]?.texts?.length > 2 ? 'no_more_hints' : 'hint_not_offered'];
    if (!SETTLED.includes(state?.phase) || state.pending) return HINT_ERRORS.not_settled;
    const resolve = next.costs.reduce((sum, cost) => sum + (cost.type === 'resolve' ? cost.value : 0), 0);
    return resolve < 0 && (state.sheet?.resolve?.now || 0) + resolve <= 0 ? HINT_ERRORS.hint_unaffordable : '';
}
