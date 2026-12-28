import { button, h, icon } from '../ui.js';
import { createSpeech, speechField, usesSheet } from './speech.js';

export const FREE_ACTION_MAX_CHARS = 2000;

const ACT_SPEAK_LABEL = 'Act or speak';
const OWN_ACTION_LABEL = 'Own action';
const ACTION_HELP = 'Server dice still rule every move. Impossible stunts earn a GM call-out.';

function checkFreeAction(raw) {
    const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!text) {
        return { ok: false, empty: true, text: '', reason: 'Describe what your character attempts.' };
    }
    if (text.length > FREE_ACTION_MAX_CHARS) {
        return { ok: false, empty: false, text, reason: 'Keep your move to 2,000 characters or fewer.' };
    }
    return { ok: true, empty: false, text, reason: '' };
}

function countText(value) {
    return `${String(value || '').length} / ${FREE_ACTION_MAX_CHARS}`;
}

export function freeActionPill({ onclick, disabled = false, label = OWN_ACTION_LABEL } = {}) {
    return button(label, { iconName: 'fa-feather-pointed', className: 'bk-free-action-pill', disabled, onclick });
}

export function actSpeakPill({ onclick, disabled = false, showSpeech = true } = {}) {
    return button(showSpeech ? ACT_SPEAK_LABEL : OWN_ACTION_LABEL, {
        iconName: 'fa-feather-pointed',
        className: showSpeech ? 'bk-act-speak-pill bk-say-pill' : 'bk-act-speak-pill',
        disabled,
        onclick,
    });
}

function freeActionField({ value, multiline = false, disabled = false, submitLabel = 'Act now', onSubmit, onCancel, onDraft }) {
    const inputAttrs = {
        id: 'bk-free-action-input',
        class: multiline ? 'bk-free-action-input bk-free-action-textarea' : 'bk-free-action-input',
        // No maxlength: it cuts pasted text silently; the count says when it is too long.
        autocomplete: 'off',
        spellcheck: 'true',
        'aria-label': 'Write your own action',
        'aria-describedby': 'bk-free-action-help bk-free-action-reason',
        'data-i18n-ignore': 'true',
        placeholder: multiline ? 'Describe what your character tries to do...' : 'Describe your own move...',
    };
    const input = multiline
        ? h('textarea', { ...inputAttrs, rows: '3', enterkeyhint: 'send' })
        : h('input', { ...inputAttrs, type: 'text', enterkeyhint: 'send' });
    input.value = value || '';
    input.disabled = disabled;

    const count = h('span', { class: 'bk-free-action-count', 'aria-live': 'polite' });
    const reason = h('p', { id: 'bk-free-action-reason', class: 'bk-free-action-reason', role: 'alert' });
    const submit = button(submitLabel, {
        variant: 'primary',
        iconName: submitLabel === 'Send' ? 'fa-paper-plane' : 'fa-dice-d20',
        className: 'bk-free-action-submit',
        disabled,
        onclick: () => attempt(),
    });
    const cancel = onCancel ? button('Cancel', { className: 'bk-free-action-cancel', dataset: { bkPeer: 'true' }, disabled, onclick: () => onCancel() }) : null;
    let tried = false;

    function sync() {
        const checked = checkFreeAction(input.value);
        count.textContent = countText(input.value);
        const showError = !checked.ok && (tried || !checked.empty);
        reason.textContent = showError ? checked.reason : '';
        reason.hidden = !showError;
        input.setAttribute('aria-invalid', showError ? 'true' : 'false');
        submit.disabled = disabled || (!checked.ok && !checked.empty);
        onDraft?.(input.value);
    }

    function attempt() {
        if (disabled) return;
        tried = true;
        const checked = checkFreeAction(input.value);
        sync();
        if (!checked.ok) {
            input.focus();
            return;
        }
        onSubmit?.(checked.text);
    }

    input.addEventListener('input', sync);
    input.addEventListener('keydown', event => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Enter' && (!multiline || event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            event.stopPropagation();
            attempt();
        } else if (event.key === 'Escape' && onCancel) {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
        }
    });
    sync();

    const row = h('div', { class: 'bk-free-action-row' }, [icon('fa-feather-pointed'), input, count]);
    const help = h('p', { id: 'bk-free-action-help', class: 'bk-quiet bk-free-action-help', text: ACTION_HELP });
    const actions = h('div', { class: 'bk-free-action-actions', dataset: cancel ? { bkPair: 'true' } : undefined }, [cancel, submit].filter(Boolean));
    return { input, parts: multiline ? [row, help, reason, actions] : [row, actions, reason] };
}

function createActionComposer({ root, speech, onSubmit, onChange, isTalk = () => false, onSendSpeech = null }) {
    let draft = '';
    let open = false;
    let busy = false;
    let dialog = null;

    const freeActionMode = () => root?.dataset.bkFreeAction === 'bar' ? 'bar' : 'pill';
    const speechHidden = () => root?.dataset.bkSpeech === 'hidden';
    const phone = () => usesSheet(root);
    const barAlways = () => freeActionMode() === 'bar' && !phone();

    function changed() {
        onChange?.();
    }

    function closeSheet({ refocus = true } = {}) {
        const sheet = dialog;
        dialog = null;
        if (!sheet) return;
        if (sheet.open) sheet.close();
        sheet.remove();
        if (refocus) root?.querySelector('.bk-act-speak-pill, .bk-free-action-pill, .bk-say-edit')?.focus();
    }

    function openSheet(initialTab = 'action', { disabled = false } = {}) {
        closeSheet({ refocus: false });
        const allowSpeech = !speechHidden();
        const directTalk = Boolean(isTalk() && typeof onSendSpeech === 'function');
        let activeTab = ((initialTab === 'say' || initialTab === 'speak') && allowSpeech) ? 'say' : 'action';

        const submitNote = h('p', { class: 'bk-say-reason', role: 'alert', hidden: true });
        let sheetSending = false;
        const finishTalkSubmit = async (run, { input, buttonEl } = {}) => {
            if (sheetSending) return;
            sheetSending = true;
            submitNote.hidden = true;
            submitNote.textContent = '';
            if (buttonEl) buttonEl.disabled = true;
            if (input) input.disabled = true;
            // Held sideways the sheet fills the screen, so it steps aside for the page that says who is thinking.
            if (root?.dataset.bkDevice !== 'phone') {
                sheet.close();
                sheet.style.display = 'none';
            }
            // Upright the sheet stays over that page, so its note line says the same.
            const waiting = setTimeout(() => {
                const line = sheetSending && sheet.open ? root?.querySelector('.bk-talk-wait') : null;
                if (!line) return;
                submitNote.textContent = ['strong', 'span'].map(part => line.querySelector(part)?.textContent).filter(Boolean).join(' ');
                submitNote.hidden = false;
            });
            try {
                const ok = await run();
                if (ok) {
                    closeSheet({ refocus: false });
                    return;
                }
                submitNote.textContent = 'Could not send right now. Your text is still here, so please try again.';
                submitNote.hidden = false;
            } catch {
                submitNote.textContent = 'Could not send right now. Your text is still here, so please try again.';
                submitNote.hidden = false;
            } finally {
                clearTimeout(waiting);
                sheetSending = false;
                if (dialog === sheet) {
                    if (!sheet.open) {
                        sheet.style.display = '';
                        sheet.showModal();
                    }
                    if (input) input.disabled = false;
                    if (buttonEl) buttonEl.disabled = false;
                    input?.focus();
                }
            }
        };

        const actionField = freeActionField({
            value: draft,
            multiline: true,
            disabled: disabled || busy,
            submitLabel: isTalk() ? 'Send' : 'Act now',
            onDraft: text => { draft = text; },
            onSubmit: text => {
                if (sayField) speech?.holdDraft?.(sayField.input.value);
                if (directTalk) {
                    const sendBtn = actionPanel.querySelector('.bk-free-action-submit');
                    void finishTalkSubmit(() => onSubmit?.(text), { input: actionField.input, buttonEl: sendBtn });
                    return;
                }
                closeSheet({ refocus: false });
                onSubmit?.(text);
            },
            onCancel: () => closeSheet(),
        });

        const heldNote = allowSpeech ? h('p', { class: 'bk-quiet bk-say-held', role: 'status', hidden: true }) : null;
        const syncHeldNote = () => {
            if (!heldNote) return;
            const held = String(speech?.getDraft?.() || '').trim();
            heldNote.hidden = !held;
            heldNote.textContent = held ? `Also saying: \u2018${held}\u2019` : '';
        };

        const sayField = allowSpeech ? speechField({
            value: speech?.getDraft?.() || '',
            directSend: directTalk,
            disabled: disabled || busy,
            onState: (_checked, text) => {
                speech?.holdDraft?.(text);
                syncHeldNote();
            },
            onDone: value => {
                if (directTalk) {
                    speech?.holdDraft?.(value);
                    const sendBtn = sayPanel?.querySelector('.bk-say-send');
                    void finishTalkSubmit(() => onSendSpeech(value), { input: sayField.input, buttonEl: sendBtn });
                    return;
                }
                closeSheet({ refocus: false });
                speech?.setDraft?.(value);
                root?.querySelector(value ? '.bk-say-edit' : '.bk-act-speak-pill')?.focus();
            },
            onCancel: () => closeSheet(),
        }) : null;
        syncHeldNote();

        const actionPanel = h('div', {
            id: 'bk-action-panel-write',
            class: 'bk-action-panel',
            role: 'tabpanel',
            'aria-labelledby': 'bk-action-tab-write',
        }, [heldNote, ...actionField.parts].filter(Boolean));

        const sayPanel = sayField ? h('div', {
            id: 'bk-action-panel-say',
            class: 'bk-action-panel',
            role: 'tabpanel',
            'aria-labelledby': 'bk-action-tab-say',
        }, sayField.parts) : null;

        const writeTab = allowSpeech ? h('button', {
            type: 'button',
            id: 'bk-action-tab-write',
            class: 'bk-action-tab',
            role: 'tab',
            'data-bk-tab': 'action',
            'aria-controls': 'bk-action-panel-write',
            onclick: () => setTab('action'),
            text: 'Write action',
        }) : null;

        const sayTab = allowSpeech ? h('button', {
            type: 'button',
            id: 'bk-action-tab-say',
            class: 'bk-action-tab',
            role: 'tab',
            'data-bk-tab': 'say',
            'aria-controls': 'bk-action-panel-say',
            onclick: () => setTab('say'),
            text: 'Say a line',
        }) : null;

        const tabs = allowSpeech
            ? h('div', { class: 'bk-action-tabs', role: 'tablist', 'aria-label': ACT_SPEAK_LABEL }, [writeTab, sayTab])
            : null;

        function setTab(tab, { focus = true } = {}) {
            if (sayField) {
                speech?.holdDraft?.(sayField.input.value);
                syncHeldNote();
            }
            activeTab = (tab === 'say' && allowSpeech) ? 'say' : 'action';
            if (writeTab && sayTab) {
                writeTab.setAttribute('aria-selected', activeTab === 'action' ? 'true' : 'false');
                sayTab.setAttribute('aria-selected', activeTab === 'say' ? 'true' : 'false');
            }
            actionPanel.hidden = activeTab !== 'action';
            if (sayPanel) sayPanel.hidden = activeTab !== 'say';
            if (focus) {
                (activeTab === 'say' ? sayField?.input : actionField.input)?.focus();
            }
        }

        const closeBtn = button('', {
            iconName: 'fa-xmark',
            className: 'bk-action-close',
            attrs: { 'aria-label': 'Close' },
            onclick: () => closeSheet(),
        });
        const head = h('div', { class: 'bk-action-sheet-head' }, [
            h('h2', { id: 'bk-action-title', class: 'bk-action-title', text: allowSpeech ? ACT_SPEAK_LABEL : OWN_ACTION_LABEL }),
            closeBtn,
        ]);

        const sheet = h('dialog', { class: 'popup bk-action-sheet bk-say-sheet', 'aria-labelledby': 'bk-action-title' }, [
            h('div', { class: 'popup-body bk-action-sheet-body' }, [
                head,
                tabs,
                submitNote,
                actionPanel,
                sayPanel,
            ].filter(Boolean)),
        ]);

        sheet.addEventListener('cancel', event => {
            event.preventDefault();
            closeSheet();
        });

        setTab(activeTab, { focus: false });
        root.append(sheet);
        dialog = sheet;
        sheet.showModal();
        (activeTab === 'say' ? sayField?.input : actionField.input)?.focus();
    }

    function startDesktopBar() {
        open = true;
        changed();
        const input = root?.querySelector('#bk-free-action-input');
        if (input) {
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
        }
    }

    function bar({ disabled = false } = {}) {
        const always = barAlways();
        const field = freeActionField({
            value: draft,
            multiline: false,
            disabled,
            submitLabel: isTalk() ? 'Send' : 'Act now',
            onDraft: text => { draft = text; },
            onSubmit: text => onSubmit?.(text),
            onCancel: always ? null : () => {
                open = false;
                changed();
                root?.querySelector('.bk-free-action-pill')?.focus();
            },
        });
        return h('div', { class: 'bk-free-action-bar', role: 'group', 'aria-label': OWN_ACTION_LABEL }, field.parts);
    }

    return {
        barControl({ disabled = false } = {}) {
            if (phone()) return null;
            if (!barAlways() && !open) return null;
            return bar({ disabled });
        },
        openPhoneSheet(tab = 'action', opts = {}) {
            openSheet(tab, opts);
        },
        openAction(opts = {}) {
            if (phone()) openSheet('action', opts);
            else startDesktopBar();
        },
        openSpeech(opts = {}) {
            if (phone()) openSheet('say', opts);
            else speech?.open?.();
        },
        setBusy(flag) {
            busy = Boolean(flag);
        },
        pillControls({ disabled = false } = {}) {
            const locked = disabled || busy;
            if (root?.dataset.bkDevice === 'phone') {
                const showSpeech = !speechHidden() && !speech?.hasDraft?.();
                return [actSpeakPill({
                    disabled: locked,
                    showSpeech,
                    onclick: () => openSheet('action', { disabled: locked }),
                })];
            }
            const controls = [];
            if (phone() || (!barAlways() && !open)) {
                controls.push(freeActionPill({ disabled: locked, onclick: () => (phone() ? openSheet('action', { disabled: locked }) : startDesktopBar()) }));
            }
            const sayControl = speech?.control?.({ disabled: locked });
            if (sayControl) controls.push(sayControl);
            return controls;
        },
        sent() {
            draft = '';
            open = false;
            closeSheet({ refocus: false });
        },
        close() {
            closeSheet({ refocus: false });
        },
    };
}

export function createTableComposer({ root, api, getView, onSubmitFreeAction, onChange, isTalk = () => false, onSendSpeech = null }) {
    let composer = null;
    let checksOn = null;
    // A Decision nudge never stops the line.
    async function checkSpeech(spoken) {
        checksOn ??= Promise.resolve(api.settings?.())
            .then(settings => (settings?.values?.decision?.source ?? 'off') !== 'off')
            .catch(() => false);
        const view = getView();
        if (!(await checksOn) || view.state.phase !== 'awaiting-choice') return null;
        return api.sayCheck(view.id, { seq: view.state.seq, say: spoken });
    }
    const speech = createSpeech({
        root,
        onChange,
        check: checkSpeech,
        isTalk,
        onSendSpeech,
        onOpenPhoneSheet: () => composer?.openPhoneSheet('say'),
    });
    composer = createActionComposer({
        root,
        speech,
        isTalk,
        onSendSpeech,
        onSubmit: onSubmitFreeAction,
        onChange,
    });
    return {
        pillControls: opts => composer.pillControls(opts),
        barControl: opts => composer.barControl(opts),
        speechChip: () => speech.chip(),
        takeSpeech: () => speech.take(),
        openAction: opts => composer.openAction(opts),
        openSpeech: opts => composer.openSpeech(opts),
        setBusy: flag => composer.setBusy(flag),
        resetChecks() { checksOn = null; },
        sent(expected = null) {
            const expectedSpeech = typeof expected === 'string' ? expected : (expected && typeof expected === 'object' ? expected.speech : null);
            speech.sent(expectedSpeech);
            composer.sent();
        },
        close() {
            composer.close();
        },
    };
}
