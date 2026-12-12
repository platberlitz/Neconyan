// Prose craft, Proofreader, Dialogue Humaniser, and Banned Names controls for
// Setup Step 4 and Table Studio.

import { button, h, icon } from '../ui.js';

export const PROSE_UI_DEFAULTS = Object.freeze({
    directorStyle: 'pura',
    styleBudget: 'auto',
    groundedRules: 'auto',
    banDefaultNames: true,
    banExtendedNames: true,
    extraBannedNames: Object.freeze([]),
    allowNames: Object.freeze([]),
    extraBannedPhrases: Object.freeze([]),
    polishMode: 'auto',
});

function parseList(text, { splitComma = true, maxItems = 100, maxChars = 40 } = {}) {
    const splitter = splitComma ? /[\n,;]+/ : /\n+/;
    const seen = new Set();
    const out = [];
    for (const part of String(text ?? '').split(splitter)) {
        const clean = part.replace(/\s+/g, ' ').trim().slice(0, maxChars);
        if (!clean) continue;
        const key = clean.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
        if (out.length >= maxItems) break;
    }
    return out;
}

export function normaliseProseUi(input) {
    const src = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
    return {
        directorStyle: src.directorStyle === 'minimal' ? 'minimal' : 'pura',
        styleBudget: ['auto', 'compact', 'full'].includes(src.styleBudget) ? src.styleBudget : 'auto',
        groundedRules: ['auto', 'on', 'off'].includes(src.groundedRules) ? src.groundedRules : 'auto',
        banDefaultNames: src.banDefaultNames !== false,
        banExtendedNames: src.banExtendedNames !== false,
        extraBannedNames: Array.isArray(src.extraBannedNames) ? src.extraBannedNames.slice(0, 100) : [],
        allowNames: Array.isArray(src.allowNames) ? src.allowNames.slice(0, 50) : [],
        extraBannedPhrases: Array.isArray(src.extraBannedPhrases) ? src.extraBannedPhrases.slice(0, 40) : [],
        polishMode: ['auto', 'off', 'proofreader', 'dialogue', 'both'].includes(src.polishMode) ? src.polishMode : 'auto',
    };
}

function polishFlagsFor(polishMode, orchestration = 'swift') {
    const resolved = polishMode === 'auto'
        ? (orchestration === 'careful' ? 'proofreader' : 'off')
        : polishMode;
    return {
        proofreader: resolved === 'proofreader' || resolved === 'both',
        dialogue: resolved === 'dialogue' || resolved === 'both',
        isAuto: polishMode === 'auto',
    };
}

function polishModeFromFlags(proofreader, dialogue) {
    if (proofreader && dialogue) return 'both';
    if (proofreader) return 'proofreader';
    if (dialogue) return 'dialogue';
    return 'off';
}

export function createProseControls({
    initial = null,
    orchestration = 'swift',
    readOnly = false,
    compact = false,
    idPrefix = 'bk-prose',
    saveLabel = '',
    onChange = null,
    onSave = null,
} = {}) {
    let value = normaliseProseUi(initial);
    const status = h('p', { class: 'bk-quiet bk-studio-note', role: 'status', 'aria-live': 'polite' });

    function notifyChange() {
        onChange?.({
            ...value,
            extraBannedNames: [...value.extraBannedNames],
            allowNames: [...value.allowNames],
            extraBannedPhrases: [...value.extraBannedPhrases],
        });
    }

    async function persist(nextValue, notice = '') {
        value = normaliseProseUi(nextValue);
        syncUi();
        notifyChange();
        if (typeof onSave === 'function') {
            status.textContent = 'Saving...';
            try {
                const msg = await onSave({
                    ...value,
                    extraBannedNames: [...value.extraBannedNames],
                    allowNames: [...value.allowNames],
                    extraBannedPhrases: [...value.extraBannedPhrases],
                });
                status.textContent = msg || notice || 'Prose settings saved.';
            } catch (error) {
                status.textContent = error?.message || 'Prose settings could not be saved.';
            }
        }
    }

    const proofBtn = h('button', {
        type: 'button',
        class: 'bk-studio-flag bk-prose-toggle',
        role: 'switch',
        id: `${idPrefix}-proofreader`,
        dataset: { bkProseToggle: 'proofreader' },
        disabled: readOnly,
        onclick: () => {
            const flags = polishFlagsFor(value.polishMode, orchestration);
            const nextMode = polishModeFromFlags(!flags.proofreader, flags.dialogue);
            void persist({ ...value, polishMode: nextMode });
        },
    }, [h('span', { class: 'bk-studio-flag-knob', 'aria-hidden': 'true' }), h('span', { class: 'bk-prose-toggle-state' })]);

    const dialogueBtn = h('button', {
        type: 'button',
        class: 'bk-studio-flag bk-prose-toggle',
        role: 'switch',
        id: `${idPrefix}-dialogue`,
        dataset: { bkProseToggle: 'dialogue' },
        disabled: readOnly,
        onclick: () => {
            const flags = polishFlagsFor(value.polishMode, orchestration);
            const nextMode = polishModeFromFlags(flags.proofreader, !flags.dialogue);
            void persist({ ...value, polishMode: nextMode });
        },
    }, [h('span', { class: 'bk-studio-flag-knob', 'aria-hidden': 'true' }), h('span', { class: 'bk-prose-toggle-state' })]);

    const polishHint = h('p', { class: 'bk-quiet bk-studio-note' });

    const directorButtons = [
        { id: 'pura', label: 'Pura Director' },
        { id: 'minimal', label: 'Minimal' },
    ].map(option => h('button', {
        type: 'button',
        class: 'bk-studio-segment',
        dataset: { bkProseDirector: option.id },
        disabled: readOnly,
        onclick: () => void persist({ ...value, directorStyle: option.id }),
        text: option.label,
    }));

    const groundedButtons = [
        { id: 'auto', label: 'Auto' },
        { id: 'on', label: 'On' },
        { id: 'off', label: 'Off' },
    ].map(option => h('button', {
        type: 'button',
        class: 'bk-studio-segment',
        dataset: { bkProseGrounded: option.id },
        disabled: readOnly,
        onclick: () => void persist({ ...value, groundedRules: option.id }),
        text: option.label,
    }));

    const banDefaultBox = h('input', {
        type: 'checkbox',
        id: `${idPrefix}-ban-default`,
        class: 'bk-accept-box',
        disabled: readOnly,
        onchange: event => void persist({ ...value, banDefaultNames: Boolean(event.target.checked) }),
    });

    const banExtendedBox = h('input', {
        type: 'checkbox',
        id: `${idPrefix}-ban-extended`,
        class: 'bk-accept-box',
        disabled: readOnly,
        onchange: event => void persist({ ...value, banExtendedNames: Boolean(event.target.checked) }),
    });

    const extraNamesInput = h('textarea', {
        id: `${idPrefix}-extra-names`,
        class: 'bk-custom-prompt-input bk-prose-textarea',
        rows: 2,
        disabled: readOnly,
        placeholder: 'One name per line or comma-separated (e.g. Draven, Sterling)',
        oninput: event => {
            value = { ...value, extraBannedNames: parseList(event.target.value, { splitComma: true, maxItems: 100, maxChars: 40 }) };
            notifyChange();
        },
    });

    const allowNamesInput = h('textarea', {
        id: `${idPrefix}-allow-names`,
        class: 'bk-custom-prompt-input bk-prose-textarea',
        rows: 2,
        disabled: readOnly,
        placeholder: 'Names to keep even if on a ban list (your character and cast are always allowed)',
        oninput: event => {
            value = { ...value, allowNames: parseList(event.target.value, { splitComma: true, maxItems: 50, maxChars: 40 }) };
            notifyChange();
        },
    });

    const extraPhrasesInput = h('textarea', {
        id: `${idPrefix}-extra-phrases`,
        class: 'bk-custom-prompt-input bk-prose-textarea',
        rows: 2,
        disabled: readOnly,
        placeholder: 'One banned phrase per line',
        oninput: event => {
            value = { ...value, extraBannedPhrases: parseList(event.target.value, { splitComma: false, maxItems: 40, maxChars: 80 }) };
            notifyChange();
        },
    });

    const saveListsBtn = typeof onSave === 'function' && !readOnly
        ? button(saveLabel || 'Save prose and ban lists', {
            variant: 'menu',
            iconName: 'fa-floppy-disk',
            className: 'bk-prose-save',
            onclick: () => void persist(value, 'Prose and ban lists saved.'),
        })
        : null;

    function syncUi() {
        const flags = polishFlagsFor(value.polishMode, orchestration);
        proofBtn.setAttribute('aria-checked', String(flags.proofreader));
        proofBtn.querySelector('.bk-prose-toggle-state').textContent = flags.proofreader ? 'On' : 'Off';
        dialogueBtn.setAttribute('aria-checked', String(flags.dialogue));
        dialogueBtn.querySelector('.bk-prose-toggle-state').textContent = flags.dialogue ? 'On' : 'Off';
        polishHint.textContent = flags.isAuto
            ? 'Default: Off on Swift, Proofreader On on Careful. Every rewrite is checked against the rules so rolls and outcomes never shift.'
            : 'Custom override active. Every rewrite is checked against the rules so rolls and outcomes never shift.';
        for (const btn of directorButtons) {
            btn.setAttribute('aria-pressed', String(btn.dataset.bkProseDirector === value.directorStyle));
        }
        for (const btn of groundedButtons) {
            btn.setAttribute('aria-pressed', String(btn.dataset.bkProseGrounded === value.groundedRules));
        }
        banDefaultBox.checked = value.banDefaultNames;
        banExtendedBox.checked = value.banExtendedNames;
        if (document.activeElement !== extraNamesInput) extraNamesInput.value = value.extraBannedNames.join(', ');
        if (document.activeElement !== allowNamesInput) allowNamesInput.value = value.allowNames.join(', ');
        if (document.activeElement !== extraPhrasesInput) extraPhrasesInput.value = value.extraBannedPhrases.join('\n');
    }

    const polishSection = h('div', { class: 'bk-prose-polish-grid' }, [
        h('div', { class: 'bk-studio-field', dataset: { bkField: 'prose.proofreader' } }, [
            h('label', { class: 'bk-studio-label', for: `${idPrefix}-proofreader`, text: 'Proofreader pass' }),
            proofBtn,
            h('p', { class: 'bk-quiet bk-studio-note', text: 'Tightens prose clichés and stock reactions while preserving dialogue function.' }),
        ]),
        h('div', { class: 'bk-studio-field', dataset: { bkField: 'prose.dialogue' } }, [
            h('label', { class: 'bk-studio-label', for: `${idPrefix}-dialogue`, text: 'Dialogue Humaniser pass' }),
            dialogueBtn,
            h('p', { class: 'bk-quiet bk-studio-note', text: 'Sharpens spoken lines so characters sound distinct and unscripted.' }),
        ]),
        polishHint,
    ]);

    const bansBody = h('div', { class: 'bk-prose-bans' }, [
        h('div', { class: 'bk-studio-field' }, [
            h('span', { class: 'bk-studio-label', text: 'Prose direction' }),
            h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'Prose direction' }, directorButtons),
        ]),
        h('div', { class: 'bk-studio-field' }, [
            h('span', { class: 'bk-studio-label', text: 'Grounded Prose Rules' }),
            h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'Grounded Prose Rules' }, groundedButtons),
        ]),
        h('label', { class: 'bk-accept', for: `${idPrefix}-ban-default` }, [
            banDefaultBox,
            h('span', { text: 'Ban 55 default overused LLM names (Pura list + Mara)' }),
        ]),
        h('label', { class: 'bk-accept', for: `${idPrefix}-ban-extended` }, [
            banExtendedBox,
            h('span', { text: 'Ban 35 extended overused LLM names (on by default)' }),
        ]),
        h('div', { class: 'bk-studio-field' }, [
            h('label', { class: 'bk-studio-label', for: `${idPrefix}-extra-names`, text: 'Custom banned names' }),
            extraNamesInput,
        ]),
        h('div', { class: 'bk-studio-field' }, [
            h('label', { class: 'bk-studio-label', for: `${idPrefix}-allow-names`, text: 'Allowed names (exceptions)' }),
            allowNamesInput,
        ]),
        h('div', { class: 'bk-studio-field' }, [
            h('label', { class: 'bk-studio-label', for: `${idPrefix}-extra-phrases`, text: 'Custom banned phrases' }),
            extraPhrasesInput,
        ]),
        saveListsBtn ? h('div', { class: 'bk-prose-actions' }, [saveListsBtn]) : null,
        status,
    ]);

    const element = h('div', { class: 'bk-prose-controls', dataset: { bkProseControls: 'true' } }, [
        polishSection,
        compact
            ? h('details', { class: 'bk-setup-extra bk-prose-extra' }, [
                h('summary', { class: 'bk-setup-extra-summary' }, [
                    h('span', { text: 'Prose style and banned names (90 on by default)' }),
                    icon('fa-chevron-down'),
                ]),
                h('div', { class: 'bk-setup-extra-body' }, [bansBody]),
            ])
            : bansBody,
    ]);

    syncUi();

    return {
        element,
        value: () => ({
            ...value,
            extraBannedNames: [...value.extraBannedNames],
            allowNames: [...value.allowNames],
            extraBannedPhrases: [...value.extraBannedPhrases],
        }),
        set(next) {
            value = normaliseProseUi(next);
            syncUi();
        },
    };
}
