import { button, h, icon } from '../ui.js';

function parseList(text, { splitComma = true, maxItems = 100, maxChars = 40 } = {}) {
    const seen = new Set(), out = [];
    for (const part of String(text ?? '').split(splitComma ? /[\n,;]+/ : /\n+/)) {
        const clean = part.replace(/\s+/g, ' ').trim().slice(0, maxChars);
        if (!clean || seen.has(clean.toLowerCase())) continue;
        seen.add(clean.toLowerCase());
        out.push(clean);
        if (out.length >= maxItems) break;
    }
    return out;
}

export function normaliseProseUi(input) {
    const s = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
    return {
        directorStyle: s.directorStyle === 'minimal' ? 'minimal' : 'standard',
        styleBudget: ['auto', 'compact', 'full'].includes(s.styleBudget) ? s.styleBudget : 'auto',
        groundedRules: ['auto', 'on', 'off'].includes(s.groundedRules) ? s.groundedRules : 'auto',
        groundedInline: s.groundedInline === true,
        banDefaultNames: s.banDefaultNames !== false,
        banExtendedNames: s.banExtendedNames !== false,
        extraBannedNames: Array.isArray(s.extraBannedNames) ? s.extraBannedNames.slice(0, 100) : [],
        allowNames: Array.isArray(s.allowNames) ? s.allowNames.slice(0, 50) : [],
        extraBannedPhrases: Array.isArray(s.extraBannedPhrases) ? s.extraBannedPhrases.slice(0, 40) : [],
        polishMode: ['auto', 'off', 'proofreader', 'dialogue', 'both'].includes(s.polishMode) ? s.polishMode : 'auto',
    };
}

const polishFlagsFor = (m, orch = 'swift') => {
    const r = m === 'auto' ? (orch === 'careful' ? 'proofreader' : 'off') : m;
    return { proofreader: r === 'proofreader' || r === 'both', dialogue: r === 'dialogue' || r === 'both', isAuto: m === 'auto' };
};
const polishModeFromFlags = (p, d) => (p && d ? 'both' : p ? 'proofreader' : d ? 'dialogue' : 'off');
const snap = v => ({ ...v, extraBannedNames: [...v.extraBannedNames], allowNames: [...v.allowNames], extraBannedPhrases: [...v.extraBannedPhrases] });

export function createProseControls({ initial = null, orchestration = 'swift', readOnly = false, compact = false, idPrefix = 'bk-prose', saveLabel = '', onChange = null, onSave = null } = {}) {
    let value = normaliseProseUi(initial);
    const status = h('p', { class: 'bk-quiet bk-studio-note', role: 'status', 'aria-live': 'polite' });
    const notify = () => onChange?.(snap(value));

    async function persist(next, notice = '') {
        value = normaliseProseUi(next);
        syncUi();
        notify();
        if (typeof onSave !== 'function') return;
        status.textContent = 'Saving...';
        try {
            status.textContent = (await onSave(snap(value))) || notice || 'Prose settings saved.';
        } catch (err) {
            status.textContent = err?.message || 'Prose settings could not be saved.';
        }
    }

    const toggle = (key, flip) => h('button', {
        type: 'button', class: 'bk-studio-flag bk-prose-toggle', role: 'switch', id: `${idPrefix}-${key}`,
        dataset: { bkProseToggle: key }, disabled: readOnly,
        onclick: () => { const f = polishFlagsFor(value.polishMode, orchestration); void persist({ ...value, polishMode: flip(f) }); },
    }, [h('span', { class: 'bk-studio-flag-knob', 'aria-hidden': 'true' }), h('span', { class: 'bk-prose-toggle-state' })]);

    const proofBtn = toggle('proofreader', f => polishModeFromFlags(!f.proofreader, f.dialogue));
    const dialogueBtn = toggle('dialogue', f => polishModeFromFlags(f.proofreader, !f.dialogue));
    const groundedInlineBtn = h('button', {
        type: 'button', class: 'bk-studio-flag bk-prose-toggle', role: 'switch', id: `${idPrefix}-grounded-inline`,
        dataset: { bkProseToggle: 'groundedInline' }, disabled: readOnly,
        onclick: () => void persist({ ...value, groundedInline: !value.groundedInline }),
    }, [h('span', { class: 'bk-studio-flag-knob', 'aria-hidden': 'true' }), h('span', { class: 'bk-prose-toggle-state' })]);
    const polishHint = h('p', { class: 'bk-quiet bk-studio-note' });

    const segs = (opts, attr, key) => opts.map(o => h('button', {
        type: 'button', class: 'bk-studio-segment', dataset: { [attr]: o.id }, disabled: readOnly,
        onclick: () => void persist({ ...value, [key]: o.id }), text: o.label,
    }));
    const directorButtons = segs([{ id: 'standard', label: 'Standard prose' }, { id: 'minimal', label: 'Minimal' }], 'bkProseDirector', 'directorStyle');
    const groundedButtons = segs([{ id: 'auto', label: 'Auto' }, { id: 'on', label: 'On' }, { id: 'off', label: 'Off' }], 'bkProseGrounded', 'groundedRules');

    const chk = (id, key) => h('input', { type: 'checkbox', id: `${idPrefix}-${id}`, class: 'bk-accept-box', disabled: readOnly, onchange: e => void persist({ ...value, [key]: Boolean(e.target.checked) }) });
    const banDefaultBox = chk('ban-default', 'banDefaultNames');
    const banExtendedBox = chk('ban-extended', 'banExtendedNames');

    const area = (id, ph, key, opts) => h('textarea', {
        id: `${idPrefix}-${id}`, class: 'bk-custom-prompt-input bk-prose-textarea', rows: 2, disabled: readOnly, placeholder: ph,
        oninput: e => { value = { ...value, [key]: parseList(e.target.value, opts) }; notify(); },
    });
    const extraNamesInput = area('extra-names', 'One name per line or comma-separated (e.g. Draven, Sterling)', 'extraBannedNames', { splitComma: true, maxItems: 100, maxChars: 40 });
    const allowNamesInput = area('allow-names', 'Names to keep even if on a ban list (your character and cast are always allowed)', 'allowNames', { splitComma: true, maxItems: 50, maxChars: 40 });
    const extraPhrasesInput = area('extra-phrases', 'One banned phrase per line', 'extraBannedPhrases', { splitComma: false, maxItems: 40, maxChars: 80 });

    const saveListsBtn = typeof onSave === 'function' && !readOnly
        ? button(saveLabel || 'Save prose and ban lists', { variant: 'menu', iconName: 'fa-floppy-disk', className: 'bk-prose-save', onclick: () => void persist(value, 'Prose and ban lists saved.') })
        : null;

    function syncUi() {
        const f = polishFlagsFor(value.polishMode, orchestration);
        proofBtn.setAttribute('aria-checked', String(f.proofreader));
        proofBtn.querySelector('.bk-prose-toggle-state').textContent = f.proofreader ? 'On' : 'Off';
        dialogueBtn.setAttribute('aria-checked', String(f.dialogue));
        dialogueBtn.querySelector('.bk-prose-toggle-state').textContent = f.dialogue ? 'On' : 'Off';
        groundedInlineBtn.setAttribute('aria-checked', String(value.groundedInline));
        groundedInlineBtn.querySelector('.bk-prose-toggle-state').textContent = value.groundedInline ? 'On' : 'Off';
        polishHint.textContent = f.isAuto
            ? 'Default: Off on Swift, Proofreader On on Careful. Every rewrite is checked against the rules so rolls and outcomes never shift.'
            : 'Custom override active. Every rewrite is checked against the rules so rolls and outcomes never shift.';
        for (const b of directorButtons) b.setAttribute('aria-pressed', String(b.dataset.bkProseDirector === value.directorStyle));
        for (const b of groundedButtons) b.setAttribute('aria-pressed', String(b.dataset.bkProseGrounded === value.groundedRules));
        banDefaultBox.checked = value.banDefaultNames;
        banExtendedBox.checked = value.banExtendedNames;
        if (document.activeElement !== extraNamesInput) extraNamesInput.value = value.extraBannedNames.join(', ');
        if (document.activeElement !== allowNamesInput) allowNamesInput.value = value.allowNames.join(', ');
        if (document.activeElement !== extraPhrasesInput) extraPhrasesInput.value = value.extraBannedPhrases.join('\n');
    }

    const field = (id, label, ctrl, note = '', bkField = '') => h('div', { class: 'bk-studio-field', ...(bkField ? { dataset: { bkField } } : {}) }, [
        h('label', { class: 'bk-studio-label', for: `${idPrefix}-${id}`, text: label }), ctrl,
        note ? h('p', { class: 'bk-quiet bk-studio-note', text: note }) : null,
    ]);
    const polishSection = h('div', { class: 'bk-prose-polish-grid' }, [
        field('grounded-inline', 'Grounded Prose (inline)', groundedInlineBtn, 'Sent in the prompt on the first draft (no extra pass). Can run with Proofreader.', 'prose.groundedInline'),
        field('proofreader', 'Proofreader pass', proofBtn, 'Tightens prose clichés and stock reactions while preserving dialogue function.', 'prose.proofreader'),
        field('dialogue', 'Dialogue Humaniser pass', dialogueBtn, 'Sharpens spoken lines so characters sound distinct and unscripted.', 'prose.dialogue'),
        polishHint,
    ]);
    const bansBody = h('div', { class: 'bk-prose-bans' }, [
        h('div', { class: 'bk-studio-field' }, [h('span', { class: 'bk-studio-label', text: 'Prose direction' }), h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'Prose direction' }, directorButtons)]),
        h('div', { class: 'bk-studio-field' }, [h('span', { class: 'bk-studio-label', text: 'Grounded Prose Rules' }), h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'Grounded Prose Rules' }, groundedButtons)]),
        h('label', { class: 'bk-accept', for: `${idPrefix}-ban-default` }, [banDefaultBox, h('span', { text: 'Ban 55 common names' })]),
        h('label', { class: 'bk-accept', for: `${idPrefix}-ban-extended` }, [banExtendedBox, h('span', { text: 'Ban 35 extended common names (on by default)' })]),
        field('extra-names', 'Custom banned names', extraNamesInput),
        field('allow-names', 'Allowed names (exceptions)', allowNamesInput),
        field('extra-phrases', 'Custom banned phrases', extraPhrasesInput),
        saveListsBtn ? h('div', { class: 'bk-prose-actions' }, [saveListsBtn]) : null,
        status,
    ]);
    const element = h('div', { class: 'bk-prose-controls', dataset: { bkProseControls: 'true' } }, [
        polishSection,
        compact ? h('details', { class: 'bk-setup-extra bk-prose-extra' }, [
            h('summary', { class: 'bk-setup-extra-summary' }, [h('span', { text: 'Prose style and banned names (90 on by default)' }), icon('fa-chevron-down')]),
            h('div', { class: 'bk-setup-extra-body' }, [bansBody]),
        ]) : bansBody,
    ]);

    syncUi();
    return { element, value: () => snap(value), set(next) { value = normaliseProseUi(next); syncUi(); } };
}
