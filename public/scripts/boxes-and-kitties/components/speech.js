import { button, h, icon } from '../ui.js';
import { SPEECH_HELP, checkSpeech, speechLeft } from '../shared/speech.js';

const PILL_LABEL = 'Add a spoken line';
const FLAGGED_NUDGE = 'The Game Master raises an eyebrow at that line. You can still say it.';

export function speechPill({ onclick, disabled = false } = {}) {
    return button(PILL_LABEL, { iconName: 'fa-quote-left', className: 'bk-say-pill', disabled, onclick });
}

export function spokenLine(speaker, line) {
    if (!line) return null;
    return h('p', { class: 'bk-spoken' }, [
        icon('fa-quote-left'),
        h('span', { class: 'bk-spoken-name', 'data-i18n-ignore': 'true', text: `${speaker || 'You'}:` }),
        h('span', { class: 'bk-spoken-line', 'data-i18n-ignore': 'true', text: `\u2018${line}\u2019` }),
    ]);
}

function leftText(value) {
    const left = speechLeft(value);
    if (left < 0) return `${-left} over`;
    return left === 1 ? '1 left' : `${left} left`;
}

// Outside Talk, Enter stores a spoken draft for the next plaque tap. In Talk, directSend sends it straight to the NPC.
export function speechField({ value, onDone, onCancel, onState, directSend = false, disabled = false }) {
    const input = h('input', {
        type: 'text',
        id: 'bk-say-input',
        class: 'bk-say-input',
        enterkeyhint: directSend ? 'send' : 'done',
        autocomplete: 'off',
        spellcheck: 'true',
        'aria-label': 'Your spoken line',
        'aria-describedby': 'bk-say-help bk-say-reason',
        'data-i18n-ignore': 'true',
        placeholder: directSend ? 'Speak directly to them...' : 'Words your character says aloud',
    });
    input.value = value || '';
    input.disabled = disabled;
    const count = h('span', { class: 'bk-say-count', 'aria-live': 'polite' });
    const reason = h('p', { id: 'bk-say-reason', class: 'bk-say-reason', role: 'alert' });
    const done = button(directSend ? 'Send' : 'Done', {
        variant: 'primary',
        iconName: directSend ? 'fa-paper-plane' : 'fa-check',
        className: directSend ? 'bk-say-done bk-say-send' : 'bk-say-done',
        disabled,
        onclick: () => finish(),
    });
    const cancel = onCancel ? button('Cancel', { className: 'bk-say-cancel', dataset: { bkPeer: 'true' }, disabled, onclick: () => onCancel() }) : null;

    function result() {
        return checkSpeech(input.value);
    }

    function sync() {
        const checked = result();
        const empty = !String(input.value || '').trim();
        count.textContent = leftText(input.value);
        reason.textContent = checked.ok ? '' : checked.reason;
        reason.hidden = checked.ok;
        done.disabled = disabled || !checked.ok || (directSend && empty);
        input.setAttribute('aria-invalid', checked.ok ? 'false' : 'true');
        onState?.(checked, input.value);
    }

    function finish() {
        if (disabled) return;
        const checked = result();
        if (!checked.ok) return;
        if (directSend && !checked.spoken) return;
        onDone(checked.spoken || '');
    }

    input.addEventListener('input', sync);
    input.addEventListener('keydown', event => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            finish();
        } else if (event.key === 'Escape' && onCancel) {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
        }
    });
    sync();

    const row = h('div', { class: 'bk-say-row' }, [icon('fa-quote-left'), input, count]);
    const help = h('p', { id: 'bk-say-help', class: 'bk-quiet bk-say-help', text: directSend ? 'Press Enter or tap Send to speak right away.' : SPEECH_HELP });
    const actions = h('div', { class: 'bk-say-actions', dataset: cancel ? { bkPair: 'true' } : undefined }, [cancel, done].filter(Boolean));
    return { input, result, parts: [row, help, reason, actions] };
}

export function createSpeech({ root, onChange, check = null, onOpenPhoneSheet = null, isTalk = () => false, onSendSpeech = null }) {
    let draft = '';
    let typed = null;
    let open = false;
    let barField = null;
    let dialog = null;
    let nudge = null;
    let asked = 0;

    const mode = () => root?.dataset.bkSpeech || 'pill';
    const phone = () => root?.dataset.bkDevice === 'phone';
    const barAlways = () => mode() === 'bar' && !phone();

    function changed() {
        onChange?.();
    }

    function setDraft(value) {
        draft = value;
        typed = null;
        open = false;
        barField = null;
        nudge = null;
        changed();
        askAbout(value);
    }

    // A Game Master note on the ready line; it never blocks anything.
    function askAbout(value) {
        const ticket = ++asked;
        if (!value || typeof check !== 'function') return;
        Promise.resolve()
            .then(() => check(value))
            .then(result => {
                if (ticket !== asked || draft !== value || !result) return;
                const own = typeof result.nudge === 'string' ? result.nudge.trim() : '';
                if (!own && !result.warning) return;
                nudge = own ? { text: own, own: true } : { text: FLAGGED_NUDGE, own: false };
                showNudge();
            })
            .catch(() => {});
    }

    // Slots the note in place so typing keeps focus.
    function showNudge() {
        const host = root?.querySelector('.bk-say-chip') ?? (barAlways() ? root?.querySelector('.bk-say-bar') : null);
        if (!host) return;
        host.querySelector('.bk-say-nudge')?.remove();
        const note = nudgeNote();
        if (note) host.append(note);
    }

    function nudgeNote() {
        if (!nudge || !draft) return null;
        return h('p', { class: 'bk-say-nudge', role: 'status' }, [
            icon('fa-feather'),
            h('span', nudge.own
                ? { class: 'bk-say-nudge-text', 'data-i18n-ignore': 'true', text: nudge.text }
                : { class: 'bk-say-nudge-text', text: nudge.text }),
        ]);
    }

    function closeSheet({ refocus = true } = {}) {
        const sheet = dialog;
        dialog = null;
        if (!sheet) return;
        if (sheet.open) sheet.close();
        sheet.remove();
        if (refocus) root?.querySelector('.bk-say-pill, .bk-say-edit')?.focus();
    }

    function openSheet() {
        closeSheet({ refocus: false });
        const direct = Boolean(isTalk() && typeof onSendSpeech === 'function');
        const field = speechField({
            value: draft,
            directSend: direct,
            onDone: value => {
                if (direct) {
                    draft = value;
                    typed = value;
                    closeSheet({ refocus: false });
                    void onSendSpeech(value);
                    return;
                }
                closeSheet({ refocus: false });
                setDraft(value);
                root?.querySelector(value ? '.bk-say-edit' : '.bk-say-pill')?.focus();
            },
            onCancel: () => closeSheet(),
        });
        const sheet = h('dialog', { class: 'popup bk-say-sheet', 'aria-labelledby': 'bk-say-title' }, [
            h('div', { class: 'popup-body bk-say-sheet-body' }, [
                h('h2', { id: 'bk-say-title', class: 'bk-say-title', text: PILL_LABEL }),
                ...field.parts,
            ]),
        ]);
        sheet.addEventListener('cancel', event => {
            event.preventDefault();
            closeSheet();
        });
        root.append(sheet);
        dialog = sheet;
        sheet.showModal();
        field.input.focus();
    }

    function startEditing() {
        if (phone()) {
            if (typeof onOpenPhoneSheet === 'function') {
                onOpenPhoneSheet('say');
                return;
            }
            openSheet();
            return;
        }
        open = true;
        changed();
        const input = root?.querySelector('#bk-say-input');
        if (input) {
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
        }
    }

    function bar({ disabled = false } = {}) {
        const always = barAlways();
        const direct = Boolean(isTalk() && typeof onSendSpeech === 'function');
        const field = speechField({
            value: typed ?? draft,
            directSend: direct,
            disabled,
            onState: (checked, text) => { typed = text; },
            onDone: value => {
                if (direct) {
                    open = true;
                    draft = value;
                    typed = value;
                    void onSendSpeech(value);
                    return;
                }
                setDraft(value);
                if (!always) root?.querySelector(value ? '.bk-say-edit' : '.bk-say-pill')?.focus();
            },
            onCancel: always ? null : () => {
                open = false;
                typed = null;
                barField = null;
                changed();
                root?.querySelector('.bk-say-pill, .bk-say-edit')?.focus();
            },
        });
        barField = field;
        const note = always && (typed === null || typed === draft) ? nudgeNote() : null;
        return h('div', { class: 'bk-say-bar', role: 'group', 'aria-label': PILL_LABEL }, [...field.parts, note].filter(Boolean));
    }

    return {
        open() {
            startEditing();
        },
        control({ disabled = false } = {}) {
            barField = null;
            if (mode() === 'hidden') return null;
            const held = String(typed ?? draft ?? '').trim();
            if (barAlways() || ((open || (isTalk() && Boolean(held))) && !phone())) return bar({ disabled });
            if (draft) return null;
            return speechPill({ disabled, onclick: () => startEditing() });
        },
        chip() {
            if (mode() === 'hidden' || !draft || barAlways() || (open && !phone())) return null;
            return h('div', { class: 'bk-say-chip' }, [
                icon('fa-quote-left'),
                h('p', { class: 'bk-say-chip-text' }, [
                    h('span', { class: 'bk-quiet', text: 'You will say:' }),
                    h('span', { class: 'bk-say-chip-line', 'data-i18n-ignore': 'true', text: `\u2018${draft}\u2019` }),
                ]),
                button('Edit', { className: 'bk-say-edit', onclick: () => startEditing() }),
                button('Clear', { className: 'bk-say-clear', onclick: () => setDraft('') }),
                nudgeNote(),
            ].filter(Boolean));
        },
        take() {
            if (mode() === 'hidden') return { ok: true, spoken: null };
            if (barField) {
                const checked = barField.result();
                if (!checked.ok) return checked;
                return { ok: true, spoken: checked.spoken || null };
            }
            return { ok: true, spoken: String(typed ?? draft ?? '').trim() || null };
        },
        getDraft() {
            return draft;
        },
        hasDraft() {
            return Boolean(draft);
        },
        setDraft(value) {
            setDraft(value);
        },
        holdDraft(value) {
            draft = String(value ?? '');
            typed = draft;
        },
        sent(expectedLine = null) {
            const current = String(typed ?? draft ?? '');
            if (typeof expectedLine === 'string' && current && current !== expectedLine) return;
            asked += 1;
            nudge = null;
            draft = '';
            typed = null;
            open = false;
            barField = null;
        },
        close() {
            closeSheet({ refocus: false });
        },
    };
}
