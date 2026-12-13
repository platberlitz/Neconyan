import { button, clear, h, sectionTitle } from '../ui.js';
import {
    ALLOWED_LOOK_CLASSES,
    LOOK_CSS_MAX_BYTES,
    compileLookCss,
    normalizeLookStyle,
} from '../shared/look-css.js';

const CSS_SNIPPETS = Object.freeze([
    {
        id: 'bubble-border',
        label: 'Accent bubble border',
        css: '.bk-bubble { border-color: var(--neco-ginger); border-width: 2px; border-style: solid; }',
    },
    {
        id: 'speaker-italic',
        label: 'Italic speaker names',
        css: '.bk-bubble-name { font-style: italic; letter-spacing: 0.04em; }',
    },
    {
        id: 'scene-title',
        label: 'Accent scene title',
        css: '.bk-scene-title { color: var(--neco-ginger); text-transform: uppercase; letter-spacing: 0.06em; }',
    },
]);

function utf8Bytes(text) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
    return text.length;
}

export function createLookEditor({ style, onChange, onSafeBypass, onResetCss }) {
    let current = normalizeLookStyle(style);
    const warningsBox = h('ul', { class: 'bk-look-css-warnings', hidden: true });
    const meter = h('span', { class: 'bk-quiet bk-look-css-meter' });
    const summary = h('p', { class: 'bk-quiet bk-look-css-summary' });

    const toggle = h('button', {
        type: 'button',
        class: 'bk-studio-flag bk-look-css-toggle',
        role: 'switch',
        'aria-checked': current.enabled ? 'true' : 'false',
        'aria-label': 'Enable custom CSS',
        onclick: () => {
            current = { ...current, enabled: !current.enabled };
            syncUi();
            onChange?.(current);
        },
    }, [
        h('span', { class: 'bk-studio-flag-knob', 'aria-hidden': 'true' }),
        h('span', { text: current.enabled ? 'On' : 'Off' }),
    ]);

    const textarea = h('textarea', {
        class: 'bk-look-css-input',
        rows: 7,
        spellcheck: 'false',
        'aria-label': 'Scoped custom CSS',
        placeholder: '.bk-bubble { border-color: var(--neco-ginger); }',
        value: current.css,
        oninput: () => {
            current = { ...current, css: textarea.value };
            syncUi({ preserveTextarea: true });
            onChange?.(current);
        },
    });
    textarea.value = current.css;

    const resetBtn = button('Safe look / Reset CSS', {
        iconName: 'fa-shield-halved',
        className: 'bk-safe-look-reset-btn',
        onclick: () => {
            current = { enabled: false, css: '' };
            syncUi();
            onResetCss?.();
        },
    });

    const bypassBtn = button('Pause CSS now', {
        iconName: 'fa-eye-slash',
        className: 'bk-safe-look-bypass-btn',
        onclick: () => onSafeBypass?.(),
    });

    function insertSnippet(snippet) {
        const prefix = current.css.trim() ? `${current.css.trimEnd()}\n` : '';
        const nextCss = `${prefix}${snippet.css}`;
        if (utf8Bytes(nextCss) > LOOK_CSS_MAX_BYTES) return;
        current = { enabled: true, css: nextCss };
        syncUi();
        onChange?.(current);
    }

    const snippetRow = h('div', { class: 'bk-look-css-snippets' }, CSS_SNIPPETS.map(snippet => h('button', {
        type: 'button',
        class: 'bk-studio-segment bk-look-css-snippet',
        dataset: { bkCssSnippet: snippet.id },
        onclick: () => insertSnippet(snippet),
        text: snippet.label,
    })));

    function syncUi({ preserveTextarea = false } = {}) {
        toggle.setAttribute('aria-checked', current.enabled ? 'true' : 'false');
        const toggleText = toggle.querySelector('span:last-child');
        if (toggleText) toggleText.textContent = current.enabled ? 'On' : 'Off';
        if (!preserveTextarea && textarea.value !== current.css) {
            textarea.value = current.css;
        }
        const compiled = compileLookCss(current.css);
        const bytes = utf8Bytes(current.css);
        meter.textContent = `${bytes} / ${LOOK_CSS_MAX_BYTES} B · ${compiled.ruleCount} ${compiled.ruleCount === 1 ? 'rule' : 'rules'}`;
        if (!current.css.trim()) {
            summary.textContent = 'Custom CSS only styles the play stage and message bubbles. Studio controls, exit buttons, and Safe look stay untouched.';
        } else if (!current.enabled) {
            summary.textContent = 'Custom CSS is saved but turned off. Turn it on when you are ready to preview it.';
        } else {
            summary.textContent = compiled.ruleCount > 0
                ? 'Active inside the preview and play stage. Use Safe look / Reset CSS at any time.'
                : 'No valid rules matched yet. Check the warnings below.';
        }
        clear(warningsBox);
        if (compiled.warnings.length) {
            warningsBox.hidden = false;
            for (const warning of compiled.warnings) {
                warningsBox.append(h('li', { text: warning }));
            }
        } else {
            warningsBox.hidden = true;
        }
        resetBtn.disabled = !current.enabled && !current.css.trim();
        bypassBtn.hidden = !current.enabled || !current.css.trim();
    }

    const classesHint = h('p', {
        class: 'bk-quiet bk-look-css-classes',
        text: `Allowed targets: ${ALLOWED_LOOK_CLASSES.slice(0, 8).join(', ')}`,
    });

    const element = h('section', { class: 'bk-studio-group bk-look-css-section', dataset: { bkGroup: 'custom-css' } }, [
        h('div', { class: 'bk-studio-group-head' }, [
            sectionTitle('Scoped custom CSS'),
            meter,
        ]),
        h('div', { class: 'bk-studio-field bk-look-css-toggle-row' }, [
            h('span', { class: 'bk-studio-label', text: 'Enable custom CSS' }),
            toggle,
            summary,
        ]),
        snippetRow,
        textarea,
        classesHint,
        warningsBox,
        h('div', { class: 'bk-look-css-actions' }, [
            resetBtn,
            bypassBtn,
        ]),
    ]);

    syncUi();

    return {
        element,
        setStyle(next) {
            current = normalizeLookStyle(next);
            syncUi();
        },
    };
}
