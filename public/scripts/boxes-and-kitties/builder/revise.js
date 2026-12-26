// Revising one part (plan 1.7): 'Ask for a change' with chips or 'Write this part again', and a waiting
// suggestion with 'Use suggestion' and 'Discard'. One written while the player changed the part needs a
// second press before it replaces anything; a locked part takes none.

import { button, h } from '../ui.js';
import { fieldId, pair } from './fields.js';

export const CHIPS = Object.freeze([['darker', 'Darker'], ['funnier', 'Funnier'], ['more-detail', 'More detail'], ['rename', 'Rename'], ['tie-to-character', 'Tie it to my character']]);

/** A part's words as plain lines, for reading a suggestion. */
export function readable(value, depth = 0) {
    if (value === null || typeof value !== 'object') return String(value ?? '').trim();
    return (Array.isArray(value) ? value : Object.values(value)).map(item => readable(item, depth + 1)).filter(Boolean).join(depth ? ' · ' : '\n');
}

export function changeForm(ctx, part, { instruction = '', onAsk }) {
    const id = fieldId('change');
    const text = h('textarea', { id, class: 'text_pole bk-input bk-scn-textarea', rows: '3', maxlength: '2000', dataset: { bkBldChange: part } });
    let chip = null;
    const ask = extra => {
        onAsk();
        return ctx.jobs?.run('revise', { parts: [part], ...extra });
    };
    const chips = CHIPS.map(([value, label]) => h('button', { type: 'button', class: 'bk-bld-pick', 'aria-pressed': 'false', dataset: { bkChip: value }, text: label, onclick: () => {
        chip = chip === value ? null : value;
        for (const node of chips) node.setAttribute('aria-pressed', String(node.dataset.bkChip === chip));
    } }));
    text.value = instruction;
    return h('div', { class: 'bk-bld-revise', role: 'group', 'aria-label': 'Ask for a change' }, [
        h('label', { class: 'bk-field-label', for: id, text: 'What should change?' }),
        text,
        h('div', { class: 'bk-bld-chips', role: 'group', 'aria-label': 'Quick changes' }, chips),
        pair([
            button('Write this part again', { iconName: 'fa-rotate', className: 'bk-bld-again', onclick: () => void ask({ chip: 'write-again' }) }),
            button('Ask for this change', { variant: 'primary', iconName: 'fa-pen', className: 'bk-bld-ask-change', onclick: () => void ask({ ...(text.value.trim() && { instruction: text.value.trim() }), ...(chip && { chip }) }) }),
        ]),
    ]);
}

/** One waiting suggestion; `after` puts focus back on the card once it is used or discarded. */
export function suggestionBox(ctx, proposal, { locked, after }) {
    let confirm = false;
    // A sample opening shows its scene alone; the direction beside it stays as the player wrote it.
    const sample = proposal.id.startsWith('sample-');
    // The game says itself what a sample and polished wording are; other coverage is a model's.
    const own = sample || proposal.id.startsWith('polish-');
    const done = async (...args) => (await ctx.jobs?.act(...args)) && after();
    const use = button('Use suggestion', { variant: 'primary', className: 'bk-bld-use', disabled: locked, onclick: () => {
        // A suggestion over the player's own later words asks a second press.
        if (proposal.stale && !confirm) {
            confirm = true;
            use.lastChild.textContent = proposal.moved ? 'Use it anyway' : 'Replace my changes';
        } else void done('POST', `/proposals/${proposal.id}/accept`, revision => ({ revision, confirmStale: confirm }));
    } });
    return h('section', { class: 'bk-bld-suggest', tabindex: '-1', 'aria-label': 'Generated suggestion', dataset: { bkProposal: proposal.id } }, [
        h('p', { class: 'bk-bld-item-title', text: sample ? ctx.shell?.SAY.sampleTitle || 'Sample opening' : 'Generated suggestion' }),
        h('p', { class: 'bk-bld-suggest-text', 'data-i18n-ignore': 'true', text: sample ? proposal.after?.pinned?.text ?? '' : ctx.shell ? ctx.shell.words(proposal.after, ctx.state.value(proposal.part)) : readable(proposal.after) }),
        proposal.coverage ? h('p', { class: 'bk-quiet bk-bld-note' }, [!sample && 'What changed: ', h('span', { ...(!own && { 'data-i18n-ignore': 'true' }), text: proposal.coverage })]) : null,
        proposal.stale ? h('p', { class: 'bk-bld-note bk-bld-stale', text: proposal.moved ? 'Something this suggestion was written from has changed. Check the suggestion, then use it again.' : 'You changed this part while it was being written' }) : null,
        locked ? h('p', { class: 'bk-bld-note bk-bld-locked-note', text: 'Unlock this part before accepting changes' }) : null,
        pair([button('Discard', { className: 'bk-bld-discard', onclick: () => void done('DELETE', `/proposals/${proposal.id}`) }), use]),
    ]);
}
