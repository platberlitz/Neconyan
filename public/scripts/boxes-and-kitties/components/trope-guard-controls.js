import {
    TROPE_GUARD_LIST_MAX_CHARS,
    TROPE_GUARD_PRESETS,
    hasTropeGuardTag,
    parseTropeGuardTags,
    toggleTropeGuardTag,
} from '../../extensions/in-chat-agents/companion/companion-shared.js';
import { button, h } from '../ui.js';
import { rebase, same } from './settings-patch.js';

export const TROPE_GUARD_UI_DEFAULTS = Object.freeze({
    enabled: false,
    tropes: [],
    mode: 'prevent-and-check',
    autoRewrite: false,
    showCard: true,
});

export function normaliseTropeGuardUi(value) {
    const raw = (value && typeof value === 'object') ? value : {};
    const tropes = Array.isArray(raw.tropes)
        ? parseTropeGuardTags(raw.tropes.join('\n'))
        : typeof raw.tropes === 'string'
            ? parseTropeGuardTags(raw.tropes)
            : [];
    return {
        enabled: raw.enabled === true,
        tropes,
        mode: raw.mode === 'prevent' ? 'prevent' : 'prevent-and-check',
        autoRewrite: raw.autoRewrite === true,
        showCard: raw.showCard !== false,
    };
}

export function createTropeGuardControls({
    value = TROPE_GUARD_UI_DEFAULTS,
    readOnly = false,
    onChange,
    onSave,
    saveLabel = 'Save Trope Guard',
} = {}) {
    let current = normaliseTropeGuardUi(value);
    let saved = current;
    // What came in from outside while a save was running.
    let waiting = null;
    let busy = false;

    const status = h('span', { class: 'bk-muted', role: 'status' });

    const enabledBox = h('input', {
        type: 'checkbox',
        class: 'bk-tg-enabled-input',
        checked: current.enabled ? '' : null,
    });

    const modeSelect = h('select', { class: 'bk-select bk-tg-mode-select' }, [
        h('option', { value: 'prevent-and-check', text: 'Prevent before writing + Verdict card' }),
        h('option', { value: 'prevent', text: 'Prevent before writing only' }),
    ]);
    modeSelect.value = current.mode;

    const showCardBox = h('input', {
        type: 'checkbox',
        class: 'bk-tg-card-input',
        checked: current.showCard ? '' : null,
    });

    const autoRewriteBox = h('input', {
        type: 'checkbox',
        class: 'bk-tg-rewrite-input',
        checked: current.autoRewrite ? '' : null,
    });

    const tropesArea = h('textarea', {
        class: 'bk-textarea bk-tg-list-input',
        rows: '4',
        maxlength: String(TROPE_GUARD_LIST_MAX_CHARS),
        placeholder: 'One trope per line',
        value: current.tropes.join('\n'),
    });

    const countNote = h('span', { class: 'bk-muted bk-tg-count' });

    const presetButtons = new Map();
    const presetsWrap = h('div', { class: 'bk-tg-presets' }, [
        h('span', { class: 'bk-tg-presets-label', text: 'Quick add to' }),
        h('div', { class: 'bk-tg-preset-chips' }, TROPE_GUARD_PRESETS.map(preset => {
            const btn = button(preset, {
                variant: 'menu',
                className: 'bk-tg-preset-chip',
                'aria-pressed': 'false',
                onclick: () => {
                    const nextText = toggleTropeGuardTag(tropesArea.value, preset).value;
                    tropesArea.value = nextText;
                    if (!enabledBox.checked && parseTropeGuardTags(nextText).length) {
                        enabledBox.checked = true;
                    }
                    commitChange();
                },
            });
            presetButtons.set(preset, btn);
            return btn;
        })),
    ]);

    const saveBtn = onSave
        ? button(saveLabel, {
            variant: 'primary',
            className: 'bk-tg-save-btn',
            disabled: true,
            onclick: async () => {
                saveBtn.disabled = true;
                status.textContent = 'Saving...';
                const base = saved;
                busy = true;
                try {
                    saved = read();
                    waiting = (await onSave(saved, base)) || waiting;
                    status.textContent = 'Saved.';
                } catch (error) {
                    saved = base;
                    status.textContent = error?.message || 'Could not save Trope Guard settings.';
                }
                busy = false;
                setValue(waiting ?? saved);
            },
        })
        : null;

    function syncVisuals() {
        const text = String(tropesArea.value ?? '');
        const tags = parseTropeGuardTags(text);
        countNote.textContent = `${tags.length} watched · ${text.length}/${TROPE_GUARD_LIST_MAX_CHARS}`;
        for (const [preset, btn] of presetButtons) {
            const active = hasTropeGuardTag(text, preset);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            btn.classList?.toggle?.('is-active', active);
        }
        const disabled = readOnly || !enabledBox.checked;
        enabledBox.disabled = readOnly;
        tropesArea.disabled = readOnly;
        modeSelect.disabled = disabled;
        showCardBox.disabled = disabled || modeSelect.value !== 'prevent-and-check';
        autoRewriteBox.disabled = disabled || modeSelect.value !== 'prevent-and-check';
        for (const [, btn] of presetButtons) {
            btn.disabled = readOnly;
        }
        if (saveBtn && readOnly) saveBtn.disabled = true;
    }

    function read() {
        return normaliseTropeGuardUi({
            enabled: enabledBox.checked,
            tropes: parseTropeGuardTags(tropesArea.value),
            mode: modeSelect.value,
            autoRewrite: autoRewriteBox.checked,
            showCard: showCardBox.checked,
        });
    }

    function commitChange() {
        current = read();
        if (saveBtn) saveBtn.disabled = false;
        status.textContent = '';
        syncVisuals();
        onChange?.(current);
    }

    enabledBox.addEventListener('change', commitChange);
    modeSelect.addEventListener('change', commitChange);
    showCardBox.addEventListener('change', commitChange);
    autoRewriteBox.addEventListener('change', commitChange);
    tropesArea.addEventListener('input', commitChange);

    function setValue(next) {
        waiting = next;
        if (busy) return;
        waiting = null;
        const fresh = normaliseTropeGuardUi(next);
        // Changes not saved yet stay in the form.
        current = rebase(saved, read(), fresh);
        saved = fresh;
        enabledBox.checked = current.enabled;
        modeSelect.value = current.mode;
        showCardBox.checked = current.showCard;
        autoRewriteBox.checked = current.autoRewrite;
        if (!same(parseTropeGuardTags(tropesArea.value), current.tropes)) tropesArea.value = current.tropes.join('\n');
        if (saveBtn) saveBtn.disabled = same(current, saved);
        syncVisuals();
    }

    syncVisuals();

    const details = h('div', { class: 'bk-tg-controls', dataset: { bkTropeGuardControls: 'true' } }, [
        h('label', { class: 'bk-check' }, [
            enabledBox,
            h('span', { text: 'Enable Trope Guard (steer away from clichés you list)' }),
        ]),
        h('p', {
            class: 'bk-hint',
            text: 'Adds your watched tropes before the Storyteller writes, then optionally checks each beat and shows a Verdict card.',
        }),
        h('label', { class: 'bk-field' }, [
            h('span', { text: 'Guard mode' }),
            modeSelect,
        ]),
        h('label', { class: 'bk-check' }, [
            showCardBox,
            h('span', { text: 'Show Verdict card below beats' }),
        ]),
        h('label', { class: 'bk-check' }, [
            autoRewriteBox,
            h('span', { text: 'Auto-rewrite when Slipped (opt-in, max 1 pass; rulings stay locked)' }),
        ]),
        h('label', { class: 'bk-field' }, [
            h('span', { text: 'Tropes to watch' }),
            tropesArea,
            countNote,
        ]),
        presetsWrap,
        saveBtn ? h('div', { class: 'bk-prose-actions' }, [saveBtn, status]) : null,
    ]);

    return {
        node: details,
        read,
        setValue,
    };
}
